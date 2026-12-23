import {
  createHash,
} from "node:crypto";

import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  utimes,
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
  try_parse_component,
  try_parse_manifest,
} from "../../../../xi/shared/content";

import {
  converge,
  recover,
} from "../../../../xi/main/operations/converge";

import {
  file_tree,
} from "../../../../xi/main/services/tree";

import type {
  directory_path,
  file_path,
  link_target,
  manifest,
  sha256_digest,
} from "../../../../xi/shared/content";

import type {
  cdn,
  cdn_result,
  logger,
  tree_result,
} from "../../../../xi/main/core/contract";

import type {
  converge_progress,
  converge_result,
} from "../../../../xi/main/operations/converge";

let base = "";
let root = "";

beforeEach (async () =>
{
  base = await mkdtemp (join (tmpdir (), "xi-converge-"));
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

interface fake_cdn
{
  readonly cdn:   cdn;
  readonly asked: string[];
  gate:           Promise<undefined> | null;
  failing:        string | null;
  requested:      (n: number) => Promise<undefined>;
}

function
make_cdn (contents: readonly string[],
          fail: cdn_result<null> | null = null): fake_cdn
{
  const asked: string[] = [];
  const by    = new Map (contents.map ((c) => [sha (c), c]));
  const waiters: {readonly n: number; readonly d: () => void}[] = [];

  const f: fake_cdn = {
    asked,
    gate:      null,
    failing:   null,
    requested: (n) =>
    {
      const d = Promise.withResolvers<undefined> ();

      if (asked.length >= n)
        d.resolve (undefined);
      else
        waiters.push ({n, d: () => {d.resolve (undefined);}});

      return d.promise;
    },
    cdn: {
      index:    () => Promise.reject (new Error ("no index")),
      history:  () => Promise.reject (new Error ("no history")),
      manifest: () => Promise.reject (new Error ("no manifest")),
      object:   async (d, size, path, _sig, report)
      : Promise<cdn_result<null>> =>
      {
        asked.push (d);

        for (const w of waiters.filter ((x) => asked.length >= x.n))
          w.d ();

        if (fail !== null)
          return fail;

        const c = by.get (d) ?? "";

        if (c === f.failing)
          return {kind: "failed", error: {kind: "status", status: 404}};

        await f.gate;

        await writeFile (path, c);
        report (size);
        return {kind: "done", value: null};
      },
    },
  };

  return f;
}

const quiet: logger = {
  debug: () => {},
  info:  () => {},
  warn:  () => {},
  error: () => {},
};

function
make_manifest (files: Readonly<Record<string, string>>,
               moves: readonly (readonly [string, string])[] = [],
               removes: readonly string[] = [],
               executables: readonly string[] = [],
               links: readonly (readonly [string, string])[] = []): manifest
{
  const c = try_parse_component ("client");

  if (c === null)
    throw new Error ("invalid component");

  const m = try_parse_manifest ({
    format:    links.length === 0 ? 1 : 2,
    component: "client",
    version:   "r1",
    created:   "2026-12-01T00:00:00.000Z",
    files:     Object.entries (files).map (([path, text]) => ({
      path, size: Buffer.byteLength (text), sha256: sha (text),
      ...(executables.includes (path) ? {executable: true} : {}),
    })),
    moves:     moves.map (([from, to]) => ({from, to})),
    removes,
    ...(links.length === 0
      ? {}
      : {links: links.map (([path, target]) => ({path, target}))}),
  }, c);

  if (m === null)
    throw new Error ("invalid manifest");

  return m;
}

const linux = process.platform === "linux";

function
make_tree (): file_tree
{
  return new file_tree (root, join (base, "home"));
}

async function
run (f: fake_cdn,
     ms: readonly manifest[],
     sig = new AbortController ().signal,
     reports: converge_progress[] = []): Promise<converge_result>
{
  return converge ({cdn: f.cdn, log: quiet}, make_tree (), ms, sig,
                   (p) => {reports.push (p);});
}

describe ("converge", () =>
{
  test ("a fresh installation gets every file, and its record", async () =>
  {
    const f = make_cdn (["one", "two"]);
    const reports: converge_progress[] = [];

    expect (await run (f, [make_manifest ({"a": "one", "d/b": "two",
                                           "d/c": "two"})],
                       undefined, reports)).toEqual ({kind: "done"});

    expect (await readFile (join (root, "d/c"), "utf8")).toBe ("two");
    expect (f.asked.length).toBe (2);
    expect (reports.slice (-2)).toEqual ([
      {step: "fetching", done: 6, total: 6},
      {step: "finishing", total: 6},
    ]);
    expect ((await readdir (join (root, ".xi"))).sort ()).toEqual (
      ["content.json"]);
  });

  test ("objects are staged 64 at a time", {timeout: 30_000}, async () =>
  {
    const cs = Array.from ({length: 200}, (_, i) => "x".repeat (i + 1));
    const f  = make_cdn (cs);
    const g  = Promise.withResolvers<undefined> ();

    f.gate = g.promise;

    const m = make_manifest (Object.fromEntries (cs.map ((c) =>
      [String (c.length), c])));
    const r = run (f, [m]);

    await f.requested (64);

    expect (f.asked.length).toBe (64);

    g.resolve (undefined);

    expect (await r).toEqual ({kind: "done"});
    expect (f.asked.length).toBe (200);
  });

  test ("a failure starts no other object", {timeout: 30_000}, async () =>
  {
    const cs = Array.from ({length: 100}, (_, i) => "y".repeat (i + 1));
    const f  = make_cdn (cs);
    const g  = Promise.withResolvers<undefined> ();

    f.gate    = g.promise;
    f.failing = "y";

    const m = make_manifest (Object.fromEntries (cs.map ((c) =>
      [String (c.length), c])));
    const r = run (f, [m]);

    await f.requested (64);
    g.resolve (undefined);

    expect ((await r).kind).toBe ("failed");
    expect (f.asked.length).toBe (64);
  });

  test ("finishing comes once, and only with a commit to do", async () =>
  {
    const m = make_manifest ({"a": "one"});
    const first: converge_progress[] = [];
    const again: converge_progress[] = [];

    await run (make_cdn (["one"]), [m], undefined, first);
    await run (make_cdn (["one"]), [m], undefined, again);

    expect (first.filter ((p) => p.step === "finishing")).toHaveLength (1);
    expect (again).toEqual ([{step: "fetching", done: 0, total: 0}]);
  });

  test ("a failure waits for the other objects, keeping them", async () =>
  {
    const cs = ["1", "22", "333", "4444"];
    const f  = make_cdn (cs);
    const g  = Promise.withResolvers<undefined> ();

    f.gate    = g.promise;
    f.failing = "4444";

    const m = make_manifest (Object.fromEntries (cs.map ((c) => [c, c])));
    const r = run (f, [m]);

    await f.requested (4);
    g.resolve (undefined);

    expect ((await r).kind).toBe ("failed");
    expect ((await readdir (join (root, ".xi/staging"))).length).toBe (3);
  });

  test ("a second run fetches nothing, trusting the record", async () =>
  {
    const m = make_manifest ({"a": "one"});

    await run (make_cdn (["one"]), [m]);

    const f = make_cdn (["one"]);

    expect (await run (f, [m])).toEqual ({kind: "done"});
    expect (f.asked).toEqual ([]);
  });

  test ("a file of the recorded size and time is trusted", async () =>
  {
    const m = make_manifest ({"a": "one"});

    await run (make_cdn (["one"]), [m]);

    const t = 1_700_000_000;
    await utimes (join (root, "a"), t, t);
    await run (make_cdn (["one"]), [m]);

    await writeFile (join (root, "a"), "ONE");
    await utimes (join (root, "a"), t, t);

    const f = make_cdn (["one"]);
    await run (f, [m]);

    expect (f.asked).toEqual ([]);
  });

  test ("a file of the recorded size at another time is hashed", async () =>
  {
    const m = make_manifest ({"a": "one"});

    await run (make_cdn (["one"]), [m]);

    const t = new Date ((await stat (join (root, "a"))).mtimeMs + 5000);
    await writeFile (join (root, "a"), "ONE");
    await utimes (join (root, "a"), t, t);

    const f = make_cdn (["one"]);
    await run (f, [m]);

    expect (f.asked).toEqual ([sha ("one")]);
  });

  test ("an owned file the user removed leaves the record", async () =>
  {
    await run (make_cdn (["one"]), [make_manifest ({"a": "one"})]);
    await rm (join (root, "a"));
    await run (make_cdn ([]), [make_manifest ({})]);

    const c: unknown = JSON.parse (
      await readFile (join (root, ".xi/content.json"), "utf8"));

    expect (c).toEqual ({version: 2, files: [], links: []});
  });

  test ("a right file that lost its executable bit gets it back", async () =>
  {
    const m = make_manifest ({"linux/companion": "one"}, [], [],
                             ["linux/companion"]);

    await run (make_cdn (["one"]), [m]);
    await chmod (join (root, "linux/companion"), 0o644);

    const f = make_cdn (["one"]);

    expect (await run (f, [m])).toEqual ({kind: "done"});
    expect (f.asked).toEqual ([]);
    expect ((await stat (join (root, "linux/companion"))).mode & 0o777)
      .toBe (process.platform === "win32" ? 0o666 : 0o755);
  });

  test ("a file that changed is fetched again", async () =>
  {
    const m = make_manifest ({"a": "one"});

    await run (make_cdn (["one"]), [m]);
    await writeFile (join (root, "a"), "ONE!");

    const f = make_cdn (["one"]);

    await run (f, [m]);

    expect (f.asked).toEqual ([sha ("one")]);
    expect (await readFile (join (root, "a"), "utf8")).toBe ("one");
  });

  test ("an owned file moves and the launcher's doesn't", async () =>
  {
    await run (make_cdn (["exe"]), [make_manifest ({"old.exe": "exe"})]);
    await writeFile (join (root, "theirs.exe"), "exe");

    const f = make_cdn (["exe"]);

    await run (f, [make_manifest ({"new.exe": "exe"},
                                  [["old.exe", "new.exe"],
                                   ["theirs.exe", "x.exe"]])]);

    expect (f.asked).toEqual ([]);
    expect ((await readdir (root)).sort ()).toEqual (
      [".xi", "new.exe", "theirs.exe"]);
  });

  test ("only owned files are removed", async () =>
  {
    await run (make_cdn (["one"]), [make_manifest ({"main/a": "one"})]);
    await writeFile (join (root, "main/mine"), "user's");

    await run (make_cdn ([]), [make_manifest ({}, [], ["main/"])]);

    expect (await readdir (join (root, "main"))).toEqual (["mine"]);
  });

  test ("an abort while staging cancels, uncommitted", async () =>
  {
    const f = make_cdn (["one"], {kind: "failed", error: {kind: "aborted"}});

    expect (await run (f, [make_manifest ({"a": "one"})])).toEqual (
      {kind: "cancelled"});
    expect (await readdir (join (root, ".xi"))).toEqual (["staging"]);
  });

  test ("a CDN failure is classified", async () =>
  {
    const f = make_cdn (["one"], {kind: "failed", error: {kind: "corrupt"}});

    expect (await run (f, [make_manifest ({"a": "one"})])).toEqual (
      {kind: "failed", failure: {code: "XI-4002", class: "other"}});
  });
});

describe.runIf (linux) ("links", () =>
{
  test ("links are made and recorded, and stay on a second run", async () =>
  {
    const m = make_manifest ({"lib/a.so.1": "one"}, [], [], [],
                             [["lib/a.so", "a.so.1"], ["b", "lib"]]);

    expect (await run (make_cdn (["one"]), [m])).toEqual ({kind: "done"});
    expect (await readlink (join (root, "lib/a.so"))).toBe ("a.so.1");
    expect (await readlink (join (root, "b"))).toBe ("lib");
    expect (await readFile (join (root, "b/a.so"), "utf8")).toBe ("one");

    const c: unknown = JSON.parse (
      await readFile (join (root, ".xi/content.json"), "utf8"));

    expect (c).toMatchObject ({version: 2,
                               links:   [{path: "lib/a.so", target: "a.so.1"},
                                         {path: "b", target: "lib"}]});

    const f = make_cdn (["one"]);

    expect (await run (f, [m])).toEqual ({kind: "done"});
    expect (f.asked).toEqual ([]);
    expect (await readlink (join (root, "lib/a.so"))).toBe ("a.so.1");
  });

  test ("an owned link goes with a removal", async () =>
  {
    await run (make_cdn (["one"]), [make_manifest (
      {"lib/a.so.1": "one"}, [], [], [], [["lib/a.so", "a.so.1"]])]);

    expect (await run (make_cdn (["one"]), [make_manifest (
      {"lib/a.so.1": "one"}, [], ["lib/a.so"])])).toEqual ({kind: "done"});
    expect (await readdir (join (root, "lib"))).toEqual (["a.so.1"]);
  });
});

describe ("recover", () =>
{
  const journal = (done: number): string => JSON.stringify ({
    version: 1,
    done,
    steps:   [
      {kind: "move", from: "a", to: "b"},
      {kind: "place", sha256: sha ("two"), to: "c", executable: false},
    ],
    content: [{path: "b", size: 3, sha256: sha ("one")},
              {path: "c", size: 3, sha256: sha ("two")}],
  });

  test ("nothing to recover is done", async () =>
  {
    expect (await recover (make_tree ())).toEqual ({kind: "done"});
  });

  test ("carries on from the last step done", async () =>
  {
    await mkdir (join (root, ".xi/staging"), {recursive: true});
    await writeFile (join (root, "b"), "one");
    await writeFile (join (root, ".xi/staging", sha ("two")), "two");
    await writeFile (join (root, ".xi/commit.json"), journal (1));

    expect (await recover (make_tree ())).toEqual ({kind: "done"});
    expect (await readFile (join (root, "c"), "utf8")).toBe ("two");
    expect (await readdir (join (root, ".xi"))).toEqual (["content.json"]);
  });

  test ("steps done without their mark are found done", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, "b"), "one");
    await writeFile (join (root, "c"), "two");
    await writeFile (join (root, ".xi/commit.json"), journal (0));

    expect (await recover (make_tree ())).toEqual ({kind: "done"});

    const c: unknown = JSON.parse (
      await readFile (join (root, ".xi/content.json"), "utf8"));

    expect (c).toMatchObject ({files: [{path: "b"}, {path: "c"}]});
  });

  test ("a step done before its mark isn't done twice", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, "b"), "one");
    await writeFile (join (root, "c"), "two");
    await writeFile (join (root, ".xi/commit.json"), JSON.stringify ({
      version: 1,
      done:    1,
      steps:   [
        {kind: "move", from: "c", to: "b"},
        {kind: "place", sha256: sha ("two"), to: "c", executable: false},
      ],
      content: [],
    }));

    expect (await recover (make_tree ())).toEqual ({kind: "done"});
    expect (await readFile (join (root, "b"), "utf8")).toBe ("one");
    expect (await readFile (join (root, "c"), "utf8")).toBe ("two");
  });

  test ("each batch done is marked", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, "c"), "x");
    await writeFile (join (root, ".xi/commit.json"), journal (0).replace (
      '{"kind":"move","from":"a","to":"b"}',
      '{"kind":"remove_file","path":"c"}'));

    const r = await recover (make_tree ());

    expect (r.kind).toBe ("failed");
    expect (JSON.parse (await readFile (join (root, ".xi/commit.json"),
                                        "utf8"))).toMatchObject ({done: 1});
  });

  test ("a batch cut short is left unmarked, to be done again", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, "x"), "x");
    await writeFile (join (root, ".xi/commit.json"), journal (0).replace (
      '{"kind":"move","from":"a","to":"b"}',
      '{"kind":"remove_file","path":"x"}'));

    const r = await recover (make_tree ());

    expect (r.kind).toBe ("failed");
    expect (await readdir (root)).toEqual ([".xi"]);
    expect (JSON.parse (await readFile (join (root, ".xi/commit.json"),
                                        "utf8"))).toMatchObject ({done: 0});
  });

  test ("a journal that doesn't decode is XI-3002", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, ".xi/commit.json"), "{");

    expect (await recover (make_tree ())).toEqual (
      {kind: "failed", failure: {code: "XI-3002", class: "other"}});
  });
});

test.runIf (linux) ("recovery makes a journal's link", async () =>
{
  await mkdir (join (root, ".xi"), {recursive: true});
  await writeFile (join (root, "a"), "one");
  await writeFile (join (root, ".xi/commit.json"), JSON.stringify ({
    version: 2,
    done:    0,
    steps:   [{kind: "link", to: "b", target: "a"}],
    content: [{path: "a", size: 3, sha256: sha ("one")}],
    links:   [{path: "b", target: "a"}],
  }));

  expect (await recover (make_tree ())).toEqual ({kind: "done"});
  expect (await readlink (join (root, "b"))).toBe ("a");
  expect (JSON.parse (await readFile (join (root, ".xi/content.json"),
                                      "utf8"))).toMatchObject (
    {links: [{path: "b", target: "a"}]});
});

class faulty_tree extends file_tree
{
  #left: number;

  constructor (left: number)
  {
    super (root, join (base, "home"), "linux");
    this.#left = left;
  }

  #fail<value> (): tree_result<value> | null
  {
    if (this.#left-- > 0)
      return null;

    return {kind: "failed", error: {kind: "io", code: "EIO", cause: null}};
  }

  override async move (from: file_path,
                       to: file_path): Promise<tree_result<null>>
  {
    return this.#fail<null> () ?? await super.move (from, to);
  }

  override async place (d: sha256_digest,
                        to: file_path,
                        x: boolean): Promise<tree_result<null>>
  {
    return this.#fail<null> () ?? await super.place (d, to, x);
  }

  override async copy (from: file_path,
                       to: file_path,
                       x: boolean): Promise<tree_result<null>>
  {
    return this.#fail<null> () ?? await super.copy (from, to, x);
  }

  override async set_mode (p: file_path,
                           x: boolean): Promise<tree_result<null>>
  {
    return this.#fail<null> () ?? await super.set_mode (p, x);
  }

  override async link (p: file_path,
                       l: link_target): Promise<tree_result<null>>
  {
    return this.#fail<null> () ?? await super.link (p, l);
  }

  override async remove_file (p: file_path): Promise<tree_result<boolean>>
  {
    return this.#fail<boolean> () ?? await super.remove_file (p);
  }

  override async remove_link (p: file_path): Promise<tree_result<boolean>>
  {
    return this.#fail<boolean> () ?? await super.remove_link (p);
  }

  override async remove_directory (p: directory_path)
    : Promise<tree_result<boolean>>
  {
    return this.#fail<boolean> () ?? await super.remove_directory (p);
  }
}

test.runIf (linux) ("a commit cut short anywhere recovers", async () =>
{
  const contents = ["one", "two", "three", "four", "six"];
  const before   = make_manifest ({"a": "one", "b": "two", "d/x": "three"});
  const after    = make_manifest ({"e": "one", "b": "four", "c": "four",
                                   "g": "one", "a": "six"},
                                  [["a", "e"]], ["d/"], [], [["l", "b"]]);

  for (let k = 0; k < 12; k++)
  {
    await rm (root, {recursive: true, force: true});
    await mkdir (root);

    expect (await run (make_cdn (contents), [before])).toEqual (
      {kind: "done"});

    await converge ({cdn: make_cdn (contents).cdn, log: quiet},
                    new faulty_tree (k), [after],
                    new AbortController ().signal, () => {});

    expect (await recover (make_tree ())).toEqual ({kind: "done"});
    expect (await run (make_cdn (contents), [after])).toEqual (
      {kind: "done"});

    const files = Object.fromEntries (await Promise.all (
      ["a", "b", "c", "e", "g"].map (async (f): Promise<[string, string]> =>
        [f, await readFile (join (root, f), "utf8")])));

    expect (files).toEqual ({a: "six", b: "four", c: "four", e: "one",
                             g: "one"});
    expect (await readlink (join (root, "l"))).toBe ("b");
    expect ((await readdir (root)).sort ()).toEqual (
      [".xi", "a", "b", "c", "e", "g", "l"]);
  }
}, 30_000);
