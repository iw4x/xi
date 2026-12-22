import {
  expect,
  test,
} from "vitest";

import {
  is_directory_path,
  spells_alike,
  try_parse_component,
  try_parse_history,
  try_parse_index,
  try_parse_manifest,
  try_parse_removal,
} from "../../../xi/shared/content";

import type {
  component_name,
  removal_path,
} from "../../../xi/shared/content";

type record = Record<string, unknown>;

function
make_component (s: string): component_name
{
  const c = try_parse_component (s);

  if (c === null)
    throw new Error (`invalid component name '${s}'`);

  return c;
}

const client = make_component ("client");

const digest =
  "16d3252d9f974fd4a997d3921554d8a26b20bb1d266c6f1aed706dba4c4f611b";

const time = "2026-12-08T16:20:37.613Z";
const ms   = Date.UTC (2026, 11, 8, 16, 20, 37, 613);

function
make_manifest (fields: Readonly<record> = {}): record
{
  return {
    format:    1,
    component: "client",
    version:   "r5510",
    created:   time,
    files:     [{path: "iw4x.dll", size: 5826560, sha256: digest}],
    moves:     [],
    removes:   [],
    ...fields,
  };
}

function
make_files_manifest (paths: readonly unknown[]): record
{
  return make_manifest ({
    files: paths.map ((path) => ({path, size: 1, sha256: digest})),
  });
}

function
make_file_manifest (file: Readonly<record>): record
{
  return make_manifest ({files: [{path: "a", size: 1, sha256: digest,
                                  ...file}]});
}

function
make_history (fields: Readonly<record> = {}): record
{
  return {
    format:    1,
    component: "client",
    channel:   "stable",
    releases:  [{build: "a07fa25695ee", version: "r5509", date: time},
                {build:   "16d3252d9f97",
                 version: "r5510",
                 date:    time,
                 commit:  "16d3252d9f97"}],
    ...fields,
  };
}

function
make_entry_history (entry: Readonly<record>): record
{
  return make_history ({releases: [{build: "b", version: "r1", date: time,
                                    ...entry}]});
}

interface entry
{
  readonly name:  string;
  readonly value: unknown;
}

test ("an index decodes", () =>
{
  expect (try_parse_index ({format: 1, components: ["client", "client-x64"]}))
    .toEqual ({components: ["client", "client-x64"]});
});

test ("an empty index decodes", () =>
{
  expect (try_parse_index ({format: 1, components: []}))
    .toEqual ({components: []});
});

const bad_indexes: readonly entry[] = [
  {name: "a long name",
   value: {format: 1, components: ["c".repeat (129)]}},
  {name: "another format",  value: {format: 2, components: []}},
  {name: "no format",       value: {components: []}},
  {name: "an extra field",  value: {format: 1, components: [], x: 1}},
  {name: "a duplicate",     value: {format: 1, components: ["dlc", "dlc"]}},
  {name: "an upper case",   value: {format: 1, components: ["Client"]}},
  {name: "a double hyphen", value: {format: 1, components: ["a--b"]}},
  {name: "a slash",         value: {format: 1, components: ["a/b"]}},
  {name: "an empty name",   value: {format: 1, components: [""]}},
  {name: "not an array",    value: {format: 1, components: "client"}},
];

test.each (bad_indexes) ("an index with $name is refused", (e) =>
{
  expect (try_parse_index (e.value)).toBeNull ();
});

test ("a manifest decodes", () =>
{
  expect (try_parse_manifest (make_manifest (), client)).toEqual ({
    component:  "client",
    version:    "r5510",
    created_ms: ms,
    commit:     null,
    files:      [{path:       "iw4x.dll",
                  size:       5826560,
                  sha256:     digest,
                  executable: false}],
    links:      [],
    moves:      [],
    removes:    [],
  });
});

test ("a manifest keeps its optional fields, moves and removes", () =>
{
  const m = try_parse_manifest (make_manifest ({
    commit:  "abc",
    files:   [{path: "iw4x", size: 0, sha256: digest, executable: true}],
    moves:   [{from: "iw4x (x86).exe", to: "iw4x.exe"},
              {from: "IW4x.dll",       to: "iw4x.dll"}],
    removes: ["iw4x-launcher.exe", "cache/", "cache/a"],
  }), client);

  expect (m?.commit).toBe ("abc");
  expect (m?.files[0]?.executable).toBe (true);
  expect (m?.files[0]?.size).toBe (0);
  expect (m?.moves).toEqual ([{from: "iw4x (x86).exe", to: "iw4x.exe"},
                              {from: "IW4x.dll",       to: "iw4x.dll"}]);
  expect (m?.removes).toEqual (["iw4x-launcher.exe", "cache/", "cache/a"]);
});

test ("a manifest without files decodes", () =>
{
  expect (try_parse_manifest (make_manifest ({files: []}), client)?.files)
    .toEqual ([]);
});

test ("a version of 256 characters is valid", () =>
{
  const v = "v".repeat (256);
  expect (try_parse_manifest (make_manifest ({version: v}), client)?.version)
    .toBe (v);
});

test ("deep paths decode", () =>
{
  const ps = Array.from ({length: 100},
                         (_, i) => "d" + String (i) + "/" +
                                   "a/".repeat (2040) + "b");

  expect (try_parse_manifest (make_files_manifest (ps), client)?.files.length)
    .toBe (100);
});

test ("a component name of 128 characters is valid", () =>
{
  expect (try_parse_component ("c".repeat (128))).toBe ("c".repeat (128));
});

test ("files sharing an object decode", () =>
{
  const m = try_parse_manifest (make_manifest ({files: [
    {path: "a.iwd", size: 100, sha256: digest},
    {path: "b.iwd", size: 100, sha256: digest, executable: true},
  ]}), client);

  expect (m?.files.length).toBe (2);
});

const bad_manifests: readonly entry[] = [
  {name: "a long version",
   value: make_manifest ({version: "v".repeat (257)})},
  {name: "a long commit",
   value: make_manifest ({commit: "c".repeat (257)})},
  {name: "one object of two sizes",
   value: make_manifest ({files: [
     {path: "a.iwd", size: 100, sha256: digest},
     {path: "b.iwd", size: 200, sha256: digest}]})},
  {name: "another format",     value: make_manifest ({format: 3})},
  {name: "format 2 without links", value: make_manifest ({format: 2})},
  {name: "links in format 1",
   value: make_manifest ({links: [{path: "a", target: "iw4x.dll"}]})},
  {name: "another component",  value: make_manifest ({component: "dlc"})},
  {name: "an extra field",     value: make_manifest ({extra: 1})},
  {name: "an empty version",   value: make_manifest ({version: ""})},
  {name: "an empty commit",    value: make_manifest ({commit: ""})},
  {name: "a null commit",      value: make_manifest ({commit: null})},
  {name: "a time without ms",
   value: make_manifest ({created: "2026-12-08T16:20:37Z"})},
  {name: "a time with an offset",
   value: make_manifest ({created: "2026-12-08T16:20:37.613+00:00"})},
  {name: "a date that doesn't exist",
   value: make_manifest ({created: "2026-02-30T00:00:00.000Z"})},
  {name: "no removes",
   value: {format:    1,
           component: "client",
           version:   "r5510",
           created:   time,
           files:     [],
           moves:     []}},
];

test.each (bad_manifests) ("a manifest with $name is refused", (e) =>
{
  expect (try_parse_manifest (e.value, client)).toBeNull ();
});

const bad_files: readonly entry[] = [
  {name: "a negative size",       value: {size: -1}},
  {name: "a fractional size",     value: {size: 1.5}},
  {name: "an unsafe size",        value: {size: 2 ** 53}},
  {name: "a size as a string",    value: {size: "1"}},
  {name: "an upper case digest",  value: {sha256: digest.toUpperCase ()}},
  {name: "a short digest",        value: {sha256: "16d3"}},
  {name: "a false executable",    value: {executable: false}},
  {name: "a string executable",   value: {executable: "true"}},
  {name: "an extra field",        value: {mode: 0o755}},
];

test.each (bad_files) ("a file with $name is refused", (e) =>
{
  if (typeof e.value !== "object" || e.value === null)
    throw new Error ("invalid test entry");

  expect (try_parse_manifest (make_file_manifest ({...e.value}), client))
    .toBeNull ();
});

const good_paths: readonly string[] = [
  "iw4x (mm).exe",
  "main/iw4x/x86/iw_dlc3_00.iwd",
  "crash-reporter/Sentry.CrashReporter",
  "COM10",
  "console.log",
  "nullable",
  ".xi2/a",
  "a/players",
  "a/.xi",
  "a".repeat (255),
  ("abcdefgh/".repeat (455) + "abcdefg").slice (0, 4096),
];

test.each (good_paths) ("the path %j is valid", (p) =>
{
  const m = try_parse_manifest (make_files_manifest ([p]), client);
  expect (m?.files[0]?.path).toBe (p);
});

const bad_paths: readonly unknown[] = [
  1,
  "",
  "/a",
  "../a",
  "a//b",
  "./a",
  "a/./b",
  "a/../b",
  "a/",
  "a\\b",
  "C:/a",
  "a:stream",
  "a*b",
  "a?b",
  "a\"b",
  "a<b",
  "a>b",
  "a|b",
  "a/\u0000b",
  "a\u0001b",
  "a\u007fb",
  "a\u00e9",
  "a/\ud800",
  "COM\u00b9.txt",
  "a ",
  " a",
  "a.",
  "a /b",
  "a".repeat (256),
  "CON",
  "con.txt",
  "NUL .txt",
  "aux  .bin",
  "dir/NUL",
  "lpt9.log",
  "Com1",
  "CONIN$",
  "conout$.x",
  ".xi/journal.json",
  ".XI/a",
  "players",
  "PLAYERS/config.cfg",
  " players/config.cfg",
  "a/".repeat (2048) + "b",
  ("abcdefgh/".repeat (456)).slice (0, 4097),
  ".xi",
];

test.each (bad_paths) ("the path %j is refused", (p) =>
{
  expect (try_parse_manifest (make_files_manifest ([p]), client)).toBeNull ();
});

interface collision
{
  readonly paths:    readonly string[];
  readonly expected: boolean;
}

const collisions: readonly collision[] = [
  {paths: ["a", "b", "c/d"],             expected: false},
  {paths: ["ab", "a/b"],                 expected: false},
  {paths: ["a/b", "a/c"],                expected: false},
  {paths: ["a", "a"],                    expected: true},
  {paths: ["a.dll", "A.dll"],            expected: true},
  {paths: ["a", "a/b"],                  expected: true},
  {paths: ["a/b", "a"],                  expected: true},
  {paths: ["a/b/c", "A/B"],              expected: true},
  {paths: ["Main/a.iwd", "main/b.iwd"],  expected: true},
  {paths: ["zone/English/a.ff", "zone/english/b.ff"], expected: true},
];

test.each (collisions) ("$paths collide: $expected", (e) =>
{
  const m = try_parse_manifest (make_files_manifest (e.paths), client);
  const r = try_parse_manifest (make_files_manifest (e.paths.toReversed ()),
                                client);

  expect (m === null).toBe (e.expected);
  expect (r === null).toBe (e.expected);
});

const good_operations: readonly entry[] = [
  {name: "a change of case",
   value: {moves: [{from: "a", to: "A"}]}},
  {name: "a change of case in a directory",
   value: {moves: [{from: "main/A.iwd", to: "main/a.iwd"}]}},
  {name: "independent moves",
   value: {moves: [{from: "a", to: "b"}, {from: "c/d", to: "c/e"}]}},
  {name: "removals under a removed directory",
   value: {removes: ["main/", "main/a", "main/b/"]}},
  {name: "removals in one directory",
   value: {removes: ["main/a", "main/b"]}},
];

function
make_orders (v: unknown): record[]
{
  if (typeof v !== "object" || v === null)
    throw new Error ("invalid test entry");

  const o: record = {...v};
  const r: record = {...v};

  for (const k of ["moves", "removes"])
  {
    const a: unknown = o[k];

    if (Array.isArray (a))
      r[k] = a.toReversed ();
  }

  return [o, r];
}

test.each (good_operations) ("a manifest with $name decodes", (e) =>
{
  for (const o of make_orders (e.value))
    expect (try_parse_manifest (make_manifest (o), client)).not.toBeNull ();
});

const bad_operations: readonly entry[] = [
  {name: "two changes of case of one location",
   value: {moves: [{from: "a", to: "A"}, {from: "A", to: "a"}]}},
  {name: "a move into its own path",
   value: {moves: [{from: "a", to: "a/b"}]}},
  {name: "a move into a path another move reaches",
   value: {moves: [{from: "a", to: "b"}, {from: "c", to: "b/d"}]}},
  {name: "a move into a path another move leaves",
   value: {moves: [{from: "a", to: "b/c"}, {from: "b", to: "d"}]}},
  {name: "moves spelling a directory in two ways",
   value: {moves: [{from: "a", to: "Main/x"}, {from: "b", to: "main/y"}]}},
  {name: "a change of case of a directory",
   value: {moves: [{from: "Main/a", to: "main/a"}]}},
  {name: "a file removal of a removal's directory",
   value: {removes: ["main", "main/a"]}},
  {name: "removals spelling a directory in two ways",
   value: {removes: ["Main/", "main/a"]}},
  {name: "a move to itself",
   value: {moves: [{from: "a.exe", to: "a.exe"}]}},
  {name: "two moves from one path",
   value: {moves: [{from: "a", to: "b"}, {from: "A", to: "c"}]}},
  {name: "two moves to one path",
   value: {moves: [{from: "a", to: "c"}, {from: "b", to: "C"}]}},
  {name: "a chain of moves",
   value: {moves: [{from: "a", to: "b"}, {from: "b", to: "c"}]}},
  {name: "a cycle of moves",
   value: {moves: [{from: "a", to: "b"}, {from: "B", to: "a"}]}},
  {name: "a move to a directory",
   value: {moves: [{from: "a", to: "b/"}]}},
  {name: "a move without to",
   value: {moves: [{from: "a"}]}},
  {name: "a move under players",
   value: {moves: [{from: "a", to: "players/a"}]}},
  {name: "a directory removal twice",
   value: {removes: ["main/", "main/"]}},
  {name: "a removal twice",
   value: {removes: ["main/", "MAIN/"]}},
  {name: "a file and a directory removal of one location",
   value: {removes: ["main", "main/"]}},
  {name: "a removal of an invalid path",
   value: {removes: ["a//"]}},
  {name: "a removal of players",
   value: {removes: ["players/"]}},
];

test.each (bad_operations) ("a manifest with $name is refused", (e) =>
{
  for (const o of make_orders (e.value))
    expect (try_parse_manifest (make_manifest (o), client)).toBeNull ();
});

function
conflicts (p: string, q: string): boolean
{
  const split = (x: string): string[] =>
    (x.endsWith ("/") ? x.slice (0, -1) : x).split ("/");

  const ps = split (p);
  const qs = split (q);
  const n  = Math.min (ps.length, qs.length);

  let i = 0;

  for (; i !== n; i++)
  {
    const a = ps[i] ?? "";
    const b = qs[i] ?? "";

    if (a.toLowerCase () !== b.toLowerCase ())
      return false;

    if (a !== b)
      return true;
  }

  if (ps.length === qs.length)
    return true;

  const shorter = ps.length < qs.length ? p : q;
  return !shorter.endsWith ("/");
}

const removal_paths: readonly string[] = [
  "a", "A", "a/", "a/b", "A/b", "a/b/", "a/c", "b", "b/", "a/B",
];

function
make_collections (n: number): string[][]
{
  const r: string[][] = [[]];
  let   l: string[][] = [[]];

  for (let i = 0; i !== n; i++)
  {
    l = l.flatMap ((c) => removal_paths.map ((p) => [...c, p]));
    r.push (...l);
  }

  return r;
}

test ("removals agree with the pairwise rules in every order", () =>
{
  for (const c of make_collections (3))
  {
    const expected = c.every ((p, i) =>
      c.every ((q, j) => i === j || !conflicts (p, q)));

    const m = try_parse_manifest (make_manifest ({removes: c}), client);

    expect (m !== null, JSON.stringify (c)).toBe (expected);
  }
});

test ("a history decodes", () =>
{
  expect (try_parse_history (make_history (), client, "stable")).toEqual ({
    component: "client",
    channel:   "stable",
    entries:   [{build:   "a07fa25695ee",
                 version: "r5509",
                 date_ms: ms,
                 commit:  null},
                {build:   "16d3252d9f97",
                 version: "r5510",
                 date_ms: ms,
                 commit:  "16d3252d9f97"}],
  });
});

test ("a history keeps a repeated build and dates going back", () =>
{
  const h = try_parse_history (make_history ({releases: [
    {build: "a", version: "r5500", date: "2026-12-09T00:00:00.000Z"},
    {build: "b", version: "r5510", date: "2026-12-08T00:00:00.000Z"},
    {build: "a", version: "r5500", date: "2026-12-10T00:00:00.000Z"},
  ]}), client, "stable");

  expect (h?.entries.map ((e) => e.build)).toEqual (["a", "b", "a"]);
});

const good_builds: readonly string[] = [
  "a07fa25695eea07fa25695eea07fa25695eea07f",
  "v1.2_3-rc",
  "x".repeat (128),
];

test.each (good_builds) ("the build %j is valid", (b) =>
{
  expect (try_parse_history (make_entry_history ({build: b}), client,
                             "stable")).not.toBeNull ();
});

test ("a repeated build under another version decodes", () =>
{
  const h = try_parse_history (make_history ({releases: [
    {build: "a", version: "0.1.0-a.2", date: time, commit: "x"},
    {build: "a", version: "r5510",     date: time, commit: "x"},
  ]}), client, "stable");

  expect (h?.entries.map ((e) => e.version)).toEqual (["0.1.0-a.2", "r5510"]);
});

test ("a repeated build with its commit and another date decodes", () =>
{
  const h = try_parse_history (make_history ({releases: [
    {build: "a", version: "r1", date: time, commit: "x"},
    {build: "b", version: "r2", date: time},
    {build: "a", version: "r1", date: "2026-12-10T00:00:00.000Z",
     commit: "x"},
  ]}), client, "stable");

  expect (h?.entries.map ((e) => e.build)).toEqual (["a", "b", "a"]);
});

test ("a repeated build without commits decodes", () =>
{
  const h = try_parse_history (make_history ({releases: [
    {build: "a", version: "r1", date: time},
    {build: "a", version: "r1", date: time},
  ]}), client, "stable");

  expect (h?.entries.length).toBe (2);
});

const bad_histories: readonly entry[] = [
  {name: "a repeated build of another commit",
   value: make_history ({releases: [
     {build: "a", version: "r1", date: time, commit: "x"},
     {build: "a", version: "r1", date: time, commit: "y"}]})},
  {name: "a repeated build that gained a commit",
   value: make_history ({releases: [
     {build: "a", version: "r1", date: time},
     {build: "a", version: "r1", date: time, commit: "y"}]})},
  {name: "another format",    value: make_history ({format: 2})},
  {name: "another component", value: make_history ({component: "dlc"})},
  {name: "another channel",   value: make_history ({channel: "devel"})},
  {name: "an extra field",    value: make_history ({extra: 1})},
  {name: "no releases",       value: make_history ({releases: []})},
  {name: "an invalid date",   value: make_entry_history ({date: "2026"})},
  {name: "an empty version",  value: make_entry_history ({version: ""})},
  {name: "a null commit",     value: make_entry_history ({commit: null})},
  {name: "an empty build",    value: make_entry_history ({build: ""})},
  {name: "a build with /",    value: make_entry_history ({build: "a/b"})},
  {name: "a build of ..",     value: make_entry_history ({build: ".."})},
  {name: "a build from .",    value: make_entry_history ({build: ".a"})},
  {name: "a long build",
   value: make_entry_history ({build: "x".repeat (129)})},
];

test.each (bad_histories) ("a history with $name is refused", (e) =>
{
  expect (try_parse_history (e.value, client, "stable")).toBeNull ();
});

test.each ([
  {path: "main/",      directory: true},
  {path: "main/a.iwd", directory: false},
]) ("a removal of $path is of a directory: $directory", (e) =>
{
  const p = try_parse_removal (e.path);

  expect (p !== null && is_directory_path (p)).toBe (e.directory);
});

function
removals (ps: readonly string[]): removal_path[]
{
  return ps.map ((p) =>
  {
    const r = try_parse_removal (p);

    if (r === null)
      throw new Error (`invalid path ${p}`);

    return r;
  });
}

test.each ([
  {paths: ["main/a", "main/a", "main/b/"],        alike: true},
  {paths: ["main/a", "main/A"],                   alike: true},
  {paths: ["main", "main/a"],                     alike: true},
  {paths: ["main/a", "Main/b"],                   alike: false},
  {paths: ["main/x/a", "main/X/"],                alike: false},
  {paths: ["a/b/c/d", "a/b/C/e"],                 alike: false},
]) ("$paths spell their directories alike: $alike", (e) =>
{
  expect (spells_alike (removals (e.paths))).toBe (e.alike);
});

function
make_linked_manifest (links: readonly unknown[],
                      files: readonly string[] = ["lib/libz.so.1.3",
                                                  "bin/wine"]): record
{
  return make_manifest ({
    format: 2,
    files:  files.map ((path) => ({path, size: 1, sha256: digest})),
    links,
  });
}

test ("a manifest with links decodes", () =>
{
  const m = try_parse_manifest (make_linked_manifest ([
    {path: "lib/libz.so.1", target: "libz.so.1.3"},
    {path: "lib/libz.so",   target: "libz.so.1"},
    {path: "bin/msidb",     target: "wine"},
    {path: "share/lib",     target: "../lib"},
  ]), client);

  expect (m?.links).toEqual ([
    {path: "lib/libz.so.1", target: "libz.so.1.3"},
    {path: "lib/libz.so",   target: "libz.so.1"},
    {path: "bin/msidb",     target: "wine"},
    {path: "share/lib",     target: "../lib"},
  ]);
});

test ("a link to a directory of links decodes", () =>
{
  expect (try_parse_manifest (make_linked_manifest ([
    {path: "pfx/system32/a.dll", target: "../../bin/wine"},
    {path: "dosdevices",         target: "pfx/system32"},
  ]), client)?.links.length).toBe (2);
});

interface links_entry
{
  readonly name:  string;
  readonly value: readonly unknown[];
}

const bad_links: readonly links_entry[] = [
  {name: "no links",            value: []},
  {name: "an absolute target",  value: [{path: "a", target: "/bin/wine"}]},
  {name: "a target above the root",
   value: [{path: "a", target: "../bin/wine"}]},
  {name: "a target with a dot", value: [{path: "bin/a", target: "./wine"}]},
  {name: "an empty segment",    value: [{path: "bin/a", target: "x//wine"}]},
  {name: "a trailing slash",    value: [{path: "a", target: "bin/"}]},
  {name: "a dangling target",   value: [{path: "bin/a", target: "nothing"}]},
  {name: "a target of another case",
   value: [{path: "bin/a", target: "WINE"}]},
  {name: "a target into .xi",   value: [{path: "a", target: ".xi/x"}]},
  {name: "a cycle",
   value: [{path: "a", target: "b"}, {path: "b", target: "a"}]},
  {name: "a link to itself",    value: [{path: "a", target: "a"}]},
  {name: "a link where a file is",
   value: [{path: "bin/wine", target: "../lib/libz.so.1.3"}]},
  {name: "a file under a link",
   value: [{path: "bin", target: "lib"}]},
  {name: "two links of one path ignoring case",
   value: [{path: "a", target: "bin/wine"}, {path: "A", target: "bin/wine"}]},
  {name: "an extra field",
   value: [{path: "a", target: "bin/wine", x: 1}]},
  {name: "a non-string target", value: [{path: "a", target: 1}]},
];

test.each (bad_links) ("links with $name are refused", (e) =>
{
  expect (try_parse_manifest (make_linked_manifest (e.value), client))
    .toBeNull ();
});
