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
  try_parse_index,
  try_parse_history,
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
// The CDN is an Apache server behind Cloudflare. What goes wrong with it is
// probably what goes wrong with any web server: now and then a request is
// dropped, the server answers 5xx while it restarts, and Cloudflare answers
// 429 when it thinks we ask too often. All of that tends to pass, so we try
// again a few times with a growing pause. Any other status isn't going to
// change by waiting, so we give up on it right away.
//

// The requests, which the composition root makes with Electron's
// net.fetch(): Cloudflare refuses some clients' default User-Agent
// (Python's, for one) and accepts Chromium's.
//
export type fetch_function = (
  url:  string,
  init: RequestInit
) => Promise<Response>;

export interface cdn_deps
{
  readonly root:  string;           // With its trailing slash.
  readonly fetch: fetch_function;

  // Pause for the time, returning early when the signal aborts.
  //
  readonly wait: (ms: number, sig: AbortSignal) => Promise<void>;
}

const attempts = 4;

// The pause before each attempt after the first, and the most that a 429's
// Retry-After can ask for.
//
const pauses_ms         = [1000, 2000, 4000];
const max_retry_ms      = 60 * 1000;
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
    return this.#document ("components.json", sig, try_parse_index);
  }

  async manifest (c: component_name,
                  at: channel | build_id,
                  sig: AbortSignal): Promise<cdn_result<manifest>>
  {
    // A channel is one of a few fixed names and a build follows the build
    // grammar, but they could still be spelled the same, so the path says
    // which one it is.
    //
    const path = is_channel (at)
      ? `components/${c}/${at}.json`
      : `components/${c}/builds/${at}.json`;

    return this.#document (path, sig, (v) => try_parse_manifest (v, c));
  }

  async history (c: component_name,
                 ch: channel,
                 sig: AbortSignal): Promise<cdn_result<history>>
  {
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
    const url = `objects/${digest.slice (0, 2)}/${digest}`;

    const r = await this.#retry (sig, async () =>
    {
      // See what the file has already, which may be all of it.
      //
      const p = await read_prefix (path, size, digest);

      if (p.whole)
        return done (null);

      const g = await this.#get (url, sig, p.bytes);

      if (g.kind !== "done")
      {
        // A range the server can't satisfy: start over.
        //
        if (g.kind === "failed" && g.error.kind === "status" &&
            g.error.status === 416)
        {
          await remove_quietly (path);
          return {kind: "retry", cause: {status: 416}, pause_ms: 0};
        }

        return g;
      }

      // The server answers the rest (206), and the whole object (200) when
      // it ignores the range. A rest that starts elsewhere than we asked is
      // started over.
      //
      const rest = g.value.status === 206;

      if (rest && range_start (g.value) !== p.bytes)
      {
        await g.value.body?.cancel ();
        await remove_quietly (path);
        return {kind: "retry", cause: {status: 206}, pause_ms: 0};
      }

      return save_object (g.value,
                          digest,
                          size,
                          path,
                          report,
                          rest ? p : null);
    });

    // Keep the file for the next attempt, unless it isn't the object.
    //
    if (r.kind === "failed" && r.error.kind === "corrupt")
      await remove_quietly (path);

    return r;
  }

  // Fetch the document at the path and decode it with f.
  //
  async #document<value> (path: string,
                          sig: AbortSignal,
                          f: (v: unknown) => value | null)
    : Promise<cdn_result<value>>
  {
    return this.#retry (sig, async () =>
    {
      const g = await this.#get (path, sig);

      if (g.kind !== "done")
        return g;

      const text = await read_text (g.value, max_document_size);

      if (text.kind !== "done")
        return text;

      let v: unknown;

      try
      {
        v = JSON.parse (text.value);
      }
      catch
      {
        return invalid (`${path} isn't JSON`);
      }

      const d = f (v);
      return d === null ? invalid (`${path} doesn't decode`) : done (d);
    });
  }

  // Make one request. A status that may pass is retried by #retry(), which
  // the outcome tells through the "retry" kind.
  //
  async #get (path: string,
              sig: AbortSignal,
              from = 0): Promise<attempt<Response>>
  {
    let r: Response;

    try
    {
      r = await this.#deps.fetch (this.#deps.root + path, {
        signal:  sig,
        cache:   "no-store",
        headers: from === 0 ? {} : {range: `bytes=${String (from)}-`},
      });
    }
    catch (e)
    {
      return sig.aborted ? failed (aborted) : {kind: "retry", cause: e};
    }

    if (r.ok)
      return done (r);

    await r.body?.cancel ();

    if (r.status >= 500 || r.status === 429)
      return {kind:     "retry",
              cause:    {status: r.status},
              pause_ms: r.status === 429 ? retry_after (r) : null};

    return failed ({kind: "status", status: r.status});
  }

  // Run the attempt until it is done, fails, and the attempts run out,
  // pausing between them.
  //
  async #retry<value> (sig: AbortSignal,
                       f: () => Promise<attempt<value>>)
    : Promise<cdn_result<value>>
  {
    for (let n = 1; ; n++)
    {
      if (sig.aborted)
        return failed (aborted);

      const r = await f ();

      if (r.kind !== "retry")
        return r;

      if (n === attempts)
      {
        const c = r.cause;

        return typeof c === "object" && c !== null && "status" in c &&
               typeof c.status === "number"
          ? failed ({kind: "status", status: c.status})
          : failed ({kind: "network", cause: c});
      }

      await this.#deps.wait (r.pause_ms ?? pauses_ms[n - 1] ?? 0, sig);
    }
  }
}

// What one attempt gives: done, failed for good, and to be tried again
// (with the pause the server asked for, if any).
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
  return channels.includes (at);
}

// Return a 429's Retry-After in milliseconds, if it gives one in seconds and
// it isn't more than we accept. (The other form, an HTTP date, is ignored.)
//
function
retry_after (r: Response): number | null
{
  const h = r.headers.get ("retry-after");

  if (h === null || !/^[0-9]+$/.test (h))
    return null;

  const ms = Number (h) * 1000;
  return ms <= max_retry_ms ? ms : null;
}

// Read the body as text, refusing it once it is larger than the limit. A
// failure while reading is a network failure, which may pass.
//
async function
read_text (r: Response, limit: number): Promise<attempt<string>>
{
  const chunks: Uint8Array[] = [];
  let n = 0;

  try
  {
    for await (const c of body_of (r))
    {
      n += c.length;

      if (n > limit)
        return invalid ("a document larger than the limit");

      chunks.push (c);
    }
  }
  catch (e)
  {
    return {kind: "retry", cause: e};
  }

  return done (Buffer.concat (chunks).toString ("utf8"));
}

// What a file has of an object: its bytes so far, hashed, and whether it
// is the whole object, verified.
//
interface prefix
{
  readonly bytes: number;
  readonly hash:  Hash;
  readonly whole: boolean;
}

// Return what the file has of the object. A file that is too large, and one
// of the full size that isn't the object, are removed.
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
    n = (await stat (path)).size;
  }
  catch
  {
    return none;
  }

  if (n > size)
  {
    await remove_quietly (path);
    return none;
  }

  try
  {
    for await (const c of createReadStream (path))
    {
      if (Buffer.isBuffer (c))
        h.update (c);
    }
  }
  catch
  {
    await remove_quietly (path);
    return {bytes: 0, hash: createHash ("sha256"), whole: false};
  }

  if (n < size)
    return {bytes: n, hash: h, whole: false};

  if (h.copy ().digest ("hex") === digest)
    return {bytes: n, hash: h, whole: true};

  await remove_quietly (path);
  return {bytes: 0, hash: createHash ("sha256"), whole: false};
}

// Return where a 206 response's Content-Range starts, if it says.
//
function
range_start (r: Response): number | null
{
  const m = /^bytes ([0-9]+)-/.exec (r.headers.get ("content-range") ?? "");
  return m?.[1] === undefined ? null : Number (m[1]);
}

// Stream the object to the file, after what it has already (when the
// server sent the rest), hashing it as it arrives, and stop as soon as it
// has more bytes than its size.
//
async function
save_object (r: Response,
             digest: sha256_digest,
             size: number,
             path: string,
             report: (bytes: number) => void,
             after: prefix | null): Promise<attempt<null>>
{
  const h = after === null ? createHash ("sha256") : after.hash;
  const f = await open (path, after === null ? "w" : "a");
  let n   = after === null ? 0 : after.bytes;

  try
  {
    for await (const c of body_of (r))
    {
      n += c.length;

      if (n > size)
        return failed ({kind: "corrupt"});

      h.update (c);
      await f.write (c);
      report (n);
    }
  }
  catch (e)
  {
    return {kind: "retry", cause: e};
  }
  finally
  {
    await f.close ();
  }

  return n === size && h.digest ("hex") === digest
    ? done (null)
    : failed ({kind: "corrupt"});
}

// Return the response's body as chunks, an empty one for no body.
//
async function*
body_of (r: Response): AsyncGenerator<Uint8Array>
{
  if (r.body === null)
    return;

  const reader = r.body.getReader ();

  try
  {
    for (;;)
    {
      const c = await reader.read ();

      if (c.done)
        return;

      yield c.value;
    }
  }
  finally
  {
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
    // A file that isn't there is what we want, and a file we can't remove
    // is overwritten by the next attempt.
  }
}
