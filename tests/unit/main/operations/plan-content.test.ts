import {
  describe,
  expect,
  test,
} from "vitest";

import {
  is_directory_path,
  try_parse_digest,
  try_parse_file_path,
  try_parse_link_target,
  try_parse_removal,
} from "../../../../xi/shared/content";

import {
  batch_end,
  plan_content,
} from "../../../../xi/main/operations/plan-content";

import type {
  directory_path,
  file_path,
  link_target,
  manifest_file,
  manifest_link,
  removal_path,
  sha256_digest,
} from "../../../../xi/shared/content";

import type {
  owned_file,
  step,
} from "../../../../xi/main/operations/content-state";

import type {
  plan_input,
} from "../../../../xi/main/operations/plan-content";

function
fp (s: string): file_path
{
  const p = try_parse_file_path (s);

  if (p === null)
    throw new Error (`invalid path ${s}`);

  return p;
}

function
rp (s: string): removal_path
{
  const p = try_parse_removal (s);

  if (p === null)
    throw new Error (`invalid removal ${s}`);

  return p;
}

function
dp (s: string): directory_path
{
  const p = try_parse_removal (s);

  if (p === null || !is_directory_path (p))
    throw new Error (`invalid directory ${s}`);

  return p;
}

function
dg (c: string): sha256_digest
{
  const d = try_parse_digest (c.repeat (64));

  if (d === null)
    throw new Error (`invalid digit ${c}`);

  return d;
}

function
file (path: string, d: string, executable = false): manifest_file
{
  return {path: fp (path), size: 10, sha256: dg (d), executable};
}

function
lt (s: string): link_target
{
  const t = try_parse_link_target (s);

  if (t === null)
    throw new Error (`invalid target ${s}`);

  return t;
}

function
link (path: string, target: string): manifest_link
{
  return {path: fp (path), target: lt (target)};
}

function
owned (path: string, d: string): owned_file
{
  return {path: fp (path), size: 10, sha256: dg (d), mtime_ms: 1};
}

function
input (o: {readonly files?:   readonly manifest_file[];
           readonly moves?:   readonly (readonly [string, string])[];
           readonly removes?: readonly string[];
           readonly owned?:   readonly owned_file[];
           readonly disk?:    Readonly<Record<string, string | null>>;
           readonly modes?:   Readonly<Record<string, boolean>>;
           readonly links?:       readonly manifest_link[];
           readonly owned_links?: readonly manifest_link[];
           readonly disk_links?:  Readonly<Record<string, string>>})
  : plan_input
{
  return {
    files:   o.files ?? [],
    moves:   (o.moves ?? []).map (
      ([from, to]) => ({from: fp (from), to: fp (to)})),
    removes: (o.removes ?? []).map (rp),
    owned:   o.owned ?? [],
    disk:    new Map (Object.entries (o.disk ?? {}).map (
      ([p, d]) => [fp (p), d === null ? null : dg (d)])),
    modes:   new Map (Object.entries (o.modes ?? {}).map (
      ([p, e]) => [fp (p), e])),
    links:       o.links ?? [],
    owned_links: o.owned_links ?? [],
    disk_links:  new Map (Object.entries (o.disk_links ?? {}).map (
      ([p, l]) => [fp (p), lt (l)])),
  };
}

function
steps_of (x: plan_input): string[]
{
  return plan_content (x).steps.map ((s): string =>
  {
    switch (s.kind)
    {
      case "move":             return `move ${s.from} ${s.to}`;
      case "remove_file":      return `remove ${s.path}`;
      case "remove_directory": return `rmdir ${s.path}`;
      case "place":            return `place ${s.sha256[0] ?? ""} ${s.to}`;
      case "copy":             return `copy ${s.from} ${s.to}`;
      case "mode":             return `mode ${s.to} ${String (s.executable)}`;
      case "remove_link":      return `unlink ${s.path}`;
      case "link":             return `link ${s.to} ${s.target}`;
    }
  });
}

describe ("files", () =>
{
  test ("a file that's right stays, the others are placed", () =>
  {
    const x = input ({files: [file ("a", "1"), file ("b", "2")],
                      disk:  {a: "1", b: "3"}});

    expect (steps_of (x)).toEqual (["place 2 b"]);
    expect (plan_content (x).objects).toEqual ([{sha256: dg ("2"),
                                                 size:   10}]);
  });

  test ("one object for a digest, copied to its other paths", () =>
  {
    const x = input ({files: [file ("a", "1"), file ("b", "1")],
                      disk:  {a: null, b: null}});

    expect (steps_of (x)).toEqual (["place 1 a", "copy a b"]);
    expect (plan_content (x).objects.length).toBe (1);
  });

  test ("a digest some file already has is copied from it", () =>
  {
    const x = input ({files: [file ("a", "1"), file ("b", "1")],
                      disk:  {a: null, b: "1"}});

    expect (steps_of (x)).toEqual (["copy b a"]);
    expect (plan_content (x).objects).toEqual ([]);
  });

  test ("a right file without its executable bit only gets the bit", () =>
  {
    const x = input ({files: [file ("linux/companion", "1", true),
                              file ("iw4x.exe", "2")],
                      disk:  {"linux/companion": "1", "iw4x.exe": "2"},
                      modes: {"linux/companion": false, "iw4x.exe": true}});

    expect (steps_of (x)).toEqual (["mode linux/companion true",
                                    "mode iw4x.exe false"]);
    expect (plan_content (x).objects).toEqual ([]);
  });

  test ("a right file with its bit, or no bit to go by, stays", () =>
  {
    const x = input ({files: [file ("linux/companion", "1", true),
                              file ("iw4x.exe", "2", true)],
                      disk:  {"linux/companion": "1", "iw4x.exe": "2"},
                      modes: {"linux/companion": true}});

    expect (steps_of (x)).toEqual ([]);
  });

  test ("the content is what's owned, with the target's files", () =>
  {
    const x = input ({files: [file ("a", "1")],
                      owned: [owned ("old", "9")],
                      disk:  {a: "1"}});

    expect (plan_content (x).content.map ((f) => f.path).sort ()).toEqual (
      ["a", "old"]);
  });
});

describe ("moves", () =>
{
  test ("an owned source moves, and its file needs no object", () =>
  {
    const x = input ({files: [file ("iw4x.exe", "1")],
                      moves: [["iw4x (x86).exe", "iw4x.exe"]],
                      owned: [owned ("iw4x (x86).exe", "1")],
                      disk:  {"iw4x (x86).exe": "1", "iw4x.exe": null}});

    expect (steps_of (x)).toEqual (["move iw4x (x86).exe iw4x.exe"]);
    expect (plan_content (x).content.map ((f) => f.path)).toEqual (
      ["iw4x.exe"]);
  });

  test ("a source Xi doesn't own, and one that's gone, stay put", () =>
  {
    const x = input ({moves: [["a", "b"], ["c", "d"]],
                      owned: [owned ("c", "1")],
                      disk:  {a: "1", c: null}});

    expect (steps_of (x)).toEqual ([]);
  });

  test ("a moved file with another digest is replaced after", () =>
  {
    const x = input ({files: [file ("b", "2")],
                      moves: [["a", "b"]],
                      owned: [owned ("a", "1")],
                      disk:  {a: "1", b: null}});

    expect (steps_of (x)).toEqual (["move a b", "place 2 b"]);
  });
});

describe ("removals", () =>
{
  test ("only owned files are removed", () =>
  {
    const x = input ({removes: ["a", "b"], owned: [owned ("A", "1")]});

    expect (steps_of (x)).toEqual (["remove A"]);
  });

  test ("a directory takes its owned files, then its directories", () =>
  {
    const x = input ({removes: ["main/"],
                      owned:   [owned ("main/x/y/a", "1"),
                                owned ("main/b", "2"),
                                owned ("other/c", "3")]});

    expect (steps_of (x)).toEqual ([
      "remove main/x/y/a",
      "remove main/b",
      "rmdir main/x/y/",
      "rmdir main/x/",
      "rmdir main/",
    ]);
    expect (plan_content (x).content.map ((f) => f.path)).toEqual (
      ["other/c"]);
  });

  test ("a removed file's path can get a new file", () =>
  {
    const x = input ({files:   [file ("a", "2")],
                      removes: ["a"],
                      owned:   [owned ("a", "1")],
                      disk:    {a: "1"}});

    expect (steps_of (x)).toEqual (["remove a", "place 2 a"]);
  });
});

describe ("links", () =>
{
  test ("a missing link is made after the files", () =>
  {
    const x = input ({files: [file ("a/b", "1")],
                      links: [link ("a/c", "b")],
                      disk:  {"a/b": null}});

    expect (steps_of (x)).toEqual (["place 1 a/b", "link a/c b"]);
    expect (plan_content (x).links).toEqual ([link ("a/c", "b")]);
  });

  test ("a link that's right stays", () =>
  {
    const x = input ({links:      [link ("c", "b")],
                      disk_links: {c: "b"}});

    expect (steps_of (x)).toEqual ([]);
  });

  test ("a link to elsewhere is made again", () =>
  {
    const x = input ({links:      [link ("c", "b")],
                      disk_links: {c: "d"}});

    expect (steps_of (x)).toEqual (["link c b"]);
  });

  test ("an owned file that becomes a link is owned as one", () =>
  {
    const x = input ({links: [link ("c", "b")],
                      owned: [owned ("c", "1")],
                      disk:  {c: "1"}});

    expect (steps_of (x)).toEqual (["link c b"]);
    expect (plan_content (x).content).toEqual ([]);
    expect (plan_content (x).links).toEqual ([link ("c", "b")]);
  });

  test ("an owned link that becomes a file is owned as one", () =>
  {
    const x = input ({files:       [file ("c", "1")],
                      owned_links: [link ("c", "b")],
                      disk:        {c: null},
                      disk_links:  {c: "b"}});

    expect (steps_of (x)).toEqual (["place 1 c"]);
    expect (plan_content (x).links).toEqual ([]);
  });

  test ("a removal takes an owned link, and leaves another", () =>
  {
    const x = input ({removes:     ["c", "d"],
                      owned_links: [link ("c", "b")]});

    expect (steps_of (x)).toEqual (["unlink c"]);
    expect (plan_content (x).links).toEqual ([]);
  });

  test ("a directory's removal takes the links under it", () =>
  {
    const x = input ({removes:     ["d/"],
                      owned:       [owned ("d/a", "1")],
                      owned_links: [link ("d/e/c", "../a")]});

    expect (steps_of (x)).toEqual (["remove d/a", "unlink d/e/c",
                                    "rmdir d/e/", "rmdir d/"]);
  });

  test ("an owned link on disk moves", () =>
  {
    const x = input ({moves:       [["c", "e"]],
                      links:       [link ("e", "b")],
                      owned_links: [link ("c", "b")],
                      disk_links:  {c: "b"}});

    expect (steps_of (x)).toEqual (["move c e"]);
    expect (plan_content (x).links).toEqual ([link ("e", "b")]);
  });

  test ("a link that isn't on disk doesn't move", () =>
  {
    const x = input ({moves:       [["c", "e"]],
                      links:       [link ("e", "b")],
                      owned_links: [link ("c", "b")]});

    expect (steps_of (x)).toEqual (["link e b"]);
  });
});

function
placed (to: string): step
{
  return {kind: "place", sha256: dg ("1"), to: fp (to), executable: false};
}

function
moved (from: string, to: string): step
{
  return {kind: "move", from: fp (from), to: fp (to)};
}

describe ("batches", () =>
{
  test ("steps on distinct paths make one batch", () =>
  {
    expect (batch_end ([placed ("a"), placed ("b"), placed ("c")], 0))
      .toBe (3);
  });

  test ("a step changing a path changed earlier starts a batch", () =>
  {
    const ss = [moved ("c", "b"), placed ("c"), placed ("d")];

    expect (batch_end (ss, 0)).toBe (1);
    expect (batch_end (ss, 1)).toBe (3);
  });

  test ("paths are compared ignoring case", () =>
  {
    expect (batch_end ([placed ("a"), placed ("A")], 0)).toBe (1);
  });

  test ("reading what an earlier step changed stays in the batch", () =>
  {
    const ss: step[] = [
      placed ("a"),
      {kind: "copy", from: fp ("a"), to: fp ("b"), executable: false},
    ];

    expect (batch_end (ss, 0)).toBe (2);
  });

  test ("changing what an earlier step read starts a batch", () =>
  {
    const ss: step[] = [
      {kind: "copy", from: fp ("a"), to: fp ("b"), executable: false},
      placed ("a"),
    ];

    expect (batch_end (ss, 0)).toBe (1);
  });

  test ("a directory stands for everything under it", () =>
  {
    const rmdir: step = {kind: "remove_directory", path: dp ("d/")};

    expect (batch_end ([placed ("d/e/f"), rmdir], 0)).toBe (1);
    expect (batch_end ([rmdir, placed ("D/e")], 0)).toBe (1);
    expect (batch_end ([rmdir, placed ("de")], 0)).toBe (2);
  });

  test ("a batch has at most 4,096 steps", () =>
  {
    const ss = Array.from ({length: 5000}, (_, i) => placed (`f${String (i)}`));

    expect (batch_end (ss, 0)).toBe (4096);
    expect (batch_end (ss, 4096)).toBe (5000);
  });
});
