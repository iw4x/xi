import {
  expect,
  test,
} from "vitest";

import {
  format_record,
  newer_record,
  try_parse_record,
} from "../../../../xi/main/services/record";

import {
  installation,
  installed,
  older_release,
  target,
} from "../core/fixtures";

import type {
  record,
} from "../../../../xi/main/core/contract";

const held: record = {
  version:      2,
  installation: {
    ...installed,
    target:      {...target, hold: older_release, version: "r5509"},
    retry_at_ms: 5000,
  },
};

// Return the JSON value of the record, as JSON.parse() gives it.
//
function
json_of (r: record): unknown
{
  return JSON.parse (format_record (r));
}

test.each ([
  {what: "no installation", r: {version: 2, installation: null}},
  {what: "an installation", r: {version: 2, installation}},
  {what: "a held release",  r: held},
] satisfies {what: string; r: record}[]) ("$what survives the file", ({r}) =>
{
  expect (try_parse_record (json_of (r))).toEqual (r);
});

// Return the record's JSON with one value replaced, at the path of field
// names given.
//
function
with_value (path: readonly string[], v: unknown): unknown
{
  const root: unknown = json_of (held);
  let o: unknown = root;

  for (const k of path.slice (0, -1))
    o = typeof o === "object" && o !== null ? Reflect.get (o, k) : undefined;

  const last = path.at (-1);

  if (typeof o !== "object" || o === null || last === undefined)
    throw new Error (`no field ${path.join (".")}`);

  Reflect.set (o, last, v);
  return root;
}

test.each ([
  [["version"],                                      1],
  [["version"],                                      "2"],
  [["installation", "root"],                         ""],
  [["installation", "phase"],                        "done"],
  [["installation", "retry_at_ms"],                  -1],
  [["installation", "retry_at_ms"],                  1.5],
  [["installation", "target", "channel"],            "beta"],
  [["installation", "target", "builds"],             {}],
  [["installation", "target", "builds", "0", "build"], "../x"],
  [["installation", "target", "hold", "date_ms"],    "today"],
  [["installation", "target", "hold", "commit"],     ""],
  [["installation", "depots", "0", "size"],          null],
  [["installation", "installed"],                    {}],
  [["installation", "shortcuts", "pending"],         "yes"],
  [["installation", "shortcuts", "wanted", "steam"], 1],
  [["installation", "extra"],                        true],
  [["extra"],                                        true],
] satisfies [string[], unknown][]) ("%j as %j is refused", (path, v) =>
{
  expect (try_parse_record (with_value (path, v))).toBeNull ();
});

test.each ([
  [{version: 3},                    true],
  [{version: 3, anything: "else"},  true],
  [{version: 2},                    false],
  [{version: 2.5},                  false],
  [{version: "3"},                  false],
  [[3],                             false],
  [null,                            false],
] satisfies [unknown, boolean][]) ("%j is newer: %j", (v, r) =>
{
  expect (newer_record (v)).toBe (r);
});
