import {
  bytes,
  entry,
  flag,
  list,
  long,
  number,
  steam_error,
  text,
} from "steam-session";

import {
  decrypt,
} from "./chunk";

import {
  codec,
} from "./message";

import type {
  fields,
} from "steam-session";

export interface manifest_chunk
{
  readonly sha:           string;
  readonly crc:           number;
  readonly offset:        string;
  readonly cb_original:   number;
  readonly cb_compressed: number;
}

export interface manifest_file
{
  readonly filename:     string;
  readonly size:         string;
  readonly flags:        number;
  readonly sha_filename: string;
  readonly sha_content:  string;
  readonly chunks:       readonly manifest_chunk[];
  readonly linktarget:   string;
}

export interface depot_manifest
{
  readonly depot_id:            number;
  readonly gid_manifest:        string;
  readonly creation_time:       number;
  readonly filenames_encrypted: boolean;
  readonly files:               readonly manifest_file[];
}

const payload_magic   = 0x71f617d0;
const metadata_magic  = 0x1f4812be;
const signature_magic = 0x1b81b817;
const end_magic       = 0x32c415ab;

function
hex (o: fields, k: string): string
{
  // The hashes in the protobuf representation of a manifest are byte
  // sequences. For our purposes it is somewhat more convenient to have
  // them in their hexadecimal representation.
  //
  // In particular, we will be using the chunk hashes to construct content
  // server URLs and will eventually have to turn them into strings
  // anyway. We may as well do this once in the process of constructing
  // our representation of the manifest.
  //
  return Buffer.from (bytes (o, k)).toString ("hex");
}

function
to_chunk (v: unknown): manifest_chunk
{
  const c = entry (v);

  // A chunk describes a portion of the original file. Among other
  // things, it tells us where this portion belongs in the file and how
  // much data we should end up with after downloading and decompressing
  // it.
  //
  // Note that there are two sizes associated with the chunk. The size
  // relevant to reconstructing the file is cb_original. The compressed
  // size gives us some indication of how much data we have to obtain
  // from Steam in order to reconstruct this portion of the file.
  //
  // The offset, unlike either of these sizes, pertains to the file as
  // a whole and is represented by a 64-bit integer in the manifest.
  // Keep it in its decimal representation so we don't lose any of its
  // precision going through a JavaScript number.
  //
  return {
    sha:           hex (c, "sha"),
    crc:           number (c, "crc"),
    offset:        long (c, "offset"),
    cb_original:   number (c, "cb_original"),
    cb_compressed: number (c, "cb_compressed"),
  };
}

function
to_file (v: unknown): manifest_file
{
  const f = entry (v);

  // What Steam calls a file mapping may describe something other than
  // an ordinary file for which we have to obtain chunks. In particular,
  // there may be entries corresponding to directories and symbolic
  // links.
  //
  // At this point we are only concerned with making the information
  // contained in the manifest available to the caller. It is up to the
  // code reconstructing the depot to figure out what has to be done
  // with the individual entries based on their flags.
  //
  // Note that the filename we get here may still be in its encrypted
  // representation. We haven't necessarily read the metadata telling
  // us whether filenames are encrypted, let alone obtained the depot
  // key necessary to decrypt them.
  //
  // There is no reason to resolve any of this as part of converting the
  // protobuf representation of the mapping.
  //
  return {
    filename:     text (f, "filename"),
    size:         long (f, "size"),
    flags:        number (f, "flags"),
    sha_filename: hex (f, "sha_filename"),
    sha_content:  hex (f, "sha_content"),
    chunks:       list (f, "chunks", to_chunk),
    linktarget:   text (f, "linktarget"),
  };
}

export function
parse_manifest (data: Uint8Array): depot_manifest
{
  // The manifest we get from Steam, once decompressed, consists of
  // several individually encoded protobuf messages with a small amount
  // of framing information around them.
  //
  // In particular, each section starts with a four-byte magic value
  // indicating which protobuf message we should expect to find in it,
  // followed by another four bytes giving us the size of that message.
  //
  // The end marker is a special case in that there is nothing associated
  // with it beyond the magic value itself.
  //
  // We are going to need to read these values at arbitrary offsets as
  // we make our way through the manifest. Construct a Buffer view over
  // the data we have been given, without making a copy of what could
  // potentially be a fairly large manifest.
  //
  const v = Buffer.from (data.buffer, data.byteOffset, data.byteLength);

  // There are two sections which, between them, should give us everything
  // necessary to describe the contents of a depot.
  //
  // The payload contains the individual file mappings along with their
  // chunks. The metadata describes which particular manifest we are
  // dealing with and how some of the information in the payload should
  // be interpreted.
  //
  // Since they are individually framed, there is little reason for us
  // to depend on them appearing in any particular order when parsing.
  // Keep track of what we have seen and put the two together at the end.
  //
  let files: manifest_file[] | null = null;
  let meta: fields | null           = null;

  for (let i = 0; i < v.length;)
  {
    // First figure out which section we are dealing with. We may have
    // made it far enough into an incomplete manifest to see the beginning
    // of another section without actually having enough data to read
    // its magic value.
    //
    if (i + 4 > v.length)
      throw new steam_error ("manifest: truncated");

    const m = v.readUInt32LE (i);
    i += 4;

    // Note that the end marker has no size associated with it. In
    // particular, trying to read the section size at this point would
    // have us looking for another four bytes where there may well be
    // none.
    //
    // @@ Perhaps we should stop parsing once we encounter this marker
    //    and check whether there is anything left after it. Currently
    //    we simply consume the marker and continue examining whatever
    //    remains of the buffer.
    //
    if (m === end_magic)
      continue;

    // For an ordinary section we still have to read its size before we
    // can establish where the corresponding protobuf message ends.
    //
    if (i + 4 > v.length)
      throw new steam_error ("manifest: truncated");

    const n = v.readUInt32LE (i);
    i += 4;

    // Make sure the entire message is present before attempting to
    // decode it.
    //
    // Note that subarray() would otherwise be quite happy to give us
    // whatever portion of the section happened to be available. We
    // would then be relying on the protobuf decoder to notice that
    // there was supposed to be more data, which it may not necessarily
    // be in a position to determine.
    //
    if (i + n > v.length)
      throw new steam_error ("manifest: truncated");

    // Give the protobuf decoder a view containing just the message
    // belonging to this section. The framing around it is something
    // specific to the manifest representation and is of no interest
    // to the decoder.
    //
    // We already know where the next section begins, so advance the
    // offset independently of what we do with the current section.
    //
    const s = v.subarray (i, i + n);
    i += n;

    switch (m)
    {
      case payload_magic:
        // The payload is where the actual description of the depot
        // contents resides. For each mapping we should get enough
        // information to establish where it belongs in the depot and,
        // in the case of an ordinary file, which chunks are needed to
        // reconstruct its contents.
        //
        // Convert the mappings as we decode them so that the rest of
        // the client doesn't have to concern itself with the protobuf
        // representation of the individual fields.
        //
        files = list (codec.decode ("ContentManifestPayload", s),
                      "mappings",
                      to_file);
        break;

      case metadata_magic:
        meta = codec.decode ("ContentManifestMetadata", s);
        break;

      case signature_magic:
        // We know how much of the manifest belongs to the signature
        // section and have already advanced past it.
        //
        // We don't currently make use of the signature. Note that
        // successfully parsing a manifest in this fashion says nothing
        // about the authenticity of its contents.
        //
        // @@ Perhaps we should eventually verify the manifest signature
        //    before handing its contents to the code performing the
        //    installation.
        //
        break;

      default:
        // We could presumably skip this section since we know its
        // boundaries. What we don't know is whether it contains some
        // information we would have needed in order to correctly
        // interpret the sections we do recognize.
        //
        throw new steam_error ("manifest: unknown section");
    }
  }

  // By now we should have seen both the payload and the metadata. An
  // empty file list would be a perfectly usable result as far as the
  // parser is concerned. There is a difference, though, between a
  // payload describing no files and us never having seen a payload
  // section in the first place.
  //
  // @@ We currently accept a manifest without an end marker and allow
  //    repeated payload or metadata sections, retaining the last one
  //    in each case. Check what restrictions the actual manifest format
  //    places on this.
  //
  if (files === null || meta === null)
    throw new steam_error ("manifest: incomplete");

  // The metadata gives us the identity of the manifest as it was
  // supplied by Steam.
  //
  // Note that whether the filenames are actually usable at this point
  // depends on the flag in the metadata. We deliberately leave the
  // decryption as a separate operation since obtaining the depot key
  // may involve going back to Steam.
  //
  return {
    depot_id:            number (meta, "depot_id"),
    gid_manifest:        long (meta, "gid_manifest"),
    creation_time:       number (meta, "creation_time"),
    filenames_encrypted: flag (meta, "filenames_encrypted"),
    files,
  };
}

export function
decrypt_filenames (m: depot_manifest, key: Uint8Array): depot_manifest
{
  // Steam may give us a manifest whose contents are usable in almost
  // every respect except that we don't know the names of the files
  // described by its mappings.
  //
  // We can consequently do most of the work of interpreting a manifest
  // without having the depot key. It is only when we want to make use
  // of the file mappings in reconstructing the depot that we have to
  // recover their original names.
  //
  // Note that some manifests already have their filenames in plaintext,
  // in which case there is nothing for us to do here.
  //
  if (!m.filenames_encrypted)
    return m;

  // We are only changing our representation of the manifest, not the
  // manifest itself as supplied by Steam. The contents of the mappings,
  // including the hashes and the information describing their chunks,
  // should remain as we originally obtained them.
  //
  // Construct another manifest with the decrypted names so that anyone
  // retaining the original representation can continue to make use of
  // it. This has the added benefit that if we fail part of the way
  // through decrypting the names, we still have the original manifest
  // in its entirety.
  //
  return {
    ...m,
    filenames_encrypted: false,
    files: m.files.map ((f) =>
    {
      // Since the filename field is a string in the protobuf message,
      // Steam represents its encrypted contents using base64.
      //
      // Recover the actual ciphertext first, at which point we can use
      // the same decryption scheme as the one used for depot chunks.
      // The result should be the original byte representation of the
      // filename.
      //
      const d = Buffer.from (decrypt (Buffer.from (f.filename, "base64"),
                                      key));

      // There may be a terminating zero in the decrypted filename.
      // Account for it here since, unlike the code that originally
      // produced the name, JavaScript can quite happily represent a
      // string containing zero characters.
      //
      // If there is no terminating zero, assume that the entire
      // decrypted byte sequence constitutes the filename.
      //
      const e = d.indexOf (0);

      // @@ We currently only decrypt the filename field. Check how
      //    Steam represents link targets in manifests with encrypted
      //    filenames and whether they require similar treatment.
      //
      return {...f,
              filename: d.toString ("utf8", 0, e === -1 ? d.length : e)};
    }),
  };
}
