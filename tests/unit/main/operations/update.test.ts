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
  expect,
  test,
} from "vitest";

import {
  try_parse_history,
  try_parse_index,
  try_parse_manifest,
} from "../../../../xi/shared/content";

import {
  components_of,
} from "../../../../xi/main/operations/resolve";

import {
  make_recover,
  make_update,
  make_verify,
} from "../../../../xi/main/operations/update";

import {
  file_tree,
} from "../../../../xi/main/services/tree";

import {
  installed,
} from "../core/fixtures";

import type {
  update_deps,
} from "../../../../xi/main/operations/update";

import type {
  cdn,
  cdn_result,
  commit_result,
  installation,
  logger,
  outcome,
  record,
  target,
} from "../../../../xi/main/core/contract";

import type {
  failure,
} from "../../../../xi/shared/view";

let base = "";
let root = "";

beforeEach (async () =>
{
  base = await mkdtemp (join (tmpdir (), "xi-update-"));
  root = join (base, "root");
  await mkdir (root);
});

afterEach (async () =>
{
  await rm (base, {recursive: true, force: true});
});

function
sha (s: string): string
{
  return createHash ("sha256").update (s).digest ("hex");
}

// The CDN's world: each channel's builds of client, oldest first, each a
// file of its build's name. The other components have one build each.
//
type world = Readonly<Record<string, readonly string[]>>;

function
done<value> (v: value | null): cdn_result<value>
{
  return v === null
    ? {kind: "failed", error: {kind: "invalid", what: "test"}}
    : {kind: "done", value: v};
}

function
aborted<value> (sig: AbortSignal, v: () => cdn_result<value>)
  : Promise<cdn_result<value>>
{
  return Promise.resolve (sig.aborted
    ? {kind: "failed", error: {kind: "aborted"}}
    : v ());
}

function
make_cdn (w: world): cdn
{
  const builds = (c: string, ch: string): readonly string[] =>
    c === "client" ? w[ch] ?? [] : [`${c}1`];

  const contents = new Map<string, string> ();

  for (const ch of Object.keys (w))
  {
    for (const c of components_of ("linux"))
      for (const b of builds (c, ch))
        contents.set (sha (b), b);
  }

  return {
    index: (sig) => aborted (sig, () => done (try_parse_index (
      {format: 1, components: components_of ("linux")}))),

    history: (c, ch, sig) => aborted (sig, () => done (try_parse_history ({
      format:    1,
      component: c,
      channel:   ch,
      releases:  builds (c, ch).map ((b) => ({
        build: b, version: b, date: "2026-01-01T00:00:00.000Z",
      })),
    }, c, ch))),

    manifest: (c, at, sig) => aborted (sig, () => done (try_parse_manifest ({
      format:    1,
      component: c,
      version:   at,
      created:   "2026-01-01T00:00:00.000Z",
      files:     [{path:   c === "client" ? "client.bin" : `${c}.bin`,
                   size:   Buffer.byteLength (at),
                   sha256: sha (at)}],
      moves:     [],
      removes:   [],
    }, c))),

    object: async (d, size, path, sig, report): Promise<cdn_result<null>> =>
    {
      if (sig.aborted)
        return {kind: "failed", error: {kind: "aborted"}};

      await writeFile (path, contents.get (d) ?? "");
      report (size);
      return {kind: "done", value: null};
    },
  };
}

const quiet: logger = {
  debug: () => {},
  info:  () => {},
  warn:  () => {},
  error: () => {},
};

interface fake
{
  readonly deps:    update_deps;
  readonly commits: record[];
}

function
make_deps (w: world, commit: commit_result = {kind: "done"}): fake
{
  const commits: record[] = [];

  return {
    commits,
    deps: {
      cdn:       make_cdn (w),
      platform:  "linux",
      log:       quiet,
      make_tree: (r) => new file_tree (r, join (base, "home")),
      store:     {
        load:   () => Promise.reject (new Error ("no load")),
        commit: (r): Promise<commit_result> =>
        {
          commits.push (r);
          return Promise.resolve (commit);
        },
      },
    },
  };
}

function
settled (o: outcome<installation, failure>)
  : installation | failure | "cancelled"
{
  switch (o.kind)
  {
    case "done":      return o.value;
    case "cancelled": return "cancelled";
    case "failed":    return "kind" in o.failure
      ? {code: "XI-0002", class: "other"}
      : o.failure;
  }
}

const sig = new AbortController ().signal;

// The installation as installed at the client build given, on stable.
//
async function
at (build: string): Promise<installation>
{
  const f = make_deps ({stable: [build]});
  const i: installation = {...installed, root};
  const v = settled (await make_update (f.deps) (
    {installation: i, to: {channel: "stable", hold: null}}, sig, () => {}));

  if (typeof v !== "object" || !("root" in v))
    throw new Error ("unable to install");

  return v;
}

function
client_of (t: target | null): string
{
  return t?.builds.find ((b) => b.component === "client")?.build ?? "";
}

test ("an update installs the target and commits it", async () =>
{
  const i = await at ("c1");

  expect (client_of (i.installed)).toBe ("c1");
  expect (client_of (i.target)).toBe ("c1");
  expect (await readFile (join (root, "client.bin"), "utf8")).toBe ("c1");
});

test ("a verify of an unmoved channel repairs the files", async () =>
{
  const i = await at ("c1");
  const f = make_deps ({stable: ["c1"]});

  await writeFile (join (root, "client.bin"), "tampered");

  expect (settled (await make_verify (f.deps) (i, sig, () => {}))).toBe (i);
  expect (await readFile (join (root, "client.bin"), "utf8")).toBe ("c1");
  expect (f.commits).toEqual ([]);
});

test ("a verify follows the channel when it moved", async () =>
{
  const i = await at ("c1");
  const f = make_deps ({stable: ["c1", "c2"]});
  const reports: number[] = [];

  const v = settled (await make_verify (f.deps) (
    i, sig, (p) => {reports.push (p.done);}));

  expect (typeof v === "object" && "root" in v
    ? client_of (v.installed)
    : "").toBe ("c2");
  expect (f.commits.length).toBe (1);
  expect (reports.at (-1)).toBe (2);
});

test ("an update to another channel commits it", async () =>
{
  const i = await at ("c1");
  const f = make_deps ({stable: ["c1"], nightly: ["n1"]});

  const v = settled (await make_update (f.deps) (
    {installation: i, to: {channel: "nightly", hold: null}}, sig, () => {}));

  expect (typeof v === "object" && "root" in v ? v.target.channel : "")
    .toBe ("nightly");
  expect (await readFile (join (root, "client.bin"), "utf8")).toBe ("n1");
});

test ("a switch to a channel at the same builds commits it", async () =>
{
  const i = await at ("c1");
  const f = make_deps ({stable: ["c1"], nightly: ["c1"]});

  const v = settled (await make_update (f.deps) (
    {installation: i, to: {channel: "nightly", hold: null}}, sig, () => {}));

  expect (typeof v === "object" && "root" in v ? v.target.channel : "")
    .toBe ("nightly");
  expect (f.commits.length).toBe (1);
});

test ("a commit that fails is classified, the files in place", async () =>
{
  const i = await at ("c1");
  const e = Object.assign (new Error ("x"), {code: "ENOSPC"});
  const f = make_deps ({stable: ["c2"]}, {kind: "failed", error: e});

  expect (settled (await make_verify (f.deps) (i, sig, () => {}))).toEqual (
    {code: "XI-3000", class: "no_space"});
  expect (await readFile (join (root, "client.bin"), "utf8")).toBe ("c2");
});

test ("an abort is a cancellation", async () =>
{
  const c = new AbortController ();
  c.abort ();

  const i = {...installed, root};

  expect (settled (await make_verify (make_deps ({stable: ["c1"]}).deps) (
    i, c.signal, () => {}))).toBe ("cancelled");
});

test ("recover finishes a journal and gives the installation", async () =>
{
  const i = await at ("c1");

  await writeFile (join (root, ".xi/commit.json"), JSON.stringify ({
    version: 1,
    done:    0,
    steps:   [{kind: "remove_file", path: "client.bin"}],
    content: [],
  }));

  expect (settled (await make_recover (make_deps ({}).deps) (
    i, sig, () => {}))).toBe (i);
  expect (JSON.parse (await readFile (join (root, ".xi/content.json"),
                                      "utf8"))).toEqual (
    {version: 1, files: []});
});
