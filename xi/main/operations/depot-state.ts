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

// The part of a Steam depot manifest that we need in order to download its
// files. We arrive at this representation either from the manifest returned
// by steam-user (with the file names already decrypted) or from a copy of
// the manifest that we have kept in .xi/manifests.
//
// The reason we keep the manifest is that an installation may take several
// invocations of Xi to complete. In particular, we need to be able to make
// sense of the progress recorded in journal.json using exactly the same
// manifest as the one we were downloading from when we wrote the journal.
//
// Note that we treat a failure to decode any part of a kept manifest or
// journal as a failure to decode the entire thing. The caller can then
// decide how much of the installation can still be recovered.
//
export interface depot_chunk
{
  readonly sha:    string;   // SHA-1 of the uncompressed chunk, lowercase hex.
  readonly offset: number;   // Offset in the destination file.
  readonly size:   number;   // Uncompressed size in bytes.
}

// Note that the order of chunks is significant. In particular, the download
// journal refers to them by their indices in this array. If we need to look
// at the chunks in file offset order, we do so on a copy of the array.
//
export interface depot_file
{
  readonly path:   file_path;
  readonly size:   number;
  readonly chunks: readonly depot_chunk[];
}

// The depot ID together with the manifest GID identifies the version of the
// depot that this manifest describes.
//
// We keep the directories separately since there may be directories in a
// depot that we wouldn't otherwise create in the process of downloading
// its files (for example, empty directories).
//
export interface depot_manifest
{
  readonly depot:       number;
  readonly gid:         string;
  readonly files:       readonly depot_file[];
  readonly directories: readonly directory_path[];
}

// The progress we have made downloading a particular version of a depot.
//
// Once a file is finished, there is little point in keeping a record of
// every chunk that went into it. So we keep just the path and size of such
// a file. For a file we are still downloading, we keep the indices of the
// chunks that we have finished writing.
//
// Note that the meaning of a chunk index is confined to the file in the
// manifest identified by depot and gid. In particular, we cannot carry
// over the indices to another version of the depot on the assumption that
// a file with the same name will have the same chunks in the same order.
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

// The version of the representation we keep on disk. This is independent
// of the version of the manifest format used by Steam.
//
// For now both the kept manifest and the journal use the same version.
// @@ At some point we may want to version the two independently, depending
//    on how the download implementation evolves.
//
const version = 1;

// The directory bit in Steam's EDepotFileFlag. Note that a directory entry
// can have other bits set in addition to this one.
//
const directory_flag = 64;

function
try_count (v: unknown): number | null
{
  // Most of the numbers we deal with here eventually participate in file
  // offset arithmetic. Some of them are used as array indices. In either
  // case we need to be able to represent the number exactly as a JavaScript
  // number.
  //
  // Note that zero is a perfectly reasonable value here (the size of an
  // empty file, for example). Any restrictions beyond this are imposed by
  // the caller.
  //
  return typeof v === "number" && Number.isSafeInteger (v) && v >= 0
    ? v
    : null;
}

// As above, but for a number represented as a decimal string.
//
function
try_decimal (v: unknown): number | null
{
  // Some of the fields in the manifest returned by steam-user originate
  // from 64-bit protobuf fields and come to us as strings.
  //
  // Before converting one of these to a number, establish that it is in
  // the decimal form we expect. Number() on its own is a little too
  // permissive for our purposes (an empty string, for example, would give
  // us zero).
  //
  if (typeof v !== "string" || !/^(0|[1-9][0-9]*)$/.test (v))
    return null;

  const n = Number (v);

  // The string may well represent a valid 64-bit integer that we cannot
  // represent exactly as a number. For the time being we cannot download
  // a file that requires us to deal with offsets of this magnitude anyway.
  //
  return Number.isSafeInteger (n) ? n : null;
}

function
try_gid (v: unknown): string | null
{
  // A manifest GID, on the other hand, never participates in arithmetic.
  // We only need to establish whether two of them identify the same
  // manifest and to use them in the names of the manifests we keep.
  //
  // So keep the GID in its decimal string form. This way we can deal with
  // the full range of GIDs without having to introduce bigint into the
  // representation (and then deal with it when writing the JSON).
  //
  // Note that we require the canonical decimal spelling so that there is
  // only one textual representation of any given GID.
  //
  return typeof v === "string" && /^(0|[1-9][0-9]*)$/.test (v) ? v : null;
}

function
try_sha1 (v: unknown): string | null
{
  // We expect steam-user to have already converted the chunk's SHA-1 to
  // lowercase hex by the time we get here. Keep it in this form so that
  // the same representation can be used in a kept manifest without any
  // further conversion.
  //
  return typeof v === "string" && /^[0-9a-f]{40}$/.test (v) ? v : null;
}

// Return true if we can write the chunks into a file of the specified
// size without any of the writes overlapping.
//
function
chunks_fit (size: number, cs: readonly depot_chunk[]): boolean
{
  // There is no requirement here for the chunks to come in the order in
  // which they appear in the file. It is considerably easier to check
  // whether they overlap if we look at them in offset order, though.
  //
  // Note that we must leave the original order alone since the journal
  // refers to these chunks by index. This applies equally to a manifest
  // we have just obtained from Steam and one we have read back from disk.
  //
  const sorted = [...cs].sort ((a, b) => a.offset - b.offset);

  // Keep track of the offset immediately following the preceding chunk.
  // Since we have sorted the chunks by their starting offsets, any chunk
  // starting before this offset would overlap the preceding one.
  //
  let end = 0;

  for (const c of sorted)
  {
    if (c.offset < end)
      return false;

    // Note that we allow the chunk to start some distance past the end of
    // the preceding one. We will have pre-sized the destination file before
    // writing any of its chunks and the part of the file in between will
    // remain zero-filled.
    //
    // @@ Do Steam manifests actually describe files with such gaps? It
    //    would be useful to establish this. For now we allow them since
    //    this is what the download implementation would produce anyway.
    //
    end = c.offset + c.size;
  }

  // Since the chunks don't overlap, the end of the last chunk is as far
  // into the file as any of the writes can take us.
  //
  // Note that we don't require this offset to coincide with the end of the
  // file. For the same reason as above, we can have a zero-filled region
  // following the last chunk. A file without any chunks is permitted here
  // as well.
  //
  return end <= size;
}

// Return the state name under which we keep the specified depot manifest.
//
export function
manifest_state (depot: number, gid: string): state_name
{
  // Include the GID in the name since we may still have progress referring
  // to this version of the depot by the time Steam offers us another one.
  // Keeping the manifest under its depot ID alone would mean that getting
  // the new manifest could render the old progress unusable.
  //
  // The caller is expected to supply an already valid depot ID and GID
  // (in particular, a GID in its decimal string form).
  //
  return `manifests/${String (depot)}_${gid}.json`;
}

// Return the manifest obtained from steam-user in the form used by the
// download implementation, and null if we cannot make use of it.
//
// Note that by the time we get here steam-user must have decrypted the
// file names in the manifest.
//
export function
try_parse_steam_manifest (v: unknown,
                          depot: number,
                          gid: string): depot_manifest | null
{
  // Make sure the manifest we got is actually the one we asked for before
  // spending any time on its contents. The rest of the download will
  // proceed on the assumption that the files came from this particular
  // version of the depot.
  //
  const m = try_plain (v);

  if (m === null || m["depot_id"] !== depot || m["gid_manifest"] !== gid)
    return null;

  // We are interested in a fairly small subset of what steam-user gives
  // us. For example, we don't need to know the compressed sizes of the
  // chunks to describe the files that we will eventually have on disk.
  //
  // So here and in try_steam_entry() we look for the fields that we need
  // and leave the rest alone. This is somewhat different from the case
  // of a kept manifest, the format of which we control in its entirety.
  //
  const entries = try_parse_array (m["files"], try_steam_entry);

  // Bail out if there was an entry we couldn't make sense of. Otherwise
  // we could end up downloading an incomplete depot and have no way of
  // telling from the resulting manifest that something was missing.
  //
  if (entries === null)
    return null;

  // Steam describes both files and directories as entries in the same
  // array. For the purposes of the download, it is more convenient to
  // have the directories separately. In particular, the entries that
  // describe directories have no file contents for us to download.
  //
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

// Decode an entry in the manifest returned by steam-user.
//
// Depending on the flags, the entry may describe a directory, in which
// case we have little use for anything other than its name.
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

  // Steam can apparently describe links in its manifests. For now we
  // don't have any provision for creating them as part of a depot
  // download.
  //
  // There is a somewhat unpleasant case here where we could interpret
  // the entry as an ordinary file and end up with an empty file at the
  // location where Steam expected us to create a link. So bail out as
  // soon as we see a non-empty link target.
  //
  // Note that steam-user may give us the linktarget field with no value
  // for an entry that has nothing to do with links.
  //
  // @@ If we ever need to support these, we will have to establish what
  //    Steam permits as the target of a link. In particular, whether it
  //    is expected to be confined to the directory being installed.
  //
  const link = f["linktarget"];

  if (link !== undefined && link !== null && link !== "")
    return null;

  // The names in these manifests use Windows directory separators. We
  // convert them to the form used throughout the rest of Xi before
  // passing them to the path decoders.
  //
  // This way the path we record in the journal for a downloaded file is
  // already in the same form as the path we will use to refer to that
  // file on subsequent invocations, irrespective of the host platform.
  //
  const name = f["filename"].replaceAll ("\\", "/");

  if ((f["flags"] & directory_flag) !== 0)
  {
    // In our representation a directory path has a trailing separator.
    // We have established from the flags that this is meant to be a
    // directory, so supply the separator before decoding the path.
    //
    // We can reuse the removal path decoder here since it already knows
    // about paths with trailing separators. Of course, we still need to
    // establish that what it returned is a directory path.
    //
    const d = try_parse_removal (`${name}/`);

    return d === null || !is_directory_path (d)
      ? null
      : {kind: "directory", directory: d};
  }

  // From here on we are dealing with a file. In addition to having a path
  // that we can use, we need to know how large to make the file before
  // we start writing the chunks into it.
  //
  // Note that steam-user gives us the size and the chunk offsets as
  // decimal strings. The original (uncompressed) size of a chunk is
  // already a number.
  //
  const path   = try_parse_file_path (name);
  const size   = try_decimal (f["size"]);
  const chunks = try_parse_array (f["chunks"], (c): depot_chunk | null =>
  {
    const o      = try_plain (c);
    const sha    = try_sha1 (o?.["sha"]);
    const offset = try_decimal (o?.["offset"]);
    const cb     = try_count (o?.["cb_original"]);

    // We are going to write the uncompressed chunk at the specified
    // offset in the destination file. In particular, the size we keep
    // here must be the number of bytes that the chunk will occupy in
    // that file.
    //
    // The compressed size is of no interest to this representation.
    // Whatever is involved in obtaining the uncompressed chunk is left
    // to the Steam implementation.
    //
    return sha === null || offset === null || cb === null
      ? null
      : {sha, offset, size: cb};
  });

  // At this point the individual fields may all be valid and we may
  // still have a file that we cannot construct. For example, two chunks
  // could purport to occupy the same part of the file.
  //
  // Establish here that the entire set of chunks fits into the declared
  // size of the file. The download implementation can then use the
  // offsets from the manifest without having to reestablish this for
  // every chunk that it writes.
  //
  return path === null || size === null || chunks === null ||
         !chunks_fit (size, chunks)
    ? null
    : {kind: "file", file: {path, size, chunks}};
}

// Decode the manifest we have previously kept for the specified depot and
// GID, returning null if we cannot use it.
//
export function
try_parse_kept_manifest (text: string,
                         depot: number,
                         gid: string): depot_manifest | null
{
  // We may be reading this file on the first invocation following an
  // interrupted installation. Treat a file containing incomplete JSON
  // in the same way as one whose contents don't conform to the format
  // we expect.
  //
  // In particular, there is no provision here for recovering individual
  // entries from a partially written manifest. It is up to the caller
  // to obtain the manifest again if we cannot decode this copy of it.
  //
  let v: unknown;

  try
  {
    v = JSON.parse (text);
  }
  catch
  {
    return null;
  }

  // In this case we know exactly what fields should be present in the
  // manifest since it was written by Xi.
  //
  // Note that we check the version even if the rest of the document
  // looks like something we could decode. A subsequent version of Xi
  // could assign a different meaning to some of these fields without
  // changing the shape of the document.
  //
  const o = try_plain (v);

  if (o === null ||
      !exact (o, ["version", "depot", "gid", "files", "directories"]) ||
      o["version"] !== version || o["depot"] !== depot || o["gid"] !== gid)
    return null;

  // The manifest we keep is already in the normalized form returned by
  // try_parse_steam_manifest(). So there is no need to repeat any of the
  // Steam-specific conversions here.
  //
  // We do, of course, need to reestablish the properties of this
  // representation before handing it to the download implementation.
  // The fact that we wrote the file at some point in the past tells us
  // little about what is currently in it.
  //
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

      // Unlike the original Steam manifest, the kept manifest already
      // has its offsets represented as numbers (having established that
      // they could be represented as such when we first obtained it).
      //
      // There is little point in accepting the decimal string form here
      // as well since we would never have written it in this form.
      //
      const sha    = try_sha1 (x["sha"]);
      const offset = try_count (x["offset"]);
      const cs     = try_count (x["size"]);

      return sha === null || offset === null || cs === null
        ? null
        : {sha, offset, size: cs};
    });

    // Note that this should establish the same relationship between
    // the file size and its chunks as try_steam_entry(). From the point
    // of view of the download implementation, it should make no
    // difference which of the two functions produced the manifest.
    //
    // @@ If we end up doing more validation of the relationship between
    //    the fields of a depot_file, we should probably factor that out
    //    along with chunks_fit().
    //
    return path === null || size === null || chunks === null ||
           !chunks_fit (size, chunks)
      ? null
      : {path, size, chunks};
  });

  // The directory names should already have their trailing separators.
  // Here we expect to get back a directory path from the decoder without
  // having to supply anything that was missing from the kept manifest.
  //
  const directories = try_parse_array (o["directories"], (d) =>
  {
    const p = try_parse_removal (d);

    return p !== null && is_directory_path (p) ? p : null;
  });

  // Note that we have established that the individual entries describe
  // files and directories we can represent. We haven't established that
  // they can all coexist in the destination directory. For example, two
  // entries could refer to the same path.
  //
  // Such checks belong with the code that establishes what is to be
  // installed, where we can take into account the contents of the other
  // depots.
  //
  // @@ Make sure the download implementation actually establishes this
  //    before it starts creating files (including paths that differ only
  //    in case on a case-insensitive filesystem).
  //
  return files === null || directories === null
    ? null
    : {depot, gid, files, directories};
}

export function
format_kept_manifest (m: depot_manifest): string
{
  // Keep the normalized representation of the manifest. This way we
  // won't need steam-user to interpret the manifest again when resuming
  // the download.
  //
  // Note that JSON.stringify() preserves the order of the chunks in
  // each array, which is what we need if the journal is going to refer
  // to these chunks across invocations.
  //
  // The actual writing of the state file is taken care of by the caller.
  //
  return JSON.stringify ({version, ...m}) + "\n";
}

// Decode the journal entry describing the download progress of a depot.
//
// Note that we don't have the corresponding manifest available here.
// There is only so much we can establish about the validity of the
// recorded progress without it.
//
function
try_progress (v: unknown): depot_progress | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["depot", "gid", "finished", "partial"]))
    return null;

  // We need both parts of the manifest's identity since there would be
  // little sense in interpreting the progress using whatever happens
  // to be the current manifest of this depot.
  //
  const depot    = try_count (o["depot"]);
  const gid      = try_gid (o["gid"]);
  const finished = try_parse_array (o["finished"], (e) =>
  {
    const f = try_plain (e);

    if (f === null || !exact (f, ["path", "size"]))
      return null;

    const path = try_parse_file_path (f["path"]);
    const size = try_count (f["size"]);

    // For a finished file, the journal only tells us where we expect
    // to find the file and how large it was supposed to be when we
    // finished downloading it.
    //
    // Of course, successfully decoding such an entry tells us nothing
    // about the current state of the file. It may have been removed
    // since we wrote the journal, for example. We leave establishing
    // whether the recorded progress is still usable to the download
    // implementation.
    //
    return path === null || size === null ? null : {path, size};
  });

  const partial = try_parse_array (o["partial"], (e) =>
  {
    const f = try_plain (e);

    if (f === null || !exact (f, ["path", "chunks"]))
      return null;

    const path   = try_parse_file_path (f["path"]);
    const chunks = try_parse_array (f["chunks"], try_count);

    // Recall that the numbers in this array are indices into the
    // corresponding file's chunk array in the manifest. We can establish
    // that they are suitable for use as indices here.
    //
    // Whether there actually is a chunk at each of these indices is
    // something we can only establish once we have found the manifest
    // and the file to which this entry refers.
    //
    return path === null || chunks === null ? null : {path, chunks};
  });

  // Note that there are a number of ways in which a journal entry
  // decoded successfully here could still be unusable. For example,
  // the same file could appear in both finished and partial.
  //
  // We leave reconciling the recorded progress with the manifest to the
  // caller. Presumably the caller will have to do much of this work
  // anyway in the process of establishing what remains to be downloaded.
  //
  // @@ Should we detect some of these inconsistencies here? For example,
  //    a repeated chunk index requires no knowledge of the manifest to
  //    detect. Whether it matters probably depends on how the caller
  //    accounts for the recovered progress.
  //
  return depot === null || gid === null || finished === null ||
         partial === null
    ? null
    : {depot, gid, finished, partial};
}

// Decode journal.json, returning null if we cannot make sense of its
// contents.
//
export function
try_parse_depot_journal (text: string): depot_progress[] | null
{
  // The journal may have been left behind by an interrupted download.
  // If it cannot be decoded in its entirety, we leave it to the caller
  // to decide how to proceed without the recorded progress.
  //
  // In particular, an unreadable journal doesn't imply that there are
  // no downloaded files in the installation directory.
  //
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

  // Decode all the depots before giving any of the recorded progress to
  // the caller. This way the caller gets either the entire journal in
  // a form it can work with or an indication that the journal could
  // not be read.
  //
  // Note that an empty array is a valid journal and is distinct from
  // the latter case.
  //
  return try_parse_array (o["depots"], try_progress);
}

export function
format_depot_journal (ds: readonly depot_progress[]): string
{
  // We write the entire journal each time. In particular, there is no
  // need for the reader to replay a sequence of changes to arrive at
  // the progress we had made by the time we last wrote it.
  //
  // Note that by the time a chunk appears in the persisted journal,
  // the corresponding write to the file must have taken place. The
  // code maintaining the journal is responsible for this relationship
  // between the two files.
  //
  // This function only produces the representation to be written. How
  // we replace the previous journal on disk is left to the caller.
  //
  return JSON.stringify ({version, depots: ds}) + "\n";
}
