import {
  createHash,
} from "node:crypto";

import {
  createReadStream,
} from "node:fs";

import {
  open,
  stat,
  unlink,
} from "node:fs/promises";

import {
  try_parse_history,
  try_parse_index,
  try_parse_manifest,
} from "../../shared/content";

import type {
  Hash,
} from "node:crypto";

import type {
  build_id,
  component_name,
  content_index,
  history,
  manifest,
  sha256_digest,
} from "../../shared/content";

import type {
  channel,
} from "../../shared/intent";

import type {
  cdn,
  cdn_error,
  cdn_result,
} from "../core/contract";

// The IW4x CDN client.
//
// The CDN is currently an Apache server behind Cloudflare. We expect the
// occasional request to fail for reasons that have little to do with what
// we are asking for (the origin may be restarting, for example). Cloudflare
// may start answering with 429 if it thinks we are making too many requests
// in too short a period of time.
//
// In such cases it makes sense to repeat the request after giving things
// some time to settle. We do this here so that the caller can concern
// itself with the failure of the operation as a whole once we have exhausted
// the reasonable means of completing it.
//
// There is a distinction worth making between fetching a document and
// fetching an object. For a document we start from scratch every time since
// its contents are small and may have changed since the previous request.
// An object, on the other hand, is immutable and potentially quite large,
// which allows us to retain whatever portion of it we managed to download.
//
// In fact, as far as the object download is concerned, there is little
// difference between retrying a failed request and resuming a download
// that the user paused yesterday. In both cases we have a file on disk
// whose contents may be the beginning of the object we are after.
//
// The composition root supplies Electron's net.fetch() as the fetch
// implementation. This is somewhat deliberate since Cloudflare has been
// observed refusing requests from clients with certain default User-Agent
// strings (Python's, for example). Requests made through Chromium appear
// to fare better.
//
export type fetch_function = (
  url:  string,
  init: RequestInit
) => Promise<Response>;

export interface cdn_deps
{
  readonly root:  string;           // With its trailing slash.
  readonly fetch: fetch_function;

  // Wait for the specified period of time, returning early if the signal
  // is aborted.
  //
  // Note that returning early is sufficient here. The retry loop will
  // examine the signal before starting another attempt, so there is no
  // need for the wait implementation to communicate why it returned.
  //
  readonly wait: (ms: number, sig: AbortSignal) => Promise<void>;
}

// Count the original attempt as one of the attempts. In particular, with
// four attempts there are at most three pauses.
//
const attempts = 4;

// The default pauses between attempts and the upper limit on a pause
// requested by the server.
//
// The idea here is to give a temporarily unavailable server a progressively
// longer opportunity to come back without having a single CDN operation
// appear stuck for an unreasonable amount of time.
//
// @@ Perhaps we should introduce some jitter into these pauses if we find
//    that a CDN outage causes a sufficiently large number of clients to
//    retry their requests at roughly the same time.
//
const pauses_ms         = [1000, 2000, 4000];
const max_retry_ms      = 60 * 1000;

// There is no reason for any of the documents we currently serve to be
// arbitrarily large. Place an upper bound on how much of a response we
// are prepared to accumulate in memory before attempting to decode it.
//
// @@ Revisit this limit if we ever start serving manifests with a much
//    larger number of files (the assets component comes to mind).
//
const max_document_size = 4 * 1024 * 1024;

const aborted: cdn_error = {kind: "aborted"};

export class http_cdn implements cdn
{
  readonly #deps: cdn_deps;

  constructor (deps: cdn_deps)
  {
    this.#deps = deps;
  }

  async index (sig: AbortSignal): Promise<cdn_result<content_index>>
  {
    // This is the one document whose location we need to know before we
    // know anything about the contents of the CDN. Everything concerning
    // the available components is obtained from here.
    //
    return this.#document ("components.json", sig, try_parse_index);
  }

  async manifest (c: component_name,
                  at: channel | build_id,
                  sig: AbortSignal): Promise<cdn_result<manifest>>
  {
    // There are two ways of referring to a build. We can ask what build
    // is currently published on a channel, in which case the answer can
    // change from one request to the next. Or we can ask for a particular
    // build whose identity has already been established.
    //
    // The CDN keeps a separate copy of the manifest for each of these
    // purposes. In particular, asking for a channel gives us the manifest
    // itself without requiring another request to obtain the corresponding
    // build's manifest.
    //
    // Note that the distinction between the two kinds of references has
    // to be recoverable from the spelling of at. At runtime both are
    // strings and the TypeScript types are of little help to us here.
    //
    // @@ This effectively reserves the channel names as build ids from
    //    the point of view of this interface. If we ever need a build
    //    with such an id, we will have to make the distinction explicit.
    //
    const path = is_channel (at)
      ? `components/${c}/${at}.json`
      : `components/${c}/builds/${at}.json`;

    // We know which component we asked for, so pass that information to
    // the decoder. A syntactically valid manifest for some other component
    // would be of little use to the caller.
    //
    return this.#document (path, sig, (v) => try_parse_manifest (v, c));
  }

  async history (c: component_name,
                 ch: channel,
                 sig: AbortSignal): Promise<cdn_result<history>>
  {
    // The history belongs to a channel of a particular component. It is
    // possible for the same build to appear in more than one history
    // (having been promoted from nightly to stable, for example).
    //
    // As with the manifest, supply the decoder with what we know about
    // the document from the request itself.
    //
    return this.#document (`components/${c}/${ch}.history.json`,
                           sig,
                           (v) => try_parse_history (v, c, ch));
  }

  async object (digest: sha256_digest,
                size: number,
                path: string,
                sig: AbortSignal,
                report: (bytes: number) => void): Promise<cdn_result<null>>
  {
    // Objects are addressed by the digest of their contents. The first
    // two digits are used as a directory name on the CDN to avoid having
    // all the objects in a single directory.
    //
    // Note that neither the name of the component that references the
    // object nor the eventual name of the file being installed enters
    // into its identity. As far as we are concerned, an object with this
    // digest is the same object regardless of how we arrived at it.
    //
    const url = `objects/${digest.slice (0, 2)}/${digest}`;

    const r = await this.#retry (sig, async () =>
    {
      // Establish what we have on disk before making a request.
      //
      // Note that this is inside the retry loop. An attempt may have
      // managed to write a substantial portion of the object before
      // losing the connection, and the next attempt should pick up from
      // where it actually stopped.
      //
      // This is why we go to the trouble of reading the file again
      // instead of retaining the byte count and hash from the previous
      // attempt. In particular, an attempt that failed while writing
      // may have left fewer bytes on disk than it received from the
      // server.
      //
      // It is possible that we already have the entire object (we may
      // have been interrupted just before recording its completion).
      // In this case there is nothing left for the CDN client to do,
      // provided the contents have been verified.
      //
      const p = await read_prefix (path, size, digest);

      if (p.whole)
        return done (null);

      // Ask for whatever remains of the object. For an empty file this
      // amounts to an ordinary request for the object, which is taken
      // care of by #get().
      //
      const g = await this.#get (url, sig, p.bytes);

      if (g.kind !== "done")
      {
        // A 416 means that the server cannot satisfy the range we have
        // asked for. This is somewhat unexpected since we know how large
        // the object is and read_prefix() should have left us with a
        // smaller file.
        //
        // About the only useful thing we can do at this point is discard
        // what we have and see if we can obtain the object in its
        // entirety.
        //
        // There is no particular reason to wait before doing this. We
        // are going to make a different request and are not relying on
        // the condition at the server having changed in the meantime.
        // The attempt still counts against the retry limit so that a
        // server consistently answering with 416 cannot keep us here
        // indefinitely.
        //
        if (g.kind === "failed" && g.error.kind === "status" &&
            g.error.status === 416)
        {
          await remove_quietly (path);
          return {kind: "retry", cause: {status: 416}, pause_ms: 0};
        }

        return g;
      }

      // The server is free to disregard our Range header and send the
      // entire object. This is fine, if somewhat unfortunate for the
      // amount of data we have already downloaded.
      //
      // We can only retain the existing contents of the file if the
      // response is a partial one and its first byte is the one immediately
      // following the last byte in the file.
      //
      // In particular, the fact that we sent a Range header does not tell
      // us anything about which part of the object we are now receiving.
      // Appending a full response to the existing file would leave us with
      // a file that can never be the requested object.
      //
      const rest = g.value.status === 206;

      if (rest && range_start (g.value) !== p.bytes)
      {
        // The response is partial but does not begin where we expected
        // it to. There is no straightforward way of using it with the
        // contents we have on disk.
        //
        // Dispose of the response before going around for another
        // attempt. In this case we know we are not going to consume
        // its body, so there is no point in letting it continue arriving.
        //
        // As with the unsatisfiable range above, try again with an empty
        // file and without the usual pause.
        //
        await g.value.body?.cancel ();
        await remove_quietly (path);
        return {kind: "retry", cause: {status: 206}, pause_ms: 0};
      }

      // At this point we know where the response belongs in the file.
      // For a partial response we can carry on with the hash that
      // read_prefix() computed for us. For a full response we will have
      // to start both the file and its hash from scratch.
      //
      // Keep this decision in one place by passing the prefix only if
      // we intend to retain it. This way save_object() cannot accidentally
      // append to the file while starting a new hash, for example.
      //
      return save_object (g.value,
                          digest,
                          size,
                          path,
                          report,
                          rest ? p : null);
    });

    // Ordinarily we leave the file where it is on failure. The next
    // invocation may be able to make use of what we have downloaded,
    // which is particularly desirable if the failure was the result of
    // the user pausing the download.
    //
    // Corruption is a different matter. We have established that the
    // contents cannot be accepted as the requested object and have no
    // information about which portion of them might still be usable.
    // Discard the file so that the next invocation starts afresh.
    //
    // Note that we don't go around for another attempt on corruption
    // here. For now we treat a completed transfer whose contents don't
    // match the manifest as a failure worth bringing to the caller's
    // attention.
    //
    // @@ It may be worth attempting one clean download if corruption
    //    was discovered after resuming a partial file. In that case the
    //    offending contents could have been on disk before we made the
    //    request.
    //
    if (r.kind === "failed" && r.error.kind === "corrupt")
      await remove_quietly (path);

    return r;
  }

  // Fetch a document and return the value obtained by decoding it with f.
  //
  // A document is small enough that we can accumulate its entire contents
  // before decoding it. This means that a failed attempt need not leave
  // anything behind for the next one to deal with.
  //
  async #document<value> (path: string,
                          sig: AbortSignal,
                          f: (v: unknown) => value | null)
    : Promise<cdn_result<value>>
  {
    return this.#retry (sig, async () =>
    {
      // Obtaining a response and obtaining its contents are two separate
      // things as far as fetch() is concerned. The request may have
      // succeeded and the connection may still be lost before we have
      // received the entire document.
      //
      // For this reason the attempt encompasses the consumption of the
      // response body. We haven't really obtained the document until
      // read_text() has finished reading it.
      //
      const g = await this.#get (path, sig);

      if (g.kind !== "done")
        return g;

      // We don't use Response.json() since it would require us to rely
      // on the server returning a reasonably sized document. A broken
      // CDN configuration could conceivably have us downloading
      // something quite different from what we asked for.
      //
      // There is no useful document we can produce from just the
      // beginning of an excessively large response, so read_text()
      // rejects it altogether.
      //
      const text = await read_text (g.value, max_document_size);

      if (text.kind !== "done")
        return text;

      // At this point we have successfully obtained the response body.
      // If it does not contain JSON then, for the purposes of this
      // operation, we have been given an invalid document.
      //
      // We don't retry this in the hope that the next response will
      // contain something more useful. We have no indication of a
      // transient failure in this case and could just as well be dealing
      // with a document that was published incorrectly.
      //
      let v: unknown;

      try
      {
        v = JSON.parse (text.value);
      }
      catch
      {
        return invalid (`${path} isn't JSON`);
      }

      // Being JSON is only a prerequisite for being a CDN document.
      // The decoder establishes whether the value has the meaning
      // required by the caller.
      //
      // Note that we retain the unknown type up to this point. Nothing
      // obtained from JSON.parse() has been established to satisfy any
      // of the content contracts yet.
      //
      const d = f (v);

      return d === null ? invalid (`${path} doesn't decode`) : done (d);
    });
  }

  // Make a single request, classifying failures that we believe may be
  // transient as something the caller can try again.
  //
  // Note that a successful result here only means that we have obtained
  // a successful HTTP response. Its body may still be arriving and is
  // the responsibility of the caller from this point on.
  //
  async #get (path: string,
              sig: AbortSignal,
              from = 0): Promise<attempt<Response>>
  {
    let r: Response;

    try
    {
      // Ask for the current contents of the document. In particular,
      // a channel manifest may have changed since the last time we
      // fetched it and we don't want Chromium's local HTTP cache to
      // give us an earlier answer.
      //
      // We use the same request machinery for objects, for which the
      // local file already serves as the cache. There is little point
      // in having Chromium retain another copy of a potentially quite
      // large object.
      //
      // Only specify a range if there is something in the file worth
      // retaining. A request starting at zero can be satisfied by an
      // ordinary full response without requiring range support from
      // the server.
      //
      r = await this.#deps.fetch (this.#deps.root + path, {
        signal:  sig,
        cache:   "no-store",
        headers: from === 0 ? {} : {range: `bytes=${String (from)}-`},
      });
    }
    catch (e)
    {
      // A rejected fetch() is how we learn about a failure to obtain
      // the response in the first place. Unfortunately, this is how
      // we learn about cancellation as well.
      //
      // Check the signal before deciding that this is something worth
      // repeating. If cancellation and a network failure happened
      // concurrently then cancellation takes precedence as far as
      // this operation is concerned.
      //
      // We don't attempt to interpret the exception itself. Depending
      // on the fetch implementation, much of what we would need to
      // distinguish the various underlying failures may have been lost
      // by the time the exception reaches us.
      //
      return sig.aborted ? failed (aborted) : {kind: "retry", cause: e};
    }

    if (r.ok)
      return done (r);

    // We are only interested in the status of an unsuccessful response.
    // Its body could be an arbitrarily large error document generated
    // somewhere between us and the origin.
    //
    // Since we are not going to hand this response to the caller, we
    // are responsible for disposing of its body here.
    //
    await r.body?.cancel ();

    // For now assume a server error is something that may clear up if
    // given a little time. This is admittedly a fairly broad assumption
    // about 5xx responses but the bounded number of attempts makes it
    // reasonably harmless.
    //
    // In the case of 429 the server may have a better idea of how long
    // we ought to wait than we do. Use its suggestion if it is something
    // we can accommodate, falling back on the usual pauses otherwise.
    //
    if (r.status >= 500 || r.status === 429)
      return {kind:     "retry",
              cause:    {status: r.status},
              pause_ms: r.status === 429 ? retry_after (r) : null};

    // There is little reason to expect a subsequent identical request
    // to succeed for the remaining statuses we are likely to encounter
    // (a 404 for an object referenced by a manifest, for example).
    //
    // Note that the caller may still know how to recover from the
    // particular status. The object download handles 416 this way
    // since it can make a different request on the next attempt.
    //
    return failed ({kind: "status", status: r.status});
  }

  // Run an attempt repeatedly as long as it reports a recoverable failure
  // and we have attempts left.
  //
  // The attempt itself takes care of leaving things in a state from
  // which it can be invoked again. Here we only concern ourselves with
  // whether and when it is to be invoked.
  //
  async #retry<value> (sig: AbortSignal,
                       f: () => Promise<attempt<value>>)
    : Promise<cdn_result<value>>
  {
    for (let n = 1; ; n++)
    {
      // This takes care of cancellation before the original request and
      // cancellation during the pause following a failed attempt.
      //
      // In particular, the wait implementation need not throw on
      // cancellation since we come back here before doing any more
      // work.
      //
      if (sig.aborted)
        return failed (aborted);

      const r = await f ();

      // The attempt gets to decide if repeating it is likely to be of
      // any use. A completed attempt, successful or otherwise, is the
      // outcome of the operation as far as we are concerned.
      //
      if (r.kind !== "retry")
        return r;

      // We have exhausted the attempts. There is no longer any point
      // in communicating that the failure might be transient since we
      // are returning control to the caller.
      //
      // Recover the original nature of the failure for the caller's
      // benefit. An unsuccessful HTTP response is represented by its
      // status throughout the retry machinery whereas a failed fetch
      // or body read will normally have left us with an exception.
      //
      // @@ This relies on the convention that a cause with a numeric
      //    status member represents an HTTP status. Perhaps we should
      //    make this distinction explicit in the retry result if we
      //    end up with more kinds of recoverable failures.
      //
      // @@ Note that cancellation during the last attempt may reach
      //    here as a body-read exception. We don't currently reexamine
      //    the signal before classifying such a failure.
      //
      if (n === attempts)
      {
        const c = r.cause;

        return typeof c === "object" && c !== null && "status" in c &&
               typeof c.status === "number"
          ? failed ({kind: "status", status: c.status})
          : failed ({kind: "network", cause: c});
      }

      // An attempt may have a particular reason for wanting a different
      // pause. A server asking us to come back later is one such case,
      // and an attempt that discarded an unusable partial file is
      // another.
      //
      // Note that zero is a meaningful override here. In that case
      // there is no condition we are waiting to change and we can
      // proceed with the next attempt immediately.
      //
      await this.#deps.wait (r.pause_ms ?? pauses_ms[n - 1] ?? 0, sig);
    }
  }
}

// The result of a single attempt.
//
// Most attempts can produce an ordinary CDN result. The extra kind is
// used for failures from which the attempt believes it can recover if
// invoked again.
//
// Keep this kind private to the implementation. By the time the result
// reaches the caller of a CDN operation, the question of whether to
// repeat an individual HTTP request has already been dealt with.
//
// The optional pause is an override of the retry loop's normal pause.
// In particular, an absent pause and a zero pause have quite different
// meanings.
//
type attempt<value> =
  | cdn_result<value>
  | {readonly kind:      "retry";
     readonly cause:     unknown;
     readonly pause_ms?: number | null};

function
done<value> (v: value): cdn_result<value>
{
  return {kind: "done", value: v};
}

function
failed (e: cdn_error): {readonly kind: "failed"; readonly error: cdn_error}
{
  return {kind: "failed", error: e};
}

function
invalid (what: string): {readonly kind: "failed"; readonly error: cdn_error}
{
  return failed ({kind: "invalid", what});
}

const channels: readonly string[] = ["stable", "nightly", "devel"];

function
is_channel (at: channel | build_id): at is channel
{
  // The channel names are reserved from the point of view of manifest
  // lookup (see manifest() above). Since both types have the same
  // representation at runtime, membership in this set is what establishes
  // the kind of reference we have.
  //
  return channels.includes (at);
}

// Obtain the pause requested by the server in a Retry-After header,
// returning null if we cannot make use of it.
//
function
retry_after (r: Response): number | null
{
  // Retry-After can be expressed as a number of seconds to wait or as
  // an HTTP date at which we may make another request.
  //
  // For now we only deal with the former. This is sufficient for the
  // responses we expect to see from the CDN and saves us from having
  // to take the difference between the server's clock and ours into
  // account.
  //
  // @@ Perhaps support the date form if we encounter a server that
  //    actually uses it.
  //
  const h = r.headers.get ("retry-after");

  if (h === null || !/^[0-9]+$/.test (h))
    return null;

  // Place an upper bound on what we are prepared to wait for a single
  // attempt. A server may ask us to come back in an hour, which would
  // make little sense for an operation the user is currently waiting
  // for.
  //
  // Note that we disregard the suggestion altogether if it exceeds
  // the limit. In this case the retry loop will use its normal pause.
  //
  // @@ Arguably, a Retry-After exceeding our limit should cause the
  //    operation to fail with 429 immediately. Retrying sooner than
  //    the server requested is unlikely to be particularly useful.
  //
  const ms = Number (h) * 1000;

  return ms <= max_retry_ms ? ms : null;
}

// Read a response body into memory as UTF-8 text, accepting at most
// limit bytes of it.
//
// A failure to read the body is considered recoverable since we may
// have lost the connection partway through the transfer. Exceeding the
// limit means we have been given a response that we cannot accept as
// a document.
//
async function
read_text (r: Response, limit: number): Promise<attempt<string>>
{
  const chunks: Uint8Array[] = [];
  let n = 0;

  try
  {
    // We could check Content-Length before reading the body, but that
    // would only tell us what the server claims it is going to send.
    // There may be no such header and, with content encoding involved,
    // it may describe a different representation of the body.
    //
    // Count the bytes as they are made available to us since this is
    // what we are actually going to accumulate in memory.
    //
    for await (const c of body_of (r))
    {
      n += c.length;

      // Check before retaining the chunk so that the accumulated
      // contents never exceed the limit. There is little point in
      // reading any further once we know we cannot accept the document.
      //
      // See the comment in body_of() regarding early termination of
      // the iteration.
      //
      if (n > limit)
        return invalid ("a document larger than the limit");

      chunks.push (c);
    }
  }
  catch (e)
  {
    // We don't have a document yet and, unlike an object, have nowhere
    // to keep the portion that we managed to obtain. Let the caller
    // repeat the request in its entirety.
    //
    return {kind: "retry", cause: e};
  }

  // Decode the accumulated bytes as a whole. An individual chunk may
  // end in the middle of a UTF-8 character, so decoding each chunk
  // separately would require us to maintain the decoder's state across
  // the reads.
  //
  // Since we need the entire document in memory for JSON.parse()
  // anyway, there is little to be gained from doing that here.
  //
  return done (Buffer.concat (chunks).toString ("utf8"));
}

// What we have of an object in a file.
//
// The hash is the SHA-256 state after feeding it the bytes already in
// the file, in their original order. It is intended to be continued
// with the bytes received from the server if the file turns out to be
// usable as the beginning of the object.
//
// Note that whole means the file has been verified to be the object.
// Its size alone is insufficient to establish this.
//
// A prefix with whole set to false need not have been verified. In
// fact, short of having the entire object, there is no way for us to
// establish from the digest that its contents are correct.
//
interface prefix
{
  readonly bytes: number;
  readonly hash:  Hash;
  readonly whole: boolean;
}

// Determine what portion of the object we have on disk and prepare
// the hash state from which a resumed download can continue.
//
// An unusable file is discarded if possible and is represented to the
// caller as an empty prefix. The next full response will be written
// from the beginning of the file.
//
async function
read_prefix (path: string,
             size: number,
             digest: sha256_digest): Promise<prefix>
{
  const h     = createHash ("sha256");
  const none  = {bytes: 0, hash: h, whole: false};
  let n: number;

  try
  {
    // Establish the size before going to the trouble of reading the
    // contents. If the file is larger than the object then it cannot
    // possibly be a prefix of it and there is no reason to hash it.
    //
    n = (await stat (path)).size;
  }
  catch
  {
    // Ordinarily this will mean we have no file yet, which is a perfectly
    // normal situation.
    //
    // For now we treat any failure to establish its size the same way.
    // If there is something wrong with the path that prevents us from
    // creating the file then we will learn about it when we attempt to
    // save the response.
    //
    // @@ Perhaps distinguish ENOENT from the other failures here to
    //    avoid making a request for an object we have little chance
    //    of being able to save.
    //
    return none;
  }

  if (n > size)
  {
    // We don't know how the file ended up being larger than the object.
    // It could conceivably contain the entire object followed by some
    // extraneous bytes, but recovering it would require us to make
    // assumptions about the origin of those contents.
    //
    // For now discard the file and obtain the object again.
    //
    await remove_quietly (path);
    return none;
  }

  try
  {
    // Hash what we already have before asking the server for the
    // remaining bytes. This way the hash computed at the end of the
    // download will account for the entire file without requiring us
    // to read it once more after writing the rest.
    //
    // Note that this assumes nobody else is modifying the file while
    // we are examining it or downloading the remainder. In particular,
    // the size obtained above must describe the same contents that
    // we are feeding into the hash here.
    //
    // @@ We rely on the caller having exclusive use of the destination
    //    file for the duration of the operation. If object downloads
    //    become concurrent across processes, we will need to revisit
    //    this assumption.
    //
    for await (const c of createReadStream (path))
    {
      if (Buffer.isBuffer (c))
        h.update (c);
    }
  }
  catch
  {
    // We may have managed to read some of the file before encountering
    // the failure. There is little sense in retaining the file if we
    // cannot establish the hash state corresponding to its contents.
    //
    // Note that we cannot return none here since its hash is the one
    // we have potentially fed some of the file into. Construct a fresh
    // hash corresponding to an empty file.
    //
    await remove_quietly (path);
    return {bytes: 0, hash: createHash ("sha256"), whole: false};
  }

  // If we have fewer bytes than the object then this is all we can
  // establish for now. We will find out whether the contents were
  // correct once we have downloaded the remaining bytes and computed
  // the digest of the whole thing.
  //
  if (n < size)
    return {bytes: n, hash: h, whole: false};

  // If the file is of the expected size then we can establish whether
  // we have the object without going to the server at all.
  //
  // Use a copy of the hash for this since digest() finalizes its state.
  // The hash in the returned prefix is normally maintained in a state
  // in which more bytes could be fed into it.
  //
  if (h.copy ().digest ("hex") === digest)
    return {bytes: n, hash: h, whole: true};

  // The file is of the right size but its contents are wrong. In this
  // case there is no range we could request that would turn it into
  // the object (at least none that we can derive from the information
  // we have).
  //
  // Start from scratch, including the hash.
  //
  await remove_quietly (path);
  return {bytes: 0, hash: createHash ("sha256"), whole: false};
}

// Obtain the starting offset from the Content-Range header of a partial
// response, returning null if we cannot establish it.
//
function
range_start (r: Response): number | null
{
  // For a resumed download we are primarily interested in whether
  // the first byte in the response is the one that belongs immediately
  // after what we have on disk.
  //
  // We leave the actual extent of the response to be established as
  // we consume its body. In particular, save_object() will reject a
  // completed transfer that leaves us with anything other than the
  // expected number of bytes and digest.
  //
  // @@ We only recognize the beginning of the Content-Range syntax
  //    here. Perhaps we should validate the entire header, including
  //    its advertised object size, before starting to consume the
  //    response.
  //
  const m = /^bytes ([0-9]+)-/.exec (r.headers.get ("content-range") ?? "");

  return m?.[1] === undefined ? null : Number (m[1]);
}

// Write the response body to the object's file, continuing from the
// supplied prefix if there is one.
//
// A successful return establishes that the byte count and digest of
// the resulting contents agree with what the caller expected.
//
// On a recoverable failure the portion written so far is left in the
// file for the next attempt to examine.
//
async function
save_object (r: Response,
             digest: sha256_digest,
             size: number,
             path: string,
             report: (bytes: number) => void,
             after: prefix | null): Promise<attempt<null>>
{
  // There are two possible starting states here.
  //
  // If the server gave us the entire object then whatever was in the
  // file before is of no further use. Open it for writing, which
  // truncates it, and start with an empty hash.
  //
  // If we are continuing a download then the existing contents are
  // already accounted for in the hash supplied by the caller. Open
  // the file for appending and carry on from the corresponding byte
  // count.
  //
  // Note that the file, hash, and count must agree on where we are
  // starting. In particular, retaining the hash from an earlier
  // attempt while truncating the file would result in a digest for
  // contents that have little to do with what we end up writing.
  //
  const h = after === null ? createHash ("sha256") : after.hash;
  const f = await open (path, after === null ? "w" : "a");
  let n   = after === null ? 0 : after.bytes;

  // Note that opening the file is outside the try block below. A
  // failure to open the destination is normally something the caller
  // will have to deal with (the destination directory may have become
  // inaccessible, for example).
  //
  // @@ The response body has already been obtained by the time we
  //    attempt to open the file. We should probably dispose of it if
  //    opening the file fails.
  //
  try
  {
    // Consume the response incrementally so that there is no need to
    // have the entire object in memory. This is fairly significant
    // for some of the objects we expect to be downloading.
    //
    // Await each write before asking for another chunk. Apart from
    // keeping the amount of data we have outstanding reasonably
    // small, this gives us a straightforward point at which to report
    // progress.
    //
    for await (const c of body_of (r))
    {
      n += c.length;

      // The manifest tells us how large the resulting file should be.
      // As soon as we have received more than that, we know that the
      // response cannot turn into the object we asked for.
      //
      // Check before writing the chunk. Among other things, this
      // prevents a server continuously sending data from causing us
      // to grow the destination file indefinitely.
      //
      if (n > size)
        return failed ({kind: "corrupt"});

      // Feed the bytes into the hash in the same order in which they
      // are written to the file. There is no need to seek through the
      // resulting file to compute the digest after the download.
      //
      // Note that if the write throws, the hash and n may describe
      // more data than actually ended up in the file. This is fine
      // since neither survives a failed attempt. The next attempt
      // derives both afresh from the file's actual contents.
      //
      // @@ This assumes that a successful write() writes the entire
      //    chunk. FileHandle.write() can report a short write without
      //    throwing, so we should probably account for bytesWritten
      //    here. As things stand, the hash describes the received
      //    bytes, which need not all have been written.
      //
      h.update (c);
      await f.write (c);

      // Report the position we have reached in the object as a whole,
      // including any portion that was already in the file when this
      // attempt started.
      //
      // Note that this can be less than the value reported by an
      // earlier attempt if, for example, the server ignored a range
      // request and we had to start the file from scratch. The caller
      // should interpret the value as the current progress of this
      // object and allow it to go backwards.
      //
      report (n);
    }
  }
  catch (e)
  {
    // We may have lost the connection after receiving a substantial
    // portion of the response. As long as we can leave the file behind,
    // the next attempt should be able to continue from that point.
    //
    // Note that the exception could have come from writing the file
    // as well. For now we make no distinction here and let the retry
    // machinery have another go at completing the download.
    //
    // @@ We probably ought to distinguish file system failures from
    //    response-body failures. Retrying a write that failed with
    //    ENOSPC, for example, is unlikely to help and may obscure the
    //    actual reason the operation failed.
    //
    return {kind: "retry", cause: e};
  }
  finally
  {
    // Close the file before handing control back to the retry loop.
    // The next attempt may open it for reading or attempt to discard
    // it, which should take place with this handle out of the way
    // (particularly on Windows).
    //
    // Note that we don't synchronize the file here. A file left by
    // an interrupted download is treated as unverified on the next
    // invocation, so we can recover from having lost some of the
    // writes.
    //
    // The durability requirements of a completed object being put into
    // use belong to the code that manages the installation.
    //
    // @@ A failure to close the file will currently propagate past
    //    the retry machinery, potentially replacing an earlier failure.
    //
    await f.close ();
  }

  // Receiving the end of the response tells us that the server has
  // finished sending what it intended to send. We still have to
  // establish that this amounts to the object we requested.
  //
  // Check the size before finalizing the hash. A shorter response is
  // of no use to us as a completed object and there is no reason to
  // compute its digest.
  //
  // Note that a response which ends normally but leaves us with fewer
  // bytes than expected is treated as corruption. A response that
  // throws partway through is treated as an interrupted download (see
  // above). In the latter case the HTTP implementation has given us
  // some indication that the transfer did not proceed as intended.
  //
  // @@ The verification here is of the byte stream we handed to the
  //    file. Its correspondence to the actual contents depends on the
  //    write() assumption above.
  //
  return n === size && h.digest ("hex") === digest
    ? done (null)
    : failed ({kind: "corrupt"});
}

// Return the body of a response as a sequence of byte chunks.
//
// The two users of this function differ mostly in what they do with
// the chunks. Keep the mechanics of consuming a response in one place
// so neither needs to concern itself with the underlying reader.
//
async function*
body_of (r: Response): AsyncGenerator<Uint8Array>
{
  // Some successful HTTP responses have no body. Represent this in
  // the same way as a body that contains no bytes, leaving it to the
  // caller to decide whether that is meaningful for what it asked for.
  //
  // For a document this will presumably result in a JSON decoding
  // failure. For an object it is conceivable that an empty body is
  // precisely what we were after.
  //
  if (r.body === null)
    return;

  const reader = r.body.getReader ();

  try
  {
    for (;;)
    {
      // Don't read ahead of the consumer. After yielding a chunk we
      // will only get back here once the caller asks for another one,
      // which gives it an opportunity to finish dealing with the
      // previous chunk.
      //
      // This is particularly useful for the object download where
      // consuming a chunk involves an asynchronous file system write.
      //
      const c = await reader.read ();

      if (c.done)
        return;

      yield c.value;
    }
  }
  finally
  {
    // The iteration may end with the entire body having been consumed
    // or with the caller deciding that it has seen enough. The latter
    // happens, for example, if the response turns out to be larger
    // than we are prepared to accept.
    //
    // In either case release our reader's claim on the stream.
    //
    // @@ Releasing the reader's lock doesn't cancel the underlying
    //    stream. If the caller stopped consuming the body before its
    //    end, we should probably cancel it here to avoid leaving the
    //    response outstanding until something else disposes of it.
    //
    reader.releaseLock ();
  }
}

async function
remove_quietly (path: string): Promise<void>
{
  try
  {
    await unlink (path);
  }
  catch
  {
    // We are normally here to discard a file whose contents are of
    // no further use to us. If the file doesn't exist then we already
    // have what we wanted.
    //
    // If we couldn't remove an existing file then it is conceivable
    // that we can still truncate it when opening it for a subsequent
    // full download. In any case, the caller will have another
    // opportunity to discover what it can do with the path.
    //
    // There is little to be gained from replacing the original
    // download failure with a failure to clean up after it here.
    //
    // Note that this makes removal a best-effort operation. A subsequent
    // attempt must still establish what is actually in the file and
    // cannot assume that the path has ceased to exist.
    //
  }
}
