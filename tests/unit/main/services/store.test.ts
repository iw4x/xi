import {
  mkdir,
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
  node_atomic_ops,
} from "../../../../xi/main/platform/atomic-file";

import {
  file_store,
} from "../../../../xi/main/services/store";

import {
  installation,
  installed,
} from "../core/fixtures";

import type {
  atomic_ops,
} from "../../../../xi/main/platform/atomic-file";

import type {
  record,
} from "../../../../xi/main/core/contract";

let dir  = "";
let path = "";

beforeEach (async () =>
{
  dir  = await mkdtemp (join (tmpdir (), "xi-store-"));
  path = join (dir, "state.json");
});

afterEach (async () =>
{
  await rm (dir, {recursive: true, force: true});
});

const first: record  = {version: 2, installation};
const second: record = {version: 2, installation: installed};

describe ("load", () =>
{
  test ("a missing file is a first run", async () =>
  {
    expect (await new file_store (path).load ()).toEqual ({kind: "missing"});
  });

  test ("a committed record loads", async () =>
  {
    expect (await new file_store (path).commit (first)).toEqual (
      {kind: "done"});
    expect (await new file_store (path).load ()).toEqual (
      {kind: "loaded", record: first});
  });

  test ("a newer schema is refused, and the file left alone", async () =>
  {
    await writeFile (path, '{"version": 3, "future": true}');

    expect (await new file_store (path).load ()).toEqual ({kind: "newer"});
    expect (await readFile (path, "utf8")).toBe (
      '{"version": 3, "future": true}');
  });

  test.each ([
    {what: "not JSON",          text: "{nope"},
    {what: "the draft's file",  text: '{"version": 1, "root": "/games"}'},
    {what: "an unknown field",  text: '{"version": 2, "installation": null, ' +
                                      '"x": 1}'},
  ]) ("$what is damaged, and kept aside", async ({text}) =>
  {
    await writeFile (path, text);

    const kept = `${path}.damaged`;

    expect (await new file_store (path).load ()).toEqual (
      {kind: "damaged", kept});
    expect (await readFile (kept, "utf8")).toBe (text);
    expect (await readdir (dir)).toEqual (["state.json.damaged"]);
  });

  test ("a damaged file replaces one kept before", async () =>
  {
    await writeFile (`${path}.damaged`, "old");
    await writeFile (path, "new");

    await new file_store (path).load ();

    expect (await readFile (`${path}.damaged`, "utf8")).toBe ("new");
  });

  test ("a file that can't be read is a failure", async () =>
  {
    await mkdir (path);

    expect ((await new file_store (path).load ()).kind).toBe ("failed");
  });

  test ("a leftover temporary file is never read", async () =>
  {
    await new file_store (path).commit (first);
    await writeFile (`${path}.tmp`, "{half");

    expect (await new file_store (path).load ()).toEqual (
      {kind: "loaded", record: first});
  });
});

describe ("commit", () =>
{
  test ("commits apply in call order, one at a time", async () =>
  {
    // Hold the first write until the second commit has been asked for.
    //
    const gate   = Promise.withResolvers<undefined> ();
    const writes: string[] = [];

    const ops: atomic_ops = {
      ...node_atomic_ops,
      write_synced: async (p, data, mode) =>
      {
        writes.push (typeof data === "string" ? data : "");

        if (writes.length === 1)
          await gate.promise;

        await node_atomic_ops.write_synced (p, data, mode);
      },
    };

    const s = new file_store (path, ops);
    const a = s.commit (first);
    const b = s.commit (second);

    await Promise.resolve ();
    expect (writes.length).toBe (1);

    gate.resolve (undefined);
    expect (await a).toEqual ({kind: "done"});
    expect (await b).toEqual ({kind: "done"});

    expect (await new file_store (path).load ()).toEqual (
      {kind: "loaded", record: second});
  });

  test ("a failed commit doesn't hold the next one back", async () =>
  {
    let n = 0;

    const ops: atomic_ops = {
      ...node_atomic_ops,
      rename: async (from, to) =>
      {
        if (++n === 1)
          throw new Error ("disk full");

        await node_atomic_ops.rename (from, to);
      },
    };

    const s = new file_store (path, ops);
    const a = await s.commit (first);

    expect (a.kind).toBe ("failed");
    expect (await s.commit (second)).toEqual ({kind: "done"});
  });

  // Stop the commit at each of its steps, as a crash would, and check that
  // the next run finds a whole record: the old one, the new one at the
  // last step.
  //
  test.each ([
    {step: "a partial write", ops: (): atomic_ops => ({
      ...node_atomic_ops,
      write_synced: async (p, data): Promise<void> =>
      {
        await writeFile (p, data.slice (0, data.length / 2));
        throw new Error ("crash");
      },
    }), expect: first},
    {step: "the rename", ops: (): atomic_ops => ({
      ...node_atomic_ops,
      rename: () => Promise.reject (new Error ("crash")),
    }), expect: first},
    {step: "the directory's flush", ops: (): atomic_ops => ({
      ...node_atomic_ops,
      sync_directory: () => Promise.reject (new Error ("crash")),
    }), expect: second},
  ]) ("a crash at $step leaves a whole record", async (c) =>
  {
    await new file_store (path).commit (first);

    expect ((await new file_store (path, c.ops ()).commit (second)).kind)
      .toBe ("failed");
    expect (await new file_store (path).load ()).toEqual (
      {kind: "loaded", record: c.expect});
  });
});
