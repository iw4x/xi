import {
  createDecipheriv,
  createHash,
} from "node:crypto";

import {
  crc32,
  inflateRawSync,
} from "node:zlib";

import worker from "lzma/src/lzma_worker.js";

import {
  steam_error,
} from "steam-session";

import {
  ZSTDDecoder,
} from "zstddec";

export function
decrypt (data: Uint8Array, key: Uint8Array): Uint8Array
{
  // The somewhat unusual part of the encryption scheme used by Steam is
  // that the IV itself is encrypted. What we get from Steam starts with
  // a single AES block containing the encrypted IV followed by however
  // many blocks it took to encrypt the actual data.
  //
  // So even in the case of an empty plaintext we would expect two blocks
  // here (one for the IV and one for the padding).
  //
  if (data.length < 32 || data.length % 16 !== 0)
    throw new steam_error ("malformed encrypted data");

  // First recover the IV. For this Steam uses ECB with the same key as
  // the one used to encrypt the data.
  //
  // Note that the IV can contain pretty much any sequence of 16 bytes
  // and, in particular, one that happens to look like valid padding.
  // Since we know exactly how much data went into encrypting the IV, we
  // can tell the decipher to give us back the entire block.
  //
  const e = createDecipheriv ("aes-256-ecb", key, null);
  e.setAutoPadding (false);
  const iv = Buffer.concat ([e.update (data.subarray (0, 16)), e.final ()]);

  // We can now do the actual decryption. This time we let the decipher
  // deal with the padding since we have no a priori knowledge of how
  // much data there was before encryption.
  //
  // Incidentally, even though we are giving update() the entire ciphertext
  // in one go, it may still keep some of it until final() is called (it
  // has to decide how much of the last block belongs to the padding).
  //
  const c = createDecipheriv ("aes-256-cbc", key, iv);
  return Buffer.concat ([c.update (data.subarray (16)), c.final ()]);
}

function
starts (v: Buffer, s: string): boolean
{
  // For convenience, we spell the format signatures below as strings
  // (some of them contain what would otherwise be control characters).
  //
  // Use Latin-1 so that we get a character for every byte we look at,
  // regardless of what happens to be in the buffer.
  //
  return v.length >= s.length && v.toString ("latin1", 0, s.length) === s;
}

function
check (r: Uint8Array, size: number, crc: number, what: string): Uint8Array
{
  // As it happens, all the compression formats we currently deal with
  // give us both the original size of the data and its CRC32. So we can
  // do essentially the same verification irrespective of how we arrived
  // at the uncompressed data.
  //
  // Do the size check first since this may save us going over what could
  // potentially be a fair amount of data.
  //
  if (r.length !== size)
    throw new steam_error (`${what}: unexpected size`);

  if (crc32 (r) !== crc)
    throw new steam_error (`${what}: checksum mismatch`);

  return r;
}

function
lzma (data: Uint8Array): Promise<Uint8Array>
{
  // There are a couple of peculiarities in the interface of the LZMA
  // implementation we use that we would rather deal with here.
  //
  // For one, it takes a callback to which it passes what it managed to
  // decompress along with a possible error. More interestingly, the type
  // of the result depends on what the library makes of the decompressed
  // data (see below).
  //
  return new Promise ((resolve, reject) =>
  {
    worker.LZMA_WORKER.decompress (data, (result, error) =>
    {
      if (error !== null && error !== undefined)
        reject (new steam_error ("vzip: lzma failed"));

      // One of the things we may get back is an ordinary JavaScript array
      // with what the library treats as signed bytes. For example, a byte
      // with all its bits set may come back as -1.
      //
      // Since we are interested in the actual bytes, take the low eight
      // bits of each value when constructing the typed array.
      //
      else if (Array.isArray (result))
        resolve (Uint8Array.from (result, (x: unknown) => Number (x) & 0xff));

      else if (result instanceof Uint8Array)
        resolve (result);

      // Somewhat inconveniently for us, the library may decide that the
      // decompressed data is text and give us a string. This can happen,
      // for example, with a chunk belonging to a text file.
      //
      // As far as we are concerned, the chunk is still the same sequence
      // of bytes that went into the compressor. So we have to undo the
      // conversion that the library has done on our behalf.
      //
      // @@ Is there a way to tell the library to always give us bytes?
      //    At the very least, if we fail to reproduce the original byte
      //    sequence here, we should get a checksum mismatch further down.
      //
      else if (typeof result === "string")
        resolve (Buffer.from (result, "utf8"));

      else
        reject (new steam_error ("vzip: lzma failed"));
    });
  });
}

async function
vzip (v: Buffer): Promise<Uint8Array>
{
  // What Steam calls VZip is essentially LZMA with some rearrangement
  // of the information that would normally be found in the LZMA header.
  // In particular, we have the following layout (starting immediately
  // after decryption):
  //
  //   7 bytes   VZip header
  //   5 bytes   LZMA properties
  //   n bytes   Compressed data
  //   4 bytes   CRC32 of the original data
  //   4 bytes   Size of the original data
  //   2 bytes   "zv"
  //
  // Since there is nothing in between the properties and the trailer
  // that we need to interpret ourselves, all we really need to establish
  // at this point is that there is enough data to account for the fixed
  // parts of this layout and that we find the expected signature at the
  // other end.
  //
  if (v.length < 7 + 5 + 10 || v.toString ("latin1", v.length - 2) !== "zv")
    throw new steam_error ("vzip: malformed");

  const props = v.subarray (7, 12);
  const data  = v.subarray (12, v.length - 10);
  const crc   = v.readUInt32LE (v.length - 10);
  const size  = v.readUInt32LE (v.length - 6);

  // There is a slight impedance mismatch between what we get from Steam
  // and what the LZMA library expects to see. The latter expects an
  // LZMA-alone stream which has the following layout:
  //
  //   5 bytes   LZMA properties
  //   8 bytes   Uncompressed size
  //   n bytes   Compressed data
  //
  // We already have the properties and the compressed data in a form
  // suitable for passing to the library. It's the middle part that we
  // have to manufacture ourselves.
  //
  // Since Steam gives us the size as a 32-bit value, we can get away
  // with writing just the low four bytes into a zero-initialized
  // eight-byte buffer. The high four bytes are necessarily zero for
  // anything representable by the VZip format.
  //
  const n = Buffer.alloc (8);
  n.writeUInt32LE (size, 0);

  // The resulting buffer should now look to the LZMA implementation as
  // if it came from an ordinary LZMA compressor.
  //
  // Note that the LZMA-alone representation has no provision for the
  // CRC32 that Steam gives us in the trailer. We keep it around and do
  // the verification ourselves once the decompression is complete.
  //
  return check (await lzma (Buffer.concat ([props, n, data])),
                size,
                crc,
                "vzip");
}

let zstd: ZSTDDecoder | null = null;

async function
zstandard (v: Buffer): Promise<Uint8Array>
{
  // The Zstandard variant of the Steam compression format follows more
  // or less the same scheme as VZip, albeit with a slightly different
  // header and trailer.
  //
  // Here we have eight bytes preceding the compressed frame and fifteen
  // bytes following it. As with VZip, we find a signature at both ends
  // of the chunk (the one at the beginning has already been checked by
  // our caller).
  //
  if (v.length < 8 + 15 || v.toString ("latin1", v.length - 3) !== "zsv")
    throw new steam_error ("zstd: malformed");

  // Things are a bit simpler here since the part between the header and
  // the trailer is already a Zstandard frame in a form that our decoder
  // can consume.
  //
  // Extract the size and CRC32 from the trailer. There are another four
  // bytes between the size and the trailing signature which we currently
  // have no use for.
  //
  // @@ Figure out what these four bytes represent.
  //
  const data = v.subarray (8, v.length - 15);
  const crc  = v.readUInt32LE (v.length - 15);
  const size = v.readUInt32LE (v.length - 11);

  // We are likely going to end up here a fair number of times over the
  // course of downloading a depot. Since initializing the decoder involves
  // instantiating a WebAssembly module, it makes sense to keep it around
  // once we have gone through the trouble of doing so.
  //
  // We postpone this until we actually see a Zstandard chunk since there
  // may well be none in the depots we are downloading.
  //
  if (zstd === null)
  {
    // Note that there is a period of time here during which another
    // invocation of this function could find zstd still null and go
    // through the same initialization.
    //
    // The important bit as far as correctness is concerned is that we
    // only publish a decoder that has been fully initialized.
    //
    // @@ Perhaps we should keep the promise around so that the other
    //    invocations can wait for the same initialization. For now the
    //    worst that can happen in this respect is that we do some extra
    //    work.
    //
    const d = new ZSTDDecoder ();
    await d.init ();
    zstd = d;
  }

  // The decoder accepts the expected size of the uncompressed data for
  // use when allocating the output buffer. Since we happen to have this
  // information in the wrapper, we can supply it directly.
  //
  return check (zstd.decode (data, size), size, crc, "zstd");
}

function
zip (v: Buffer): Uint8Array
{
  // ZIP is a somewhat more involved format than the other two we deal
  // with above, most of which we have no reason to concern ourselves
  // with here.
  //
  // In particular, we already know which file these bytes belong to and
  // where in that file they are supposed to go (this information comes
  // from the depot manifest). So what we are really interested in is
  // getting at the contents of the first ZIP entry.
  //
  // We can do this using just its local file header, the fixed part of
  // which is 30 bytes long.
  //
  if (v.length < 30)
    throw new steam_error ("zip: malformed");

  // There are two sizes of interest here. The compressed size tells us
  // how much of the ZIP data belongs to the entry. The uncompressed size
  // tells us how much data we should end up with after processing it.
  //
  // Note that the compressed data does not necessarily start immediately
  // after the fixed part of the local file header. There may be a file
  // name and some extra fields in between, the lengths of which are
  // conveniently stored as the last two values in the fixed part.
  //
  // We assume that Steam fills in the sizes and the CRC32 when producing
  // the local file header. ZIP has a provision for supplying these values
  // after the compressed data, a case we currently don't handle.
  //
  // @@ Do we know if Steam ever produces ZIP chunks with the data
  //    descriptor flag set?
  //
  const method = v.readUInt16LE (8);
  const crc    = v.readUInt32LE (14);
  const csize  = v.readUInt32LE (18);
  const size   = v.readUInt32LE (22);
  const start  = 30 + v.readUInt16LE (26) + v.readUInt16LE (28);

  // At this point both the start of the data and how much of it we want
  // to take are derived entirely from values in the ZIP header.
  //
  // Note that subarray() is quite happy to give us a shorter view if the
  // requested end is past the end of the buffer. We would like to catch
  // such a discrepancy here, where we still know that it has to do with
  // the ZIP entry's layout.
  //
  if (start + csize > v.length)
    throw new steam_error ("zip: malformed");

  const data = v.subarray (start, start + csize);

  switch (method)
  {
    // It is quite possible for the ZIP entry to contain the original
    // data verbatim (presumably there was little to be gained from
    // compressing it). We can use the view we have just constructed as
    // the result in this case.
    //
    case 0:
      return check (data, size, crc, "zip");

    // One thing to keep in mind here is that what ZIP puts in the entry
    // is the DEFLATE stream itself. The surrounding ZIP representation
    // carries the information that would otherwise be supplied by a
    // zlib wrapper.
    //
    // In particular, feeding this data to inflateSync() would have it
    // looking for a zlib header where the DEFLATE data actually starts.
    //
    case 8:
      return check (inflateRawSync (data), size, crc, "zip");

    default:
      throw new steam_error (`zip: unsupported method ${String (method)}`);
  }
}

export async function
decompress (data: Uint8Array): Promise<Uint8Array>
{
  // Most of what we do below involves reading integers at various offsets
  // in the data, which is somewhat more convenient to do with Buffer.
  //
  // Since the chunk we have been given may already be a view into a
  // larger allocation, we have to be a little careful when constructing
  // another view over it. Using just data.buffer would potentially give
  // us back more data than we started with.
  //
  const v = Buffer.from (data.buffer, data.byteOffset, data.byteLength);

  // As far as the decompression is concerned, there is nothing particularly
  // interesting about the depot a chunk came from. Everything we need to
  // know about how the chunk was compressed is contained in the decrypted
  // data itself.
  //
  // Conveniently, the formats Steam currently uses have distinct signatures
  // at the beginning, so there is no guessing involved here. We leave it
  // to the corresponding implementation to establish that the rest of the
  // data is consistent with the format we identified.
  //
  if (starts (v, "VSZa"))
    return zstandard (v);

  if (starts (v, "VZa"))
    return vzip (v);

  if (starts (v, "PK\x03\x04"))
    return zip (v);

  throw new steam_error ("unknown compression");
}

export function
sha1_hex (data: Uint8Array): string
{
  // Steam identifies chunks using SHA-1 digests of their original contents.
  // We represent these as hexadecimal strings, which gives us a convenient
  // representation of the chunk's identity outside of the manifest itself.
  //
  return createHash ("sha1").update (data).digest ("hex");
}
