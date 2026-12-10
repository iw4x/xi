import {
  createHash,
} from "node:crypto";

import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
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
  manifest,
} from "../../../../xi/shared/content";

import type {
  cdn,
  cdn_result,
  logger,
} from "../../../../xi/main/core/contract";

import type {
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

// A CDN that serves the objects of the contents given, by digest, and
// records the digests asked for. An object can be made to fail.
//
interface fake_cdn
{
  readonly cdn:   cdn;
  readonly asked: string[];
}

function
make_cdn (contents: readonly string[],
          fail: cdn_result<null> | null = null): fake_cdn
{
  const asked: string[] = [];
  const by    = new Map (contents.map ((c) => [sha (c), c]));

  return {
    asked,
    cdn: {
      index:    () => Promise.reject (new Error ("no index")),
      history:  () => Promise.reject (new Error ("no history")),
      manifest: () => Promise.reject (new Error ("no manifest")),
      object:   async (d, size, path, _sig, report)
      : Promise<cdn_result<null>> =>
      {
        asked.push (d);

        if (fail !== null)
          return fail;

        const c = by.get (d) ?? "";

        await writeFile (path, c);
        report (size);
        return {kind: "done", value: null};
      },
    },
  };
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
               removes: readonly string[] = []): manifest
{
  const c = try_parse_component ("client");

  if (c === null)
    throw new Error ("invalid component");

  const m = try_parse_manifest ({
    format:    1,
    component: "client",
    version:   "r1",
    created:   "2026-12-01T00:00:00.000Z",
    files:     Object.entries (files).map (([path, text]) => ({
      path, size: Buffer.byteLength (text), sha256: sha (text),
    })),
    moves:     moves.map (([from, to]) => ({from, to})),
    removes,
  }, c);

  if (m === null)
    throw new Error ("invalid manifest");

  return m;
}

function
make_tree (): file_tree
{
  return new file_tree (root, join (base, "home"));
}

async function
run (f: fake_cdn,
     ms: readonly manifest[],
     sig = new AbortController ().signal,
     reports: [number, number][] = []): Promise<converge_result>
{
  return converge ({cdn: f.cdn, log: quiet}, make_tree (), ms, sig,
                   (d, t) => {reports.push ([d, t]);});
}

describe ("converge", () =>
{
  test ("a fresh installation gets every file, and its record", async () =>
  {
    const f = make_cdn (["one", "two"]);
    const reports: [number, number][] = [];

    expect (await run (f, [make_manifest ({"a": "one", "d/b": "two",
                                           "d/c": "two"})],
                       undefined, reports)).toEqual ({kind: "done"});

    expect (await readFile (join (root, "d/c"), "utf8")).toBe ("two");
    expect (f.asked.length).toBe (2);
    expect (reports.at (-1)).toEqual ([6, 6]);
    expect ((await readdir (join (root, ".xi"))).sort ()).toEqual (
      ["content.json"]);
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

    // Give the file a time of whole seconds, which survives being set
    // again, and let a run record it.
    //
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

    expect (c).toEqual ({version: 1, files: []});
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
    // The place was done, its mark not written: moving a again would take
    // the new a to b.
    //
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

  test ("each step done is marked", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, "x"), "x");
    await writeFile (join (root, ".xi/commit.json"), journal (0).replace (
      '{"kind":"move","from":"a","to":"b"}',
      '{"kind":"remove_file","path":"x"}'));

    const r = await recover (make_tree ());

    expect (r.kind).toBe ("failed");
    expect (JSON.parse (await readFile (join (root, ".xi/commit.json"),
                                        "utf8"))).toMatchObject ({done: 1});
  });

  test ("a journal that doesn't decode is XI-3002", async () =>
  {
    await mkdir (join (root, ".xi"), {recursive: true});
    await writeFile (join (root, ".xi/commit.json"), "{");

    expect (await recover (make_tree ())).toEqual (
      {kind: "failed", failure: {code: "XI-3002", class: "other"}});
  });
});
