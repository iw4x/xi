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
  try_parse_file_path,
  try_parse_history,
  try_parse_index,
  try_parse_manifest,
} from "../../../../xi/shared/content";

import {
  format_kept_manifest,
  manifest_state,
} from "../../../../xi/main/operations/depot-state";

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

import {
  secret,
} from "../../../../xi/shared/secret";

import type {
  file_path,
} from "../../../../xi/shared/content";

import type {
  verify_deps,
} from "../../../../xi/main/operations/update";

import type {
  cdn,
  cdn_result,
  commit_result,
  download_progress,
  installation,
  logger,
  outcome,
  record,
  target,
  verify_result,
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
  readonly deps:    verify_deps;
  readonly commits: record[];
}

function
make_deps (w: world,
           commit: commit_result = {kind: "done"},
           account: string | null = "user"): fake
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
      credentials: {
        load:  () => Promise.resolve (account === null
          ? {kind: "none"}
          : {kind: "saved", account, token: new secret ("t")}),
        save:   () => Promise.reject (new Error ("no save")),
        remove: () => Promise.reject (new Error ("no remove")),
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

function
checked (o: outcome<verify_result, failure>)
  : installation | failure | "cancelled" | verify_result
{
  if (o.kind !== "done")
    return settled (o);

  return o.value.kind === "verified" ? o.value.installation : o.value;
}

function
fp (s: string): file_path
{
  const p = try_parse_file_path (s);

  if (p === null)
    throw new Error (`invalid path ${s}`);

  return p;
}

const sig = new AbortController ().signal;

async function
at (build: string): Promise<installation>
{
  const f = make_deps ({stable: [build]});
  const i: installation = {...installed, root};
  const v = settled (await make_update (f.deps) (
    {installation: i, to: {channel: "stable", hold: null}}, sig, () => {}));

  if (typeof v !== "object" || !("root" in v))
    throw new Error ("unable to install");

  await writeFile (join (root, "game.bin"), "game");

  const k = await new file_tree (root, join (base, "home")).write_state (
    manifest_state (10190, "1"),
    format_kept_manifest ({depot:       10190,
                           gid:         "1",
                           files:       [{path: fp ("game.bin"), size: 4,
                                          chunks: []},
                                         {path: fp ("Client.bin"), size: 9,
                                          chunks: []}],
                           directories: []}));

  if (k.kind !== "done")
    throw new Error ("unable to keep the manifest");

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

  expect (checked (await make_verify (f.deps) (i, sig, () => {}))).toBe (i);
  expect (await readFile (join (root, "client.bin"), "utf8")).toBe ("c1");
  expect (f.commits).toEqual ([]);
});

test ("a verify with a game file missing goes back to Steam", async () =>
{
  const i = await at ("c1");
  const f = make_deps ({stable: ["c1"]});

  await rm (join (root, "game.bin"));
  await writeFile (join (root, "client.bin"), "tampered");

  const next = {...i, phase: "installing" as const};

  expect (checked (await make_verify (f.deps) (i, sig, () => {}))).toEqual (
    {kind: "steam", installation: next, account: "user"});
  expect (f.commits).toEqual ([{version: 2, installation: next}]);
  expect (await readFile (join (root, "client.bin"), "utf8")).toBe ("tampered");
});

test ("a verify with a game file of another size needs Steam", async () =>
{
  const i = await at ("c1");
  const f = make_deps ({stable: ["c1"]}, {kind: "done"}, null);

  await writeFile (join (root, "game.bin"), "short");

  expect (checked (await make_verify (f.deps) (i, sig, () => {}))).toEqual (
    {kind: "steam", installation: {...i, phase: "installing"}, account: null});
});

test ("a verify without the kept depot manifest needs Steam", async () =>
{
  const i = await at ("c1");
  const f = make_deps ({stable: ["c1"]});

  await rm (join (root, ".xi", "manifests"), {recursive: true, force: true});

  const v = checked (await make_verify (f.deps) (i, sig, () => {}));

  expect (typeof v === "object" && "kind" in v ? v.kind : "").toBe ("steam");
});

test ("a verify that can't record the missing game fails", async () =>
{
  const i = await at ("c1");
  const e = Object.assign (new Error ("x"), {code: "ENOSPC"});
  const f = make_deps ({stable: ["c1"]}, {kind: "failed", error: e});

  await rm (join (root, "game.bin"));

  expect (checked (await make_verify (f.deps) (i, sig, () => {}))).toEqual (
    {code: "XI-3000", class: "no_space"});
});

test ("a verify follows the channel when it moved", async () =>
{
  const i = await at ("c1");
  const f = make_deps ({stable: ["c1", "c2"]});
  const reports: download_progress[] = [];

  const v = checked (await make_verify (f.deps) (
    i, sig, (p) => {reports.push (p);}));

  expect (typeof v === "object" && "root" in v
    ? client_of (v.installed)
    : "").toBe ("c2");
  expect (f.commits.length).toBe (1);
  expect (reports.at (-1)).toEqual (
    {step: "finishing", phase: "update", total: 2});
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

  expect (checked (await make_verify (f.deps) (i, sig, () => {}))).toEqual (
    {code: "XI-3000", class: "no_space"});
  expect (await readFile (join (root, "client.bin"), "utf8")).toBe ("c2");
});

test ("an abort is a cancellation", async () =>
{
  const c = new AbortController ();
  c.abort ();

  const i = {...installed, root};

  expect (checked (await make_verify (make_deps ({stable: ["c1"]}).deps) (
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
    {version: 2, files: [], links: []});
});
