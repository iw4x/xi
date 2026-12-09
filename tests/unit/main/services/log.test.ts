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
  json_logger,
  open_log_file,
  serialize_error,
} from "../../../../xi/main/services/log";

import type {
  log_sink,
} from "../../../../xi/main/services/log";

const now = new Date ("2026-12-09T23:18:25.123Z");

// A logger at a fixed time, and the lines it wrote.
//
function
make_logger (): {readonly log: json_logger; readonly lines: string[]}
{
  const lines: string[] = [];
  const sink: log_sink  = {write: (line) => {lines.push (line);}};

  return {log: new json_logger ([sink], () => now), lines};
}

describe ("records", () =>
{
  test ("a record is one JSON line, its fields after the time", () =>
  {
    const {log, lines} = make_logger ();

    log.info ("download resumed", {depot: 10190, cached: true});

    expect (lines).toEqual ([
      '{"time":"2026-12-09T23:18:25.123Z","level":"info",' +
      '"what":"download resumed","depot":10190,"cached":true}\n',
    ]);
  });

  test ("a field can't replace the time, the level and what", () =>
  {
    const {log, lines} = make_logger ();

    log.warn ("x", {time: "then", level: "debug", what: "y", ok: 1});

    expect (JSON.parse (lines[0] ?? "")).toEqual (
      {time: now.toISOString (), level: "warn", what: "x", ok: 1});
  });

  test ("an error keeps only the properties it is allowed", () =>
  {
    const {log, lines} = make_logger ();
    const e = Object.assign (new Error ("no"), {
      code:     "EACCES",
      errno:    -13,
      password: "hunter2",
      config:   {token: "t"},
    });

    log.error ("unable to save", e);

    const r: unknown = JSON.parse (lines[0] ?? "");

    expect (r).toMatchObject ({
      level: "error",
      error: {name: "Error", message: "no", code: "EACCES", errno: -13},
    });
    expect (lines[0]).not.toContain ("hunter2");
    expect (lines[0]).not.toContain ("token");
  });

  test ("an allowed property with an object for its value is dropped", () =>
  {
    const e = Object.assign (new Error ("x"), {code: {token: "t"}});

    expect (serialize_error (e)).not.toHaveProperty ("code");
  });

  test.each ([
    [new Error ("x"), ["message", "name", "stack"]],
    ["a string",      ["type"]],
    [null,            ["type"]],
    [{message: "x"},  ["type"]],
  ]) ("%j is serialized as %j", (e, keys) =>
  {
    expect (Object.keys (serialize_error (e)).sort ()).toEqual (keys);
  });

  test ("every sink gets every line", () =>
  {
    const a: string[] = [];
    const b: string[] = [];
    const log = new json_logger ([{write: (l): void => {a.push (l);}},
                                  {write: (l): void => {b.push (l);}}],
                                 () => now);

    log.debug ("x");

    expect (a).toEqual (b);
    expect (a.length).toBe (1);
  });
});

describe ("the file", () =>
{
  let dir = "";

  beforeEach (async () =>
  {
    dir = await mkdtemp (join (tmpdir (), "xi-log-"));
  });

  afterEach (async () =>
  {
    await rm (dir, {recursive: true, force: true});
  });

  test ("lines are appended to xi.log", async () =>
  {
    await writeFile (join (dir, "xi.log"), "earlier\n");

    const f = await open_log_file (dir);
    f.write ("a\n");
    f.write ("b\n");
    await f.close ();

    expect (await readFile (join (dir, "xi.log"), "utf8")).toBe (
      "earlier\na\nb\n");
  });

  test ("a log in a missing directory creates it", async () =>
  {
    const d = join (dir, "logs");
    const f = await open_log_file (d);

    f.write ("a\n");
    await f.close ();

    expect (await readdir (d)).toEqual (["xi.log"]);
  });

  test ("a log above the limit is set aside for a new one", async () =>
  {
    const big = "x".repeat (1024 * 1024 + 1);

    await writeFile (join (dir, "xi.old.log"), "older");
    await writeFile (join (dir, "xi.log"), big);

    const f = await open_log_file (dir);
    f.write ("a\n");
    await f.close ();

    expect (await readFile (join (dir, "xi.log"), "utf8")).toBe ("a\n");
    expect (await readFile (join (dir, "xi.old.log"), "utf8")).toBe (big);
  });

  test ("a log at the limit is kept", async () =>
  {
    await writeFile (join (dir, "xi.log"), "x".repeat (1024 * 1024));

    const f = await open_log_file (dir);
    await f.close ();

    expect (await readdir (dir)).toEqual (["xi.log"]);
  });
});
