import {
  createHash,
} from "node:crypto";

import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";

import {
  tmpdir,
} from "node:os";

import {
  join,
} from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import {
  try_parse_build,
  try_parse_component,
  try_parse_digest,
  try_parse_index,
} from "../../../../xi/shared/content";

import {
  http_cdn,
} from "../../../../xi/main/services/cdn";

import type {
  build_id,
  component_name,
  sha256_digest,
} from "../../../../xi/shared/content";

import type {
  cdn_result,
} from "../../../../xi/main/core/contract";

const root = "https://cdn.test/";

type answer = Response | Error;

interface server
{
  readonly cdn:      http_cdn;
  readonly urls:     string[];
  readonly inits:    RequestInit[];
  readonly waits_ms: number[];
}

function
make_server (answers: answer[]): server
{
  const s: server = {
    cdn:      new http_cdn ({
      root,
      part_size: 1024 * 1024,
      connect:   () => (url, init): Promise<Response> =>
      {
        s.urls.push (url);
        s.inits.push (init);

        const a = answers.shift ();

        if (a === undefined)
          return Promise.reject (new Error ("no more answers"));

        return a instanceof Error ? Promise.reject (a) : Promise.resolve (a);
      },
      wait: (ms): Promise<void> =>
      {
        s.waits_ms.push (ms);
        return Promise.resolve ();
      },
    }),
    urls:     [],
    inits:    [],
    waits_ms: [],
  };

  return s;
}

function
json (v: unknown, status = 200): Response
{
  return new Response (JSON.stringify (v), {status});
}

function
status (n: number, headers: Record<string, string> = {}): Response
{
  return new Response (null, {status: n, headers});
}

function
make_component (): component_name
{
  const c = try_parse_component ("client");

  if (c === null)
    throw new Error ("invalid component");

  return c;
}

function
make_build (s: string): build_id
{
  const b = try_parse_build (s);

  if (b === null)
    throw new Error ("invalid build");

  return b;
}

const client = make_component ();
const index  = {format: 1, components: ["client"]};
const sig    = new AbortController ().signal;

function
kind_of<value> (r: cdn_result<value>): string
{
  return r.kind === "done" ? "done" : r.error.kind;
}

describe ("documents", () =>
{
  test ("the index is fetched from the root, never from a cache", async () =>
  {
    const s = make_server ([json (index)]);
    const r = await s.cdn.index (sig);

    expect (r).toEqual ({kind: "done", value: try_parse_index (index)});
    expect (s.urls).toEqual ([`${root}components.json`]);
    expect (s.inits[0]?.cache).toBe ("no-store");
  });

  test ("a channel's and a build's manifests differ in path", async () =>
  {
    const s = make_server ([status (404), status (404)]);

    await s.cdn.manifest (client, "nightly", sig);
    await s.cdn.manifest (client, make_build ("b2"), sig);

    expect (s.urls).toEqual ([`${root}components/client/nightly.json`,
                              `${root}components/client/builds/b2.json`]);
  });

  test ("a history has its own path", async () =>
  {
    const s = make_server ([status (404)]);

    await s.cdn.history (client, "devel", sig);

    expect (s.urls).toEqual (
      [`${root}components/client/devel.history.json`]);
  });

  test.each ([
    {what: "not JSON",           body: "{nope"},
    {what: "not a valid index",  body: '{"format": 2, "components": []}'},
  ]) ("$what is invalid", async ({body}) =>
  {
    const s = make_server ([new Response (body)]);

    expect (kind_of (await s.cdn.index (sig))).toBe ("invalid");
    expect (s.urls.length).toBe (1);
  });

  test ("a document above the limit is refused early", async () =>
  {
    let chunks = 0;

    const body = new ReadableStream<Uint8Array> ({
      pull: (c): void =>
      {
        chunks++;
        c.enqueue (new Uint8Array (1024 * 1024));
      },
    });

    const s = make_server ([new Response (body)]);

    expect (kind_of (await s.cdn.index (sig))).toBe ("invalid");
    expect (chunks).toBeLessThan (8);
  });
});

describe ("retries", () =>
{
  test ("a status that won't pass fails at once", async () =>
  {
    const s = make_server ([status (403)]);

    expect (await s.cdn.index (sig)).toEqual (
      {kind: "failed", error: {kind: "status", status: 403}});
    expect (s.waits_ms).toEqual ([]);
  });

  test ("a 5xx is tried again after a pause", async () =>
  {
    const s = make_server ([status (503), json (index)]);

    expect (kind_of (await s.cdn.index (sig))).toBe ("done");
    expect (s.waits_ms).toEqual ([1000]);
  });

  test ("a network error is tried four times, pausing more", async () =>
  {
    const e = new Error ("ECONNRESET");
    const s = make_server ([e, e, e, e, json (index)]);

    expect (await s.cdn.index (sig)).toEqual (
      {kind: "failed", error: {kind: "network", cause: e}});
    expect (s.waits_ms).toEqual ([1000, 2000, 4000]);
    expect (s.urls.length).toBe (4);
  });

  test ("a 5xx that doesn't pass fails with its status", async () =>
  {
    const s = make_server ([status (502), status (502), status (502),
                            status (503)]);

    expect (await s.cdn.index (sig)).toEqual (
      {kind: "failed", error: {kind: "status", status: 503}});
  });

  test.each ([
    {after: "5",   wait_ms: 5000},
    {after: "120", wait_ms: 1000},
    {after: "Wed, 21 Oct 2026 07:28:00 GMT", wait_ms: 1000},
  ]) ("a 429 with Retry-After $after waits", async ({after, wait_ms}) =>
  {
    const s = make_server ([status (429, {"retry-after": after}),
                            json (index)]);

    await s.cdn.index (sig);

    expect (s.waits_ms).toEqual ([wait_ms]);
  });

  test ("an aborted signal fails without a request", async () =>
  {
    const c = new AbortController ();
    c.abort ();

    const s = make_server ([json (index)]);

    expect (kind_of (await s.cdn.index (c.signal))).toBe ("aborted");
    expect (s.urls).toEqual ([]);
  });

  test ("an abort during a pause fails as aborted", async () =>
  {
    const c = new AbortController ();
    const s = make_server ([status (503), json (index)]);

    const cdn = new http_cdn ({
      root,
      part_size: 1024 * 1024,
      connect:   () => (url, init): Promise<Response> =>
      {
        s.urls.push (url);
        s.inits.push (init);
        return Promise.resolve (status (503));
      },
      wait: (): Promise<void> =>
      {
        c.abort ();
        return Promise.resolve ();
      },
    });

    expect (kind_of (await cdn.index (c.signal))).toBe ("aborted");
    expect (s.urls.length).toBe (1);
  });
});

describe ("objects", () =>
{
  let dir = "";

  beforeEach (async () =>
  {
    dir = await mkdtemp (join (tmpdir (), "xi-cdn-"));
  });

  afterEach (async () =>
  {
    await rm (dir, {recursive: true, force: true});
  });

  const data = Buffer.from ("an object's contents");

  function
  digest_of (b: Uint8Array): sha256_digest
  {
    const hex = createHash ("sha256").update (b).digest ("hex");
    const d   = try_parse_digest (hex);

    if (d === null)
      throw new Error ("invalid digest");

    return d;
  }

  test ("an object is saved, verified, and reported", async () =>
  {
    const d    = digest_of (data);
    const s    = make_server ([new Response (data)]);
    const path = join (dir, "o");
    const seen: number[] = [];

    const r = await s.cdn.object (d, data.length, path, sig,
                                  (n) => {seen.push (n);});

    expect (r).toEqual ({kind: "done", value: null});
    expect (await readFile (path)).toEqual (data);
    expect (seen.at (-1)).toBe (data.length);
    expect (s.urls).toEqual (
      [`${root}objects/${d.slice (0, 2)}/${d}`]);
  });

  test.each ([
    {what: "another digest", body: Buffer.from ("AN OBJECT'S CONTENTS")},
    {what: "fewer bytes",    body: data.subarray (0, 5)},
    {what: "more bytes",     body: Buffer.concat ([data, data])},
  ]) ("$what is corrupt, and the file removed", async ({body}) =>
  {
    const s = make_server ([new Response (body)]);
    const r = await s.cdn.object (digest_of (data), data.length,
                                  join (dir, "o"), sig, () => {});

    expect (kind_of (r)).toBe ("corrupt");
    expect (await readdir (dir)).toEqual ([]);
  });

  interface ranged
  {
    readonly cdn:    http_cdn;
    readonly ranges: [number, string][];
    whole:           Set<string>;
    gate:            Promise<undefined> | null;
    requested:       (n: number) => Promise<undefined>;
  }

  function
  make_ranged (body: Buffer): ranged
  {
    let connections = 0;
    const waiters: {readonly n: number; readonly d: () => void}[] = [];

    const bytes = new Uint8Array (body);
    const s: ranged = {
      ranges:    [],
      whole:     new Set (),
      gate:      null,
      requested: (n) =>
      {
        const d = Promise.withResolvers<undefined> ();

        if (s.ranges.length >= n)
          d.resolve (undefined);
        else
          waiters.push ({n, d: () => {d.resolve (undefined);}});

        return d.promise;
      },
      cdn:    new http_cdn ({
        root,
        part_size: 4,
        wait:      () => Promise.resolve (),
        connect:   () =>
        {
          const i = connections++;

          return (_url: string, init: RequestInit): Promise<Response> =>
          {
            const r = new Headers (init.headers).get ("range") ?? "";
            const m = /^bytes=([0-9]+)-([0-9]+)$/.exec (r);

            s.ranges.push ([i, r]);

            for (const w of waiters.filter ((x) => s.ranges.length >= x.n))
              w.d ();

            if (m === null || s.whole.delete (r))
              return Promise.resolve (new Response (bytes.slice ()));

            const a  = Number (m[1]);
            const b  = Number (m[2]);
            const cr = `bytes ${String (a)}-${String (b)}/` +
                       String (body.length);

            const answer = new Response (bytes.slice (a, b + 1), {
              status:  206,
              headers: {"content-range": cr},
            });

            return (s.gate ?? Promise.resolve (undefined)).then (() => answer);
          };
        },
      }),
    };

    return s;
  }

  test ("a large object comes in parts, one connection each", async () =>
  {
    const body = Buffer.from ("0123456789");
    const s    = make_ranged (body);
    const path = join (dir, "o");
    const seen: number[] = [];

    const r = await s.cdn.object (digest_of (body), body.length, path, sig,
                                  (n) => {seen.push (n);});

    expect (r).toEqual ({kind: "done", value: null});
    expect (await readFile (path)).toEqual (body);
    expect (await readdir (dir)).toEqual (["o"]);
    expect (seen.at (-1)).toBe (body.length);
    expect (s.ranges.map (([, x]) => x).toSorted ()).toEqual (
      ["bytes=0-3", "bytes=4-7", "bytes=8-9"]);
    expect (new Set (s.ranges.map (([c]) => c)).size).toBe (3);
  });

  test ("a part resumes from its file", async () =>
  {
    const body = Buffer.from ("0123456789");
    const s    = make_ranged (body);
    const path = join (dir, "o");

    await writeFile (`${path}.1`, "45");

    expect (kind_of (await s.cdn.object (digest_of (body), body.length,
                                         path, sig, () => {})))
      .toBe ("done");
    expect (s.ranges.map (([, x]) => x)).toContain ("bytes=6-7");
    expect (await readFile (path)).toEqual (body);
  });

  test ("a part answered whole is asked again", async () =>
  {
    const body = Buffer.from ("0123456789");
    const s    = make_ranged (body);
    const path = join (dir, "o");

    s.whole = new Set (["bytes=4-7"]);

    expect (kind_of (await s.cdn.object (digest_of (body), body.length,
                                         path, sig, () => {})))
      .toBe ("done");
    expect (s.ranges.filter (([, x]) => x === "bytes=4-7").length).toBe (2);
    expect (await readFile (path)).toEqual (body);
  });

  test ("a part that throws ends the object after the others", async () =>
  {
    const body  = Buffer.from ("0123456789");
    const s     = make_ranged (body);
    const path  = join (dir, "o");
    const g     = Promise.withResolvers<undefined> ();
    const fault = new Error ("report");
    let   thrown = false;
    let   ended  = false;

    s.gate = g.promise;

    const r = s.cdn.object (digest_of (body), body.length, path, sig, () =>
    {
      if (!thrown)
      {
        thrown = true;
        throw fault;
      }
    }).finally (() => {ended = true;});

    await s.requested (2);
    expect (ended).toBe (false);

    g.resolve (undefined);
    await expect (r).rejects.toBe (fault);

    const sizes = await Promise.all (s.ranges.map (([, x]) =>
    {
      const n = ["bytes=0-3", "bytes=4-7", "bytes=8-9"].indexOf (x);

      return readFile (`${path}.${String (n)}`).then ((b) => b.length);
    }));

    expect (sizes.toSorted ()).toEqual ([2, 4]);
  });

  test ("parts that aren't the object are corrupt, and removed", async () =>
  {
    const body = Buffer.from ("0123456789");
    const s    = make_ranged (Buffer.from ("9876543210"));

    expect (kind_of (await s.cdn.object (digest_of (body), body.length,
                                         join (dir, "o"), sig, () => {})))
      .toBe ("corrupt");
    expect (await readdir (dir)).toEqual ([]);
  });

  test ("a partial file is resumed with a range", async () =>
  {
    const path = join (dir, "o");
    await writeFile (path, data.subarray (0, 8));

    const rest = new Response (data.subarray (8), {
      status:  206,
      headers: {"content-range": `bytes 8-${String (data.length - 1)}/` +
                                 String (data.length)},
    });

    const s = make_server ([rest]);
    const r = await s.cdn.object (digest_of (data), data.length, path, sig,
                                  () => {});

    expect (r.kind).toBe ("done");
    expect (await readFile (path)).toEqual (data);
    expect (new Headers (s.inits[0]?.headers).get ("range")).toBe (
      "bytes=8-");
  });

  test.each ([
    {what: "the whole object",   first: (): Response => new Response (data)},
    {what: "a range elsewhere",  first: (): Response => new Response (
      data, {status: 206, headers: {"content-range": "bytes 0-19/20"}})},
  ]) ("an answer of $what starts over", async ({first}) =>
  {
    const path = join (dir, "o");
    await writeFile (path, data.subarray (0, 8));

    const s = make_server ([first (), new Response (data)]);
    const r = await s.cdn.object (digest_of (data), data.length, path, sig,
                                  () => {});

    expect (r.kind).toBe ("done");
    expect (await readFile (path)).toEqual (data);
  });

  test ("a range the server can't satisfy starts over", async () =>
  {
    const path = join (dir, "o");
    await writeFile (path, data.subarray (0, 8));

    const s = make_server ([status (416), new Response (data)]);
    const r = await s.cdn.object (digest_of (data), data.length, path, sig,
                                  () => {});

    expect (r.kind).toBe ("done");
    expect (new Headers (s.inits[1]?.headers).get ("range")).toBeNull ();
    expect (s.waits_ms).toEqual ([0]);
  });

  test ("a whole file is verified without a request", async () =>
  {
    const path = join (dir, "o");
    await writeFile (path, data);

    const s = make_server ([]);

    expect ((await s.cdn.object (digest_of (data), data.length, path, sig,
                                 () => {})).kind).toBe ("done");
    expect (s.urls).toEqual ([]);
  });

  test ("a whole file that isn't the object is fetched again", async () =>
  {
    const path = join (dir, "o");
    await writeFile (path, Buffer.from ("AN OBJECT'S CONTENTS"));

    const s = make_server ([new Response (data)]);

    expect ((await s.cdn.object (digest_of (data), data.length, path, sig,
                                 () => {})).kind).toBe ("done");
    expect (await readFile (path)).toEqual (data);
  });

  test ("a file that was cut short is kept for the next attempt", async () =>
  {
    const path = join (dir, "o");
    const e    = new Error ("ECONNRESET");

    let sent = false;

    const broken = (): Response => new Response (
      new ReadableStream<Uint8Array> ({
        pull: (c): void =>
        {
          if (sent)
            c.error (e);
          else
          {
            sent = true;
            c.enqueue (data.subarray (0, 8));
          }
        },
      }));

    const s = make_server ([broken (), e, e, e]);
    const r = await s.cdn.object (digest_of (data), data.length, path, sig,
                                  () => {});

    expect (kind_of (r)).toBe ("network");
    expect (await readFile (path)).toEqual (data.subarray (0, 8));
  });

  test ("an endless object stops at its size", async () =>
  {
    const endless = new ReadableStream<Uint8Array> ({
      pull: (c): void => {c.enqueue (new Uint8Array (1024));},
    });

    const s = make_server ([new Response (endless)]);
    const r = await s.cdn.object (digest_of (data), data.length,
                                  join (dir, "o"), sig, () => {});

    expect (kind_of (r)).toBe ("corrupt");
  });

  test ("a failure while streaming is tried again", async () =>
  {
    let first = true;

    const broken = new ReadableStream<Uint8Array> ({
      pull: (c): void =>
      {
        if (first)
        {
          first = false;
          c.enqueue (data.subarray (0, 3));
        }
        else
          c.error (new Error ("ECONNRESET"));
      },
    });

    const s = make_server ([new Response (broken), new Response (data)]);
    const r = await s.cdn.object (digest_of (data), data.length,
                                  join (dir, "o"), sig, () => {});

    expect (r.kind).toBe ("done");
    expect (await readFile (join (dir, "o"))).toEqual (data);
  });
});

test ("requests take 64 connections in turn, each made once", async () =>
{
  const used: number[] = [];
  let made = 0;

  const cdn = new http_cdn ({
    root,
    part_size: 1024,
    wait:      (): Promise<void> => Promise.resolve (),
    connect:   (): (() => Promise<Response>) =>
    {
      const i = made++;

      return (): Promise<Response> =>
      {
        used.push (i);
        return Promise.resolve (Response.json (index));
      };
    },
  });

  for (let n = 0; n < 130; n++)
    expect ((await cdn.index (sig)).kind).toBe ("done");

  expect (made).toBe (64);
  expect (used.slice (0, 3)).toEqual ([0, 1, 2]);
  expect (used.slice (63, 66)).toEqual ([63, 0, 1]);
});
