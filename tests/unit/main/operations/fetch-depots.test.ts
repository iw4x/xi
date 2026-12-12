import {
  createHash,
} from "node:crypto";

import {
  mkdir,
  mkdtemp,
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
  fetch_depots,
  prepare_depots,
} from "../../../../xi/main/operations/fetch-depots";

import {
  file_tree,
} from "../../../../xi/main/services/tree";

import {
  ss,
} from "../core/fixtures";

import {
  no_steam,
} from "./no-steam";

import type {
  depot_end,
  prepared,
} from "../../../../xi/main/operations/fetch-depots";

import type {
  depot_plan,
  steam,
  steam_error,
  steam_result,
} from "../../../../xi/main/core/contract";

let base = "";
let root = "";

beforeEach (async () =>
{
  base = await mkdtemp (join (tmpdir (), "xi-depots-"));
  root = join (base, "root");
  await mkdir (root);
});

afterEach (async () =>
{
  await rm (base, {recursive: true, force: true});
});

function
sha1 (s: string): string
{
  return createHash ("sha1").update (s).digest ("hex");
}

const depot = 10183;
const gid   = "83";

const files: Readonly<Record<string, readonly string[]>> = {
  "main\\a.iwd": ["aaaa", "bbbb", "cc"],
  "main\\b.ff":  ["dddd"],
  "IW4x.dll":    ["MW2!"],
};

const plan: depot_plan[] = [{depot, manifest: gid, size: 0}];

function
steam_manifest (): unknown
{
  return {
    depot_id:     depot,
    gid_manifest: gid,
    files:        Object.entries (files).map (([filename, cs]) =>
    {
      let offset = 0;

      return {
        filename,
        size:       String (cs.join ("").length),
        flags:      0,
        linktarget: null,
        chunks:     cs.map ((c) =>
        {
          const r = {sha: sha1 (c), offset: String (offset),
                     cb_original: c.length};
          offset += c.length;
          return r;
        }),
      };
    }),
  };
}

interface fake
{
  readonly steam:     steam;
  readonly manifests: number[];
  readonly chunks:    string[];
  abort_after:        number | null;
  gate:               Promise<undefined> | null;
  requested:          (n: number) => Promise<undefined>;
}

function
make_fake (fails: Readonly<Record<string, readonly steam_error[]>> = {},
           controller: AbortController | null = null): fake
{
  const by_sha = new Map (Object.values (files).flat ().map ((c) =>
    [sha1 (c), c]));
  const left = new Map (Object.entries (fails).map (([c, es]) =>
    [c, [...es]]));

  const waiters: {readonly n: number; readonly d: () => void}[] = [];

  const f: fake = {
    manifests:   [],
    chunks:      [],
    abort_after: null,
    gate:        null,
    requested:   (n) =>
    {
      const d = Promise.withResolvers<undefined> ();

      if (f.chunks.length >= n)
        d.resolve (undefined);
      else
        waiters.push ({n, d: () => {d.resolve (undefined);}});

      return d.promise;
    },
    steam:       {
      ...no_steam,
      manifest: (_s, _app, d): Promise<steam_result<unknown>> =>
      {
        f.manifests.push (d);
        return Promise.resolve ({kind: "done", value: steam_manifest ()});
      },
      chunk: (_s, _app, _d, sha): Promise<steam_result<Uint8Array>> =>
      {
        const c = by_sha.get (sha) ?? "";
        f.chunks.push (c);

        for (const w of waiters.filter ((x) => f.chunks.length >= x.n))
          w.d ();

        if (f.abort_after !== null && f.chunks.length > f.abort_after)
        {
          controller?.abort ();
          return Promise.resolve ({kind: "cancelled"});
        }

        const e = left.get (c)?.shift ();
        const r: steam_result<Uint8Array> = e === undefined
          ? {kind: "done", value: Buffer.from (c)}
          : {kind: "failed", error: e};

        return (f.gate ?? Promise.resolve (undefined)).then (() => r);
      },
    },
  };

  return f;
}

const tree = (): file_tree => new file_tree (root, join (base, "home"));

async function
prepare (f: fake,
         skip: ReadonlySet<string> = new Set (),
         sig = new AbortController ().signal,
         reports: [number, number][] = []): Promise<prepared>
{
  const p = await prepare_depots ({steam: f.steam}, tree (), ss, plan, skip,
                                  sig, (d, t) => {reports.push ([d, t]);});

  if (!("manifests" in p))
    throw new Error (`not prepared: ${p.kind}`);

  return p;
}

async function
fetch (f: fake,
       p: prepared,
       sig = new AbortController ().signal,
       reports: [number, number][] = [])
  : Promise<{readonly kind: "done"} | depot_end>
{
  return fetch_depots ({steam: f.steam}, tree (), ss, p, sig,
                       (d, t) => {reports.push ([d, t]);});
}

async function
journal (): Promise<unknown>
{
  return JSON.parse (await readFile (join (root, ".xi/journal.json"),
                                     "utf8"));
}

describe ("a first download", () =>
{
  test ("writes every file, reporting the bytes", async () =>
  {
    const f = make_fake ();
    const p = await prepare (f);
    const reports: [number, number][] = [];

    expect (p.total).toBe (18);
    expect (await fetch (f, p, undefined, reports)).toEqual ({kind: "done"});

    expect (await readFile (join (root, "main/a.iwd"), "utf8"))
      .toBe ("aaaabbbbcc");
    expect (await readFile (join (root, "IW4x.dll"), "utf8")).toBe ("MW2!");
    expect (reports.at (-1)).toEqual ([18, 18]);
    expect (await journal ()).toMatchObject ({depots: [{
      depot, gid, partial: [],
      finished: [{path: "IW4x.dll", size: 4},
                 {path: "main/a.iwd", size: 10},
                 {path: "main/b.ff", size: 4}],
    }]});
  });

  test ("requests the chunks of every file at once", async () =>
  {
    const f    = make_fake ();
    const p    = await prepare (f);
    const gate = Promise.withResolvers<undefined> ();

    f.gate = gate.promise;

    const run = fetch (f, p);

    await f.requested (5);
    expect (f.chunks.toSorted ()).toEqual (
      ["MW2!", "aaaa", "bbbb", "cc", "dddd"]);

    gate.resolve (undefined);
    expect (await run).toEqual ({kind: "done"});
  });

  test ("leaves the files IW4x installs", async () =>
  {
    const f = make_fake ();
    const p = await prepare (f, new Set (["iw4x.dll"]));

    expect (p.total).toBe (14);
    await fetch (f, p);

    expect (f.chunks).not.toContain ("MW2!");
  });

  test ("keeps the manifest, and uses it next time", async () =>
  {
    await prepare (make_fake ());

    const f = make_fake ();
    await prepare (f);

    expect (f.manifests).toEqual ([]);
  });
});

describe ("resuming", () =>
{
  test ("the journal's chunks aren't fetched again", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await mkdir (join (root, "main"));
    await writeFile (join (root, "main/a.iwd"), "aaaa\0\0\0\0\0\0");
    await writeFile (join (root, ".xi/journal.json"), JSON.stringify ({
      version: 1,
      depots:  [{depot, gid, finished: [{path: "IW4x.dll", size: 4}],
                 partial: [{path: "main/a.iwd", chunks: [0]}]}],
    }));
    await writeFile (join (root, "IW4x.dll"), "MW2!");

    const f = make_fake ();
    const p = await prepare (f);

    expect (p.done).toBe (8);
    await fetch (f, p);

    expect (f.chunks.sort ()).toEqual (["bbbb", "cc", "dddd"]);
    expect (await readFile (join (root, "main/a.iwd"), "utf8"))
      .toBe ("aaaabbbbcc");
  });

  test ("a finished file that is gone starts over", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, ".xi/journal.json"), JSON.stringify ({
      version: 1,
      depots:  [{depot, gid, finished: [{path: "IW4x.dll", size: 4}],
                 partial: []}],
    }));

    const f = make_fake ();
    await fetch (f, await prepare (f));

    expect (f.chunks).toContain ("MW2!");
  });

  test ("without the journal, the files there are checked", async () =>
  {
    await mkdir (join (root, "main"));
    await writeFile (join (root, "main/a.iwd"), "aaaaXXXXcc");
    await writeFile (join (root, "IW4x.dll"), "MW2!");
    await writeFile (join (root, "main/b.ff"), "short");

    const f = make_fake ();
    const p = await prepare (f);

    expect (p.done).toBe (10);
    await fetch (f, p);

    expect (f.chunks.sort ()).toEqual (["bbbb", "dddd"]);
    expect (await readFile (join (root, "main/b.ff"), "utf8")).toBe ("dddd");
  });

  test ("checking the files there reports as their chunks match", async () =>
  {
    await mkdir (join (root, "main"));
    await writeFile (join (root, "main/a.iwd"), "aaaaXXXXcc");
    await writeFile (join (root, "IW4x.dll"), "MW2!");
    await writeFile (join (root, "main/b.ff"), "short");

    const reports: [number, number][] = [];
    await prepare (make_fake (), undefined, undefined, reports);

    expect (reports).toEqual ([[0, 18], [4, 18], [6, 18], [10, 18], [10, 18]]);
  });

  test ("another manifest's journal is checked like none", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, ".xi/journal.json"), JSON.stringify ({
      version: 1,
      depots:  [{depot, gid: "1", finished: [{path: "IW4x.dll", size: 4}],
                 partial: []}],
    }));
    await writeFile (join (root, "IW4x.dll"), "XXXX");

    const f = make_fake ();
    await fetch (f, await prepare (f));

    expect (f.chunks).toContain ("MW2!");
  });
});

describe ("failures", () =>
{
  test ("a chunk is fetched again, twice", async () =>
  {
    const f = make_fake ({cc: [{kind: "corrupt"}, {kind: "timeout"}]});

    expect (await fetch (f, await prepare (f))).toEqual ({kind: "done"});
    expect (f.chunks.filter ((c) => c === "cc").length).toBe (3);
  });

  test ("a chunk that keeps failing its check is XI-2002", async () =>
  {
    const f = make_fake ({cc: [{kind: "corrupt"}, {kind: "corrupt"},
                               {kind: "corrupt"}]});

    expect (await fetch (f, await prepare (f))).toEqual (
      {kind: "failed", failure: {code: "XI-2002", class: "other"}});
  });

  test ("a refusal isn't fetched again", async () =>
  {
    const f = make_fake ({cc: [{kind: "eresult", eresult: 15}]});

    expect (await fetch (f, await prepare (f))).toEqual (
      {kind: "failed", failure: {code: "XI-1015", class: "other"}});
    expect (f.chunks.filter ((c) => c === "cc").length).toBe (1);
  });

  test ("an explicit rate limit is its own end", async () =>
  {
    const f = make_fake ({dddd: [{kind: "eresult", eresult: 84}]});

    expect (await fetch (f, await prepare (f))).toEqual (
      {kind: "rate_limited"});
  });

  test ("a manifest with an invalid path is XI-2003", async () =>
  {
    const f = make_fake ();
    const s: steam = {
      ...f.steam,
      manifest: () => Promise.resolve ({kind:  "done",
                                        value: {depot_id:     depot,
                                                gid_manifest: gid,
                                                files:        [{
                                                  filename: "..\\x",
                                                  size:     "0",
                                                  flags:    0,
                                                  chunks:   [],
                                                }]}}),
    };

    expect (await prepare_depots ({steam: s}, tree (), ss, plan, new Set (),
                                  new AbortController ().signal,
                                  () => {})).toEqual (
      {kind: "failed", failure: {code: "XI-2003", class: "other"}});
  });

  test ("the journal has the chunks of a file that failed", async () =>
  {
    const f = make_fake ({cc: [{kind: "eresult", eresult: 15}]});

    await fetch (f, await prepare (f));

    expect (await journal ()).toMatchObject ({depots: [{
      finished: [{path: "IW4x.dll", size: 4}, {path: "main/b.ff", size: 4}],
      partial:  [{path: "main/a.iwd", chunks: [0, 1]}],
    }]});
  });

  test ("the journal lists a file's chunks in order", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, ".xi/journal.json"), JSON.stringify ({
      version: 1,
      depots:  [{depot, gid, finished: [],
                 partial: [{path: "main/a.iwd", chunks: [1, 0]}]}],
    }));

    const f = make_fake ({cc: [{kind: "eresult", eresult: 15}]});

    await fetch (f, await prepare (f));

    expect (await journal ()).toMatchObject ({depots: [{
      partial: [{path: "main/a.iwd", chunks: [0, 1]}],
    }]});
  });

  test ("the journal has what finished", async () =>
  {
    const f = make_fake ({dddd: [{kind: "eresult", eresult: 15}]});

    await fetch (f, await prepare (f));

    expect (await journal ()).toMatchObject ({depots: [{
      finished: [{path: "IW4x.dll", size: 4}, {path: "main/a.iwd", size: 10}],
    }]});
  });
});

test ("cancelling stops with the journal written", async () =>
{
  const a = new AbortController ();
  const f = make_fake ({}, a);
  const p = await prepare (f);

  f.abort_after = 3;

  expect (await fetch (f, p, a.signal)).toEqual ({kind: "cancelled"});

  const got      = f.chunks.slice (0, 3);
  const finished: {path: string; size: number}[] = [];
  const partial: {path: string; chunks: number[]}[] = [];

  const named = Object.entries (files)
    .map (([n, c]): [string, readonly string[]] =>
      [n.replaceAll ("\\", "/"), c])
    .toSorted (([x], [y]) => x < y ? -1 : x > y ? 1 : 0);

  for (const [name, cs] of named)
  {
    const have = cs.flatMap ((c, i) => got.includes (c) ? [i] : []);

    if (have.length === cs.length)
      finished.push ({path: name, size: cs.join ("").length});
    else
      partial.push ({path: name, chunks: have});
  }

  expect (await journal ()).toMatchObject ({depots: [{finished, partial}]});
});
