import {
  createHash,
} from "node:crypto";

import {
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
  expect,
  test,
} from "vitest";

import {
  try_parse_manifest,
} from "../../../../xi/shared/content";

import {
  count_iw4x,
  make_download,
} from "../../../../xi/main/operations/download";

import {
  file_tree,
} from "../../../../xi/main/services/tree";

import {
  installation,
  ss,
} from "../core/fixtures";

import {
  no_steam,
} from "./no-steam";

import type {
  download_deps,
} from "../../../../xi/main/operations/download";

import type {
  cdn,
  cdn_result,
  commit_result,
  download_progress,
  download_value,
  installation as installation_type,
  logger,
  outcome,
  record,
  steam_error,
  steam_result,
} from "../../../../xi/main/core/contract";

import type {
  manifest,
} from "../../../../xi/shared/content";

import type {
  failure,
} from "../../../../xi/shared/view";

let base = "";
let root = "";

beforeEach (async () =>
{
  base = await mkdtemp (join (tmpdir (), "xi-download-"));
  root = join (base, "root");
});

afterEach (async () =>
{
  await rm (base, {recursive: true, force: true});
});

function
sha (algorithm: string, s: string): string
{
  return createHash (algorithm).update (s).digest ("hex");
}

const cdn_of: cdn = {
  index:   () => Promise.reject (new Error ("no index")),
  history: () => Promise.reject (new Error ("no history")),

  manifest: (c, at, sig): Promise<cdn_result<manifest>> =>
  {
    if (sig.aborted)
      return Promise.resolve ({kind: "failed", error: {kind: "aborted"}});

    const m = try_parse_manifest ({
      format:    1,
      component: c,
      version:   at,
      created:   "2026-01-01T00:00:00.000Z",
      files:     [{path:   "iw4x.bin",
                   size:   Buffer.byteLength (at),
                   sha256: sha ("sha256", at)}],
      moves:     [],
      removes:   [],
    }, c);

    return Promise.resolve (m === null
      ? {kind: "failed", error: {kind: "invalid", what: "test"}}
      : {kind: "done", value: m});
  },

  object: async (_d, size, path, _sig, report): Promise<cdn_result<null>> =>
  {
    await writeFile (path, installation.target.builds[0]?.build ?? "");
    report (size);
    return {kind: "done", value: null};
  },
};

const depot_files: Readonly<Record<string, string>> = {
  "main\\a.iwd": "aaaa",
  "IW4x.bin":    "ZZZZ",
};

const quiet: logger = {
  debug: () => {},
  info:  () => {},
  warn:  () => {},
  error: () => {},
};

interface fake
{
  readonly deps:    download_deps;
  readonly calls:   string[];
  readonly commits: record[];
}

interface options
{
  readonly free?:    number;
  readonly fails?:   steam_error | null;
  readonly commit?:  commit_result;
}

function
make_fake (o: options = {}): fake
{
  const calls: string[]   = [];
  const commits: record[] = [];

  return {
    calls,
    commits,
    deps: {
      cdn:        cdn_of,
      log:        quiet,
      make_tree:  (r) => new file_tree (r, join (base, "home")),
      free_space: () => Promise.resolve (o.free ?? 1_000_000),
      steam:      {
        ...no_steam,
        manifest: (): Promise<steam_result<unknown>> => Promise.resolve ({
          kind:  "done",
          value: {
            depot_id:     10183,
            gid_manifest: "83",
            files:        Object.entries (depot_files).map (([n, c]) => ({
              filename:   n,
              size:       String (c.length),
              flags:      0,
              linktarget: null,
              chunks:     [{sha: sha ("sha1", c), offset: "0",
                            cb_original: c.length}],
            })),
          },
        }),
        chunk: (_s, _a, _d, h): Promise<steam_result<Uint8Array>> =>
        {
          const c = Object.values (depot_files).find (
            (x) => sha ("sha1", x) === h) ?? "";

          calls.push (`chunk ${c}`);

          return Promise.resolve (o.fails === undefined || o.fails === null
            ? {kind: "done", value: Buffer.from (c)}
            : {kind: "failed", error: o.fails});
        },
        disconnect: (): void => {calls.push ("disconnect");},
      },
      store: {
        load:   () => Promise.reject (new Error ("no load")),
        commit: (r): Promise<commit_result> =>
        {
          commits.push (r);
          return Promise.resolve (o.commit ?? {kind: "done"});
        },
      },
    },
  };
}

const i: installation_type = {
  ...installation,
  depots: [{depot: 10183, manifest: "83", size: 8}],
};

async function
run (f: fake,
     sig = new AbortController ().signal,
     reports: download_progress[] = [])
  : Promise<outcome<download_value, failure>>
{
  return make_download (f.deps) ({installation: {...i, root}, session: ss},
                                 sig,
                                 (p) => {reports.push (p);});
}

const denied = Object.assign (new Error ("x"), {code: "EACCES"});

test ("the depots, the session ended, IW4x, then the record", async () =>
{
  const f = make_fake ();
  const reports: download_progress[] = [];
  const r = await run (f, undefined, reports);

  const next = {...i, root, phase: "installed", installed: i.target};

  expect (r).toEqual ({kind:  "done",
                       value: {kind: "done", installation: next}});
  expect (await readFile (join (root, "main/a.iwd"), "utf8")).toBe ("aaaa");
  expect (await readFile (join (root, "iw4x.bin"), "utf8"))
    .toBe (i.target.builds[0]?.build);
  expect (f.calls).toEqual (["chunk aaaa", "disconnect"]);
  expect (f.commits).toEqual ([{version: 2, installation: next}]);
  expect (reports.at (0)?.phase).toBe ("depots");
  expect (reports.at (-1)?.phase).toBe ("iw4x");
});

test ("progress counts both phases and never goes back", async () =>
{
  const reports: download_progress[] = [];
  await run (make_fake (), undefined, reports);

  const done   = reports.flatMap ((p) => p.step === "fetching" ? [p.done] : []);
  const totals = new Set (reports.map ((p) => p.total));

  expect (done).toEqual (done.toSorted ((a, b) => a - b));
  expect (done.at (-1)).toBe ([...totals][0]);
  expect (totals.size).toBe (1);
  expect (reports.at (-1)?.step).toBe ("finishing");
});

test.each ([
  {what:     "nothing in place",
   counted:  [100, 40, 0, 40],
   expected: {done: 100, total: 140}},
  {what:     "fetching",
   counted:  [100, 40, 25, 40],
   expected: {done: 125, total: 140}},
  {what:     "some in place",
   counted:  [100, 40, 5, 10],
   expected: {done: 135, total: 140}},
  {what:     "shared objects",
   counted:  [100, 40, 30, 30],
   expected: {done: 140, total: 140}},
  {what:     "an engine total past the size",
   counted:  [100, 40, 50, 50],
   expected: {done: 140, total: 140}},
] as const) ("IW4x's count with $what", ({counted, expected}) =>
{
  const [depots, size, done, total] = counted;

  expect (count_iw4x (depots, size, done, total)).toEqual (expected);
});

test ("what doesn't fit is no space, before anything is fetched", async () =>
{
  const f = make_fake ({free: 5});
  const size = Buffer.byteLength (i.target.builds[0]?.build ?? "");

  expect (await run (f)).toEqual ({kind:  "done",
                                   value: {kind:          "no_space",
                                           location:      root,
                                           free_size:     5,
                                           required_size: 4 + size}});
  expect (f.calls).toEqual ([]);
});

test ("a rate limit is the download's outcome", async () =>
{
  const f = make_fake ({fails: {kind: "eresult", eresult: 84}});

  expect (await run (f)).toEqual (
    {kind: "done", value: {kind: "rate_limited", retry_at_ms: null}});
});

test ("a depot failure is the download's", async () =>
{
  const f = make_fake ({fails: {kind: "eresult", eresult: 15}});

  expect (await run (f)).toEqual (
    {kind: "failed", failure: {code: "XI-1015", class: "other"}});
});

test ("a record that isn't committed is classified", async () =>
{
  const f = make_fake ({commit: {kind: "failed", error: denied}});

  expect (await run (f)).toEqual (
    {kind: "failed", failure: {code: "XI-3001", class: "other"}});
});

test ("a download cancelled at once is cancelled", async () =>
{
  const a = new AbortController ();
  a.abort ();

  expect (await run (make_fake (), a.signal)).toEqual ({kind: "cancelled"});
});
