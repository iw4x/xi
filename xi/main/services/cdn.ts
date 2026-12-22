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
  readonly root:      string;       // With its trailing slash.
  readonly connect:   () => fetch_function;
  readonly part_size: number;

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

const parts_at_once = 8;

const connections = 64;

export class http_cdn implements cdn
{
  readonly #deps: cdn_deps;
  readonly #pool: fetch_function[] = [];

  #next = 0;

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

    if (size > this.#deps.part_size)
      return this.#parts (url, digest, size, path, sig, report);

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

  // Download an object in parts, with each part going into a separate
  // file. This allows us to have several requests in flight for the same
  // object and to resume each of them independently.
  //
  // The individual parts are of little use to us outside of this
  // function. As far as the caller is concerned, either we have the
  // entire object and have verified its contents or the download has
  // failed.
  //
  async #parts (url: string,
                digest: sha256_digest,
                size: number,
                path: string,
                sig: AbortSignal,
                report: (bytes: number) => void): Promise<cdn_result<null>>
  {
    // We may already have the assembled object (the previous invocation
    // could have been interrupted before the caller got around to using
    // it). Check for this before going to the trouble of downloading
    // anything.
    //
    if ((await read_prefix (path, size, digest)).whole)
      return done (null);

    // Divide the object into parts of the configured size, with the
    // last one potentially being smaller. Note that we use inclusive
    // offsets here, which is how the ranges are specified in HTTP.
    //
    // We derive the names of the part files from their positions in the
    // object so that we can find them again without having to keep any
    // record of what was being downloaded when we were interrupted.
    //
    // @@ This assumes that the part size doesn't change between
    //    invocations. Perhaps we should make it part of the file name?
    //
    const n  = this.#deps.part_size;
    const ps = Array.from ({length: Math.ceil (size / n)}, (_, i): part => ({
      path:  `${path}.${String (i)}`,
      first: i * n,
      last:  Math.min (size, (i + 1) * n) - 1,
    }));

    // Keep track of how much we have of each part, including what was
    // left on disk by earlier attempts. A worker reports its progress
    // in terms of the part it is currently downloading and we translate
    // that into progress on the object as a whole.
    //
    const have  = new Map<number, number> ();
    const queue = [...ps.keys ()];
    const first: {failed: cdn_result<null> | null; thrown: Error | null} =
      {failed: null, thrown: null};

    // Recalculate the total from the last reported size of each part.
    // Note that the amount we have of a part can go down (see #part()
    // for the situations in which we have to start a part afresh).
    //
    // @@ The number of parts should be sufficiently small for this to
    //    be insignificant.
    //
    const total = (): number =>
      [...have.values ()].reduce ((a, b) => a + b, 0);

    // Have each worker take the next available part as soon as it is
    // done with its current one. This way a particularly slow request
    // does not prevent us from making progress on the remaining parts
    // with the other workers.
    //
    const worker = async (): Promise<void> =>
    {
      for (let i = queue.shift (); i !== undefined; i = queue.shift ())
      {
        const q = ps[i];

        // Bail out if another worker has encountered a failure from
        // which it could not recover. There is little point in starting
        // another part at this stage since we won't be able to assemble
        // the object on this invocation anyway.
        //
        if (first.failed !== null || first.thrown !== null || q === undefined)
          return;

        // Retry at the granularity of a part. Each attempt establishes
        // how much of the part we have on disk, so a retry may amount
        // to fetching only the last few bytes of what was originally
        // quite a large request.
        //
        let r: cdn_result<null>;

        try
        {
          r = await this.#retry (sig, () =>
            this.#part (url, q, sig, (b) =>
            {
              have.set (i, b);
              report (total ());
            }));
        }
        catch (e)
        {
          first.thrown ??= e instanceof Error ? e : new Error (String (e));
          return;
        }

        if (r.kind === "failed")
        {
          // Other workers may fail for much the same reason shortly
          // after this one (think of losing the network connection).
          // Keep the first failure as the one to report to the caller.
          //
          first.failed ??= r;
          return;
        }
      }
    };

    // Wait for all the workers to finish. In particular, a worker may
    // still be writing its part after another worker has recorded a
    // failure. We want all such activity to have ceased by the time
    // we return control to the caller, who may decide to do something
    // with the files we have left behind.
    //
    await Promise.all (Array.from ({length: parts_at_once}, worker));

    // Leave the parts on disk in case the caller tries the download
    // again. Some of them may have been downloaded in their entirety
    // by now and it would be unfortunate to have to fetch them again.
    //
    if (first.thrown !== null)
      throw first.thrown;

    if (first.failed !== null)
      return first.failed;

    // At this point we have the expected number of bytes for each part.
    // It remains to establish whether putting them together in their
    // original order actually gives us the object we asked for.
    //
    const r = await join_parts (ps, path, digest, size);

    if (r.kind === "failed")
    {
      // Something we have downloaded is corrupt. Since the digest
      // covers the entire object, we cannot tell which part (or even
      // how many of them) contributed the bad data.
      //
      // Discard all the parts in this case. Otherwise, on the next
      // invocation we would find them to be of the expected size,
      // assemble the same object, and end up here again without having
      // fetched a single byte from the server.
      //
      for (const q of ps)
        await remove_quietly (q.path);

      await remove_quietly (path);
    }

    return r;
  }

  // Make one attempt at downloading the remainder of a part. What
  // constitutes the remainder is established afresh on each invocation
  // from the file on disk.
  //
  async #part (url: string,
               q: part,
               sig: AbortSignal,
               report: (bytes: number) => void): Promise<attempt<null>>
  {
    const length = q.last - q.first + 1;
    let   have   = await size_of (q.path);

    // If we have more bytes than there are in this part, then something
    // must have gone wrong on an earlier invocation (or perhaps the
    // file was left behind by a different version of the downloader).
    // There is little basis for assuming that the first length bytes
    // are correct either, so start afresh.
    //
    if (have > length)
    {
      await remove_quietly (q.path);
      have = 0;
    }

    // Account for what we found on disk before doing anything that
    // involves the server. In particular, there may be nothing left
    // for us to fetch.
    //
    report (have);

    // Note that we consider the download of a part complete based on
    // its size alone. The contents will be checked when we assemble
    // the object (see join_parts()).
    //
    if (have === length)
      return done (null);

    // The size of the file tells us where to resume within the part,
    // whereas the server needs an offset within the object. The end
    // of the requested range stays the same irrespective of how much
    // of the part we already have.
    //
    const g = await this.#get (url, sig, q.first + have, q.last);

    if (g.kind !== "done")
    {
      // The server considers the requested range unsatisfiable. There
      // isn't much sense in retrying with the same offset, so see if
      // starting from the beginning of the part makes a difference.
      //
      // Note that the retry is still subject to the usual limit on
      // the number of attempts. If the range for the entire part is
      // unsatisfiable, then we have a more fundamental problem here.
      //
      if (g.kind === "failed" && g.error.kind === "status" &&
          g.error.status === 416)
      {
        await remove_quietly (q.path);
        return {kind: "retry", cause: {status: 416}, pause_ms: 0};
      }

      return g;
    }

    // A successful HTTP response is insufficient here. Some servers
    // can disregard a Range header and respond with the entire object.
    // Appending such a response to what we have would make the part
    // unusable.
    //
    // Check that we got a partial response and that its first byte is
    // the one immediately following the contents of our file. Leave
    // checking how much data actually arrives to save_part().
    //
    if (g.value.status !== 206 || range_start (g.value) !== q.first + have)
    {
      // We are done with this response without having read its body.
      // Cancel it explicitly since the server could still be sending
      // us quite a bit of data.
      //
      await g.value.body?.cancel ();

      // Try without the existing prefix on the off chance that there
      // is something about the resumed request that the server didn't
      // like.
      //
      // @@ If the server doesn't support range requests at all, then
      //    we will eventually exhaust the retries here. Should we
      //    arrange to fall back to downloading the object in one go?
      //
      await remove_quietly (q.path);
      return {kind: "retry", cause: {status: g.value.status}, pause_ms: 0};
    }

    // From this point on we can append the response body to the part
    // file. Should we get interrupted in the process, the next attempt
    // will pick up from wherever the write left off.
    //
    return save_part (g.value, q.path, have, length, report);
  }

  // Return the next connection from the pool, establishing one on first
  // use of the corresponding slot.
  //
  #connection (): fetch_function
  {
    // For now we distribute the requests among the connections in a
    // round-robin fashion. The idea is that if we have several requests
    // going out in quick succession, we should give each connection a
    // chance to handle one before coming back to the first connection.
    //
    // @@ We could presumably do a better job here if we kept track of
    //    how many requests are outstanding on each connection. For now
    //    the distribution seems adequate for what we use the pool for.
    //
    const n = this.#next++ % connections;

    // There is little sense in establishing all the connections upfront
    // since we may never get around to using some of them. So we establish
    // each one as we come across its slot for the first time and keep it
    // around for subsequent requests that happen to be assigned to the
    // same slot.
    //
    const f = this.#pool[n] ?? this.#deps.connect ();

    this.#pool[n] = f;

    return f;
  }

  async #get (path: string,
              sig: AbortSignal,
              from = 0,
              last: number | null = null): Promise<attempt<Response>>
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
      const to = last === null ? "" : String (last);

      r = await this.#connection () (this.#deps.root + path, {
        signal:  sig,
        cache:   "no-store",
        headers: from === 0 && last === null
          ? {}
          : {range: `bytes=${String (from)}-${to}`},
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

// A portion of an object that we download into a separate file. The offsets
// are relative to the object, with the file itself starting at offset zero.
//
// Note that having a file of the expected size only means that there is
// nothing more for us to fetch for this part. We only have the digest of
// the object as a whole and so have to defer checking the contents until
// we put the parts together (see join_parts()).
//
interface part
{
  readonly path:  string;
  readonly first: number;
  readonly last:  number;
}

async function
size_of (path: string): Promise<number>
{
  // See how much of the part we already have on disk. If we cannot
  // establish this, proceed on the assumption that we have none. If
  // there is something wrong with the file or its directory, then
  // presumably we will run into it when trying to open the file for
  // writing.
  //
  try
  {
    return (await stat (path)).size;
  }
  catch
  {
    return 0;
  }
}

async function
save_part (r: Response,
           path: string,
           have: number,
           length: number,
           report: (bytes: number) => void): Promise<attempt<null>>
{
  // We may have made some progress on this part in an earlier attempt,
  // in which case the response should start where the file on disk
  // ends. Open the file for appending and count the bytes from the
  // beginning of the part, including for the purposes of reporting
  // progress.
  //
  const f = await open (path, "a");
  let n   = have;

  try
  {
    for await (const c of body_of (r))
    {
      n += c.length;

      // Bail out before writing anything past the end of the part. If
      // the server is sending us more than we asked for, then there is
      // something sufficiently wrong with the response that we should
      // stop downloading it.
      //
      if (n > length)
        return failed ({kind: "corrupt"});

      // Report the progress once the write has completed. Note that the
      // next attempt will establish how much we have by looking at the
      // file on disk, irrespective of what we last reported here.
      //
      // @@ Should we handle a short write here? FileHandle.write() can
      //    return having written fewer bytes than requested.
      //
      await f.write (c);
      report (n);
    }
  }
  catch (e)
  {
    // Leave whatever we managed to write in place. If, for example,
    // the connection went away close to the end of a large part, then
    // there should be very little left to fetch on the next attempt.
    //
    return {kind: "retry", cause: e};
  }
  finally
  {
    await f.close ();
  }

  // We can get to the end of the response body without an exception and
  // still be missing some of the part. Treat this the same way as losing
  // the connection partway through the response.
  //
  return n === length
    ? done (null)
    : {kind: "retry", cause: new Error ("a part ended early")};
}

async function
join_parts (ps: readonly part[],
            path: string,
            digest: sha256_digest,
            size: number): Promise<cdn_result<null>>
{
  // We expect the parts to be in the order in which they occur in the
  // object. This allows us to write the object sequentially and, at the
  // same time, calculate its digest without having to read the resulting
  // file back in (which could be quite large).
  //
  // Open the destination afresh since we may have gotten partway through
  // assembling the same object on an earlier invocation. The part files
  // should still be there in this case.
  //
  const h = createHash ("sha256");
  const f = await open (path, "w");
  let n   = 0;

  try
  {
    for (const q of ps)
    {
      // A part may itself have been downloaded over a number of attempts.
      // At this point we have no way of telling whether all those attempts
      // produced the correct bytes. Feed the entire contents of each part
      // into the same hash state as we go from one part to the next.
      //
      for await (const c of createReadStream (q.path))
      {
        if (!(c instanceof Buffer))
          throw new Error ("a part read as text");

        // Note that we calculate the digest from the bytes we are about
        // to write. This assumes that write() writes the entire buffer.
        //
        // @@ Same short write issue as in save_part().
        //
        h.update (c);
        await f.write (c);
        n += c.length;
      }
    }
  }
  finally
  {
    await f.close ();
  }

  // This is the first point at which we can establish that what we have
  // downloaded is in fact the object we asked for. In particular, all the
  // parts could have been of the expected size and one of them could
  // still have contained data from the wrong object.
  //
  // Note that if the digest doesn't match, we have no way of telling
  // which of the parts contributed the bad data.
  //
  if (n !== size || h.digest ("hex") !== digest)
    return failed ({kind: "corrupt"});

  // Now that we have assembled and checked the object, there is no
  // further use for the individual parts. Delay removing them until
  // this point so that, for example, running out of disk space during
  // assembly does not cost us everything we have downloaded so far.
  //
  for (const q of ps)
    await remove_quietly (q.path);

  return done (null);
}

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
