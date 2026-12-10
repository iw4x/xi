import {
  describe,
  expect,
  test,
} from "vitest";

import {
  format_depot_journal,
  format_kept_manifest,
  manifest_state,
  try_parse_depot_journal,
  try_parse_kept_manifest,
  try_parse_steam_manifest,
} from "../../../../xi/main/operations/depot-state";

import {
  try_parse_file_path,
} from "../../../../xi/shared/content";

import type {
  depot_progress,
} from "../../../../xi/main/operations/depot-state";

import type {
  file_path,
} from "../../../../xi/shared/content";

function
fp (s: string): file_path
{
  const p = try_parse_file_path (s);

  if (p === null)
    throw new Error (`invalid path ${s}`);

  return p;
}

// A manifest as steam-user gives it, with its names decrypted.
//
const sha_a = "a".repeat (40);
const sha_b = "b".repeat (40);

function
steam_file (filename: string,
            size: string,
            chunks: readonly unknown[] = [],
            flags = 0): unknown
{
  return {filename, size, flags, sha_filename: "00", sha_content: "00",
          chunks, linktarget: null};
}

function
steam_manifest (files: readonly unknown[]): unknown
{
  return {depot_id: 10183, gid_manifest: "7912706349157053103", files};
}

const gid = "7912706349157053103";

describe ("steam-user's manifest", () =>
{
  test ("files in our paths, directories apart", () =>
  {
    const m = try_parse_steam_manifest (steam_manifest ([
      steam_file ("main", "0", [], 64),
      steam_file ("main\\iw_00.iwd", "10", [
        {sha: sha_b, crc: 1, offset: "6", cb_original: 4, cb_compressed: 2},
        {sha: sha_a, crc: 1, offset: "0", cb_original: 4, cb_compressed: 2},
      ]),
    ]), 10183, gid);

    expect (m).toEqual ({
      depot:       10183,
      gid,
      directories: ["main/"],
      files:       [{path:   "main/iw_00.iwd",
                     size:   10,
                     chunks: [{sha: sha_b, offset: 6, size: 4},
                              {sha: sha_a, offset: 0, size: 4}]}],
    });
  });

  test.each ([
    {what: "another depot", m: {depot_id:     10182,
                                gid_manifest: gid,
                                files:        []}},
    {what: "another gid", m: {depot_id:     10183,
                              gid_manifest: "1",
                              files:        []}},
    {what: "a path out of the root", m: steam_manifest ([
      steam_file ("..\\x", "0")])},
    {what: "a link", m: steam_manifest ([
      {filename: "x", size: "0", flags: 0, chunks: [], linktarget: "y"}])},
    {what: "overlapping chunks", m: steam_manifest ([steam_file ("x", "8", [
      {sha: sha_a, offset: "0", cb_original: 5},
      {sha: sha_b, offset: "4", cb_original: 4}])])},
    {what: "a chunk past the end", m: steam_manifest ([steam_file ("x", "4", [
      {sha: sha_a, offset: "2", cb_original: 4}])])},
    {what: "a size beyond exact numbers", m: steam_manifest ([
      steam_file ("x", "9007199254740993")])},
    {what: "a hash that isn't SHA-1", m: steam_manifest ([
      steam_file ("x", "4", [{sha: "ab", offset: "0", cb_original: 4}])])},
  ]) ("$what isn't one", ({m}) =>
  {
    expect (try_parse_steam_manifest (m, 10183, gid)).toBeNull ();
  });
});

describe ("the manifest we keep", () =>
{
  const m = try_parse_steam_manifest (steam_manifest ([
    steam_file ("main", "0", [], 64),
    steam_file ("main\\a", "4", [{sha: sha_a, offset: "0", cb_original: 4}]),
  ]), 10183, gid);

  test ("round-trips, named by depot and gid", () =>
  {
    if (m === null)
      throw new Error ("no manifest");

    expect (try_parse_kept_manifest (format_kept_manifest (m), 10183, gid))
      .toEqual (m);
    expect (manifest_state (10183, gid))
      .toBe ("manifests/10183_7912706349157053103.json");
  });

  test.each ([
    {what: "another depot", depot: 10182, g: gid},
    {what: "another gid", depot: 10183, g: "2"},
  ]) ("$what's isn't it", ({depot, g}) =>
  {
    if (m === null)
      throw new Error ("no manifest");

    expect (try_parse_kept_manifest (format_kept_manifest (m), depot, g))
      .toBeNull ();
  });

  test ("text that isn't one doesn't decode", () =>
  {
    expect (try_parse_kept_manifest ("{", 10183, gid)).toBeNull ();
    expect (try_parse_kept_manifest ("{\"version\":1}", 10183, gid))
      .toBeNull ();
  });
});

describe ("the journal", () =>
{
  const ds: depot_progress[] = [{
    depot:    10183,
    gid,
    finished: [{path: fp ("main/a"), size: 4}],
    partial:  [{path: fp ("main/b"), chunks: [0, 2]}],
  }];

  test ("round-trips", () =>
  {
    expect (try_parse_depot_journal (format_depot_journal (ds))).toEqual (ds);
  });

  test.each ([
    "{",
    "{\"version\":2,\"depots\":[]}",
    "{\"version\":1,\"depots\":[{\"depot\":1,\"gid\":\"x\"," +
    "\"finished\":[],\"partial\":[]}]}",
    "{\"version\":1,\"depots\":[],\"more\":1}",
  ]) ("%s doesn't decode", (text) =>
  {
    expect (try_parse_depot_journal (text)).toBeNull ();
  });
});
