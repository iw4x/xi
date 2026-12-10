import {
  is_directory_path,
  try_parse_array,
  try_parse_file_path,
  try_parse_removal,
} from "../../shared/content";

import {
  exact,
  try_plain,
} from "../../shared/decode";

import type {
  directory_path,
  file_path,
} from "../../shared/content";

import type {
  state_name,
} from "../core/contract";

// What the depot download knows of a depot: its manifest as steam-user
// gives it and as we keep it in .xi/manifests, and the journal of what is
// done (journal.json). Decoding our own files is total and exact, like the
// record's: a file we can't decode whole is one we don't trust at all.
//

export interface depot_chunk
{
  readonly sha:    string;   // SHA-1, lowercase hex.
  readonly offset: number;
  readonly size:   number;
}

export interface depot_file
{
  readonly path:   file_path;
  readonly size:   number;
  readonly chunks: readonly depot_chunk[];
}

export interface depot_manifest
{
  readonly depot:       number;
  readonly gid:         string;
  readonly files:       readonly depot_file[];
  readonly directories: readonly directory_path[];
}

// A depot as the journal has it: the manifest it was for, the files that
// are finished with their sizes, and the chunks (by index) finished in the
// files that aren't.
//
export interface depot_progress
{
  readonly depot:    number;
  readonly gid:      string;
  readonly finished: readonly {readonly path: file_path;
                               readonly size: number}[];
  readonly partial:  readonly {readonly path:   file_path;
                               readonly chunks: readonly number[]}[];
}

const version = 1;

// The flag of a directory entry (EDepotFileFlag).
//
const directory_flag = 64;

function
try_count (v: unknown): number | null
{
  return typeof v === "number" && Number.isSafeInteger (v) && v >= 0
    ? v
    : null;
}

// Return the decimal string as a number, and null if it isn't one, which
// includes a number too large to be exact.
//
function
try_decimal (v: unknown): number | null
{
  if (typeof v !== "string" || !/^(0|[1-9][0-9]*)$/.test (v))
    return null;

  const n = Number (v);
  return Number.isSafeInteger (n) ? n : null;
}

function
try_gid (v: unknown): string | null
{
  return typeof v === "string" && /^(0|[1-9][0-9]*)$/.test (v) ? v : null;
}

function
try_sha1 (v: unknown): string | null
{
  return typeof v === "string" && /^[0-9a-f]{40}$/.test (v) ? v : null;
}

// Return true if the chunks lie within the file without overlapping. A gap
// stays zeros, which is what the pre-sized file has there.
//
function
chunks_fit (size: number, cs: readonly depot_chunk[]): boolean
{
  const sorted = [...cs].sort ((a, b) => a.offset - b.offset);
  let end = 0;

  for (const c of sorted)
  {
    if (c.offset < end)
      return false;

    end = c.offset + c.size;
  }

  return end <= size;
}

// Return the state name of the depot manifest we keep.
//
export function
manifest_state (depot: number, gid: string): state_name
{
  return `manifests/${String (depot)}_${gid}.json`;
}

// Return the manifest steam-user gives (its file names decrypted) in our
// form, and null if it isn't a manifest of the depot and gid, and if one
// of its entries isn't valid. A name is a relative path in Windows' form,
// which we turn into ours.
//
export function
try_parse_steam_manifest (v: unknown,
                          depot: number,
                          gid: string): depot_manifest | null
{
  const m = try_plain (v);

  if (m === null || m["depot_id"] !== depot || m["gid_manifest"] !== gid)
    return null;

  const entries = try_parse_array (m["files"], try_steam_entry);

  if (entries === null)
    return null;

  const files: depot_file[]           = [];
  const directories: directory_path[] = [];

  for (const e of entries)
  {
    if (e.kind === "file")
      files.push (e.file);
    else
      directories.push (e.directory);
  }

  return {depot, gid, files, directories};
}

// Return an entry of steam-user's manifest, and null if it isn't valid.
//
function
try_steam_entry (
  v: unknown
): {readonly kind: "file"; readonly file: depot_file} |
   {readonly kind: "directory"; readonly directory: directory_path} | null
{
  const f = try_plain (v);

  if (f === null || typeof f["filename"] !== "string" ||
      typeof f["flags"] !== "number")
    return null;

  // A link we don't make, so a manifest with one isn't one we can install.
  //
  const link = f["linktarget"];

  if (link !== undefined && link !== null && link !== "")
    return null;

  const name = f["filename"].replaceAll ("\\", "/");

  if ((f["flags"] & directory_flag) !== 0)
  {
    const d = try_parse_removal (`${name}/`);

    return d === null || !is_directory_path (d)
      ? null
      : {kind: "directory", directory: d};
  }

  const path   = try_parse_file_path (name);
  const size   = try_decimal (f["size"]);
  const chunks = try_parse_array (f["chunks"], (c): depot_chunk | null =>
  {
    const o      = try_plain (c);
    const sha    = try_sha1 (o?.["sha"]);
    const offset = try_decimal (o?.["offset"]);
    const cb     = try_count (o?.["cb_original"]);

    return sha === null || offset === null || cb === null
      ? null
      : {sha, offset, size: cb};
  });

  return path === null || size === null || chunks === null ||
         !chunks_fit (size, chunks)
    ? null
    : {kind: "file", file: {path, size, chunks}};
}

// Return the manifest we keep from its text, and null if it doesn't decode
// and if it isn't of the depot and gid.
//
export function
try_parse_kept_manifest (text: string,
                         depot: number,
                         gid: string): depot_manifest | null
{
  let v: unknown;

  try
  {
    v = JSON.parse (text);
  }
  catch
  {
    return null;
  }

  const o = try_plain (v);

  if (o === null ||
      !exact (o, ["version", "depot", "gid", "files", "directories"]) ||
      o["version"] !== version || o["depot"] !== depot || o["gid"] !== gid)
    return null;

  const files = try_parse_array (o["files"], (e): depot_file | null =>
  {
    const f = try_plain (e);

    if (f === null || !exact (f, ["path", "size", "chunks"]))
      return null;

    const path   = try_parse_file_path (f["path"]);
    const size   = try_count (f["size"]);
    const chunks = try_parse_array (f["chunks"], (c): depot_chunk | null =>
    {
      const x = try_plain (c);

      if (x === null || !exact (x, ["sha", "offset", "size"]))
        return null;

      const sha    = try_sha1 (x["sha"]);
      const offset = try_count (x["offset"]);
      const cs     = try_count (x["size"]);

      return sha === null || offset === null || cs === null
        ? null
        : {sha, offset, size: cs};
    });

    return path === null || size === null || chunks === null ||
           !chunks_fit (size, chunks)
      ? null
      : {path, size, chunks};
  });

  const directories = try_parse_array (o["directories"], (d) =>
  {
    const p = try_parse_removal (d);
    return p !== null && is_directory_path (p) ? p : null;
  });

  return files === null || directories === null
    ? null
    : {depot, gid, files, directories};
}

export function
format_kept_manifest (m: depot_manifest): string
{
  return JSON.stringify ({version, ...m}) + "\n";
}

function
try_progress (v: unknown): depot_progress | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["depot", "gid", "finished", "partial"]))
    return null;

  const depot    = try_count (o["depot"]);
  const gid      = try_gid (o["gid"]);
  const finished = try_parse_array (o["finished"], (e) =>
  {
    const f = try_plain (e);

    if (f === null || !exact (f, ["path", "size"]))
      return null;

    const path = try_parse_file_path (f["path"]);
    const size = try_count (f["size"]);

    return path === null || size === null ? null : {path, size};
  });
  const partial = try_parse_array (o["partial"], (e) =>
  {
    const f = try_plain (e);

    if (f === null || !exact (f, ["path", "chunks"]))
      return null;

    const path   = try_parse_file_path (f["path"]);
    const chunks = try_parse_array (f["chunks"], try_count);

    return path === null || chunks === null ? null : {path, chunks};
  });

  return depot === null || gid === null || finished === null ||
         partial === null
    ? null
    : {depot, gid, finished, partial};
}

// Return the depots of journal.json's text, null if it doesn't decode.
//
export function
try_parse_depot_journal (text: string): depot_progress[] | null
{
  let v: unknown;

  try
  {
    v = JSON.parse (text);
  }
  catch
  {
    return null;
  }

  const o = try_plain (v);

  if (o === null || !exact (o, ["version", "depots"]) ||
      o["version"] !== version)
    return null;

  return try_parse_array (o["depots"], try_progress);
}

export function
format_depot_journal (ds: readonly depot_progress[]): string
{
  return JSON.stringify ({version, depots: ds}) + "\n";
}
