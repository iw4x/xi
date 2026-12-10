import {
  is_directory_path,
  try_parse_array,
  try_parse_digest,
  try_parse_file_path,
  try_parse_removal,
} from "../../shared/content";

import {
  exact,
  try_flag,
  try_plain,
} from "../../shared/decode";

import type {
  directory_path,
  file_path,
  sha256_digest,
} from "../../shared/content";

// The IW4x engine's two files in .xi: content.json, the files that Xi
// owns, and commit.json, the journal of a commit in progress. Decoding is
// total and exact, like the record's: a file we can't decode whole is one
// we don't trust at all.
//

// A file that Xi installed, with the size and modification time it had
// then, which let a survey trust the digest without hashing the file.
//
export interface owned_file
{
  readonly path:     file_path;
  readonly size:     number;
  readonly sha256:   sha256_digest;
  readonly mtime_ms: number;
}

// A file of the content a commit leaves, before it has its time.
//
export interface content_file
{
  readonly path:   file_path;
  readonly size:   number;
  readonly sha256: sha256_digest;
}

export type step =
  | {readonly kind: "move"; readonly from: file_path; readonly to: file_path}
  | {readonly kind: "remove_file"; readonly path: file_path}
  | {readonly kind: "remove_directory"; readonly path: directory_path}
  | {readonly kind:       "place";
     readonly sha256:     sha256_digest;
     readonly to:         file_path;
     readonly executable: boolean}
  | {readonly kind:       "copy";
     readonly from:       file_path;
     readonly to:         file_path;
     readonly executable: boolean};

export interface journal
{
  readonly done:    number;
  readonly steps:   readonly step[];
  readonly content: readonly content_file[];
}

const version = 1;

function
try_count (v: unknown): number | null
{
  return typeof v === "number" && Number.isSafeInteger (v) && v >= 0
    ? v
    : null;
}

function
try_content_file (v: unknown): content_file | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["path", "size", "sha256"]))
    return null;

  const path   = try_parse_file_path (o["path"]);
  const size   = try_count (o["size"]);
  const sha256 = try_parse_digest (o["sha256"]);

  return path === null || size === null || sha256 === null
    ? null
    : {path, size, sha256};
}

function
try_owned_file (v: unknown): owned_file | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["path", "size", "sha256", "mtime_ms"]))
    return null;

  const f        = try_content_file ({path:   o["path"],
                                      size:   o["size"],
                                      sha256: o["sha256"]});
  const mtime_ms = o["mtime_ms"];

  return f === null || typeof mtime_ms !== "number" ||
         !Number.isFinite (mtime_ms)
    ? null
    : {...f, mtime_ms};
}

// Return the content record from content.json's text, null if it doesn't
// decode.
//
export function
try_parse_content (text: string): owned_file[] | null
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

  if (o === null || !exact (o, ["version", "files"]) ||
      o["version"] !== version)
    return null;

  return try_parse_array (o["files"], try_owned_file);
}

export function
format_content (fs: readonly owned_file[]): string
{
  return JSON.stringify ({
    version,
    files: fs.map ((f) => ({path:     f.path,
                            size:     f.size,
                            sha256:   f.sha256,
                            mtime_ms: f.mtime_ms})),
  }) + "\n";
}

function
try_step (v: unknown): step | null
{
  const o = try_plain (v);

  if (o === null)
    return null;

  const path = (k: string): file_path | null => try_parse_file_path (o[k]);

  switch (o["kind"])
  {
    case "move":
    {
      const from = path ("from");
      const to   = path ("to");

      return exact (o, ["kind", "from", "to"]) && from !== null && to !== null
        ? {kind: "move", from, to}
        : null;
    }

    case "remove_file":
    {
      const p = path ("path");

      return exact (o, ["kind", "path"]) && p !== null
        ? {kind: "remove_file", path: p}
        : null;
    }

    case "remove_directory":
    {
      const p = try_parse_removal (o["path"]);

      return exact (o, ["kind", "path"]) && p !== null &&
             is_directory_path (p)
        ? {kind: "remove_directory", path: p}
        : null;
    }

    case "place":
    {
      const sha256     = try_parse_digest (o["sha256"]);
      const to         = path ("to");
      const executable = try_flag (o["executable"]);

      return exact (o, ["kind", "sha256", "to", "executable"]) &&
             sha256 !== null && to !== null && executable !== null
        ? {kind: "place", sha256, to, executable}
        : null;
    }

    case "copy":
    {
      const from       = path ("from");
      const to         = path ("to");
      const executable = try_flag (o["executable"]);

      return exact (o, ["kind", "from", "to", "executable"]) &&
             from !== null && to !== null && executable !== null
        ? {kind: "copy", from, to, executable}
        : null;
    }

    default:
      return null;
  }
}

// Return the journal from commit.json's text, null if it doesn't decode,
// which includes a count of steps done beyond the steps.
//
export function
try_parse_journal (text: string): journal | null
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

  if (o === null || !exact (o, ["version", "done", "steps", "content"]) ||
      o["version"] !== version)
    return null;

  const done    = try_count (o["done"]);
  const steps   = try_parse_array (o["steps"], try_step);
  const content = try_parse_array (o["content"], try_content_file);

  return done === null || steps === null || content === null ||
         done > steps.length
    ? null
    : {done, steps, content};
}

export function
format_journal (j: journal): string
{
  return JSON.stringify ({version,
                          done:    j.done,
                          steps:   j.steps,
                          content: j.content}) + "\n";
}
