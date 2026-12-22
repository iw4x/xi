import {
  steam_error,
} from "steam-session";

export type kv_value = string | number | bigint | kv_object;

export interface kv_object
{
  readonly [k: string]: kv_value;
}

const kv_none    = 0;
const kv_string  = 1;
const kv_int32   = 2;
const kv_float32 = 3;
const kv_pointer = 4;
const kv_color   = 6;
const kv_uint64  = 7;
const kv_end     = 8;
const kv_int64   = 10;
const kv_end_alt = 11;

function
malformed (): steam_error
{
  return new steam_error ("malformed binary keyvalues");
}

export function
parse_keyvalues (b: Uint8Array): kv_object
{
  // The binary KeyValues representation that we get from Steam (for
  // example, in the product information response) is essentially a
  // sequence of typed, named values. A value may itself consist of
  // another such sequence, giving us a potentially nested collection
  // of objects.
  //
  // There is no size associated with an object in this representation.
  // We have to interpret its contents in order to figure out where the
  // object ends and, consequently, where to resume reading the object
  // that contains it.
  //
  // So keep a single offset into the original buffer which the various
  // bits of the parser below will advance as they consume data.
  //
  // Note that b may itself be a view into a larger message buffer.
  // Construct our Buffer view so that its offsets (including the end
  // of the data) are relative to the KeyValues document we were given.
  //
  const v = Buffer.from (b.buffer, b.byteOffset, b.byteLength);
  let   i = 0;

  const need = (n: number): void =>
  {
    // We are going to be reading a fair number of fixed-size values
    // from arbitrary offsets in the buffer. Since their positions are
    // determined by interpreting the preceding data, we cannot assume
    // there will actually be enough data left to read the next value.
    //
    // Check this before attempting the read so that running out of data
    // is reported as a malformed KeyValues document.
    //
    if (i + n > v.length)
      throw malformed ();
  };

  const read_string = (): string =>
  {
    // Both the names and the string values in the binary representation
    // are zero-terminated. There is no length preceding the string, so
    // we have to look for the terminating zero ourselves to figure out
    // where the next part of the document starts.
    //
    // If we make it to the end of the buffer without finding one, there
    // isn't much hope of interpreting anything further.
    //
    const e = v.indexOf (0, i);

    if (e === -1)
      throw malformed ();

    // Advance past the terminating zero since it belongs to the string
    // representation. Whatever follows it will be interpreted according
    // to what we were reading the string for in the first place.
    //
    // @@ We currently allow the UTF-8 conversion to substitute invalid
    //    byte sequences. Perhaps we should treat such sequences as
    //    malformed, at least in the names of entries.
    //
    const s = v.toString ("utf8", i, e);
    i = e + 1;
    return s;
  };

  const read_object = (depth: number): kv_object =>
  {
    // There is relatively little data necessary to represent another
    // level of nesting in the binary format. So it would be quite easy
    // to produce a document that causes us to go through a considerable
    // number of recursive calls without having read much of anything.
    //
    // As far as the product information we are interested in is
    // concerned, a nesting depth of 64 should be more than sufficient.
    // Put a limit on it so we don't end up exhausting the JavaScript
    // call stack dealing with an unfortunate document.
    //
    if (depth > 64)
      throw malformed ();

    // For our purposes it is quite convenient to represent each level
    // of the document as a JavaScript object with the KeyValues names
    // as its property names.
    //
    // One thing we lose in doing this is the ability to represent
    // several entries with the same name in the same object. Currently
    // we will end up with the last of these entries.
    //
    // @@ We should probably use an object with no prototype here since
    //    the property names come from the document. In particular,
    //    assigning to "__proto__" below can have rather different
    //    semantics from assigning an ordinary property.
    //
    const r: Record<string, kv_value> = {};

    for (;;)
    {
      // Each entry starts with a byte indicating the type of what
      // follows. This is normally followed by the name of the entry
      // and then the representation of its value.
      //
      // The exception is the marker used to indicate that there are
      // no more entries in the current object. It has neither a name
      // nor an associated value.
      //
      need (1);
      const t = v.readUInt8 (i);
      i += 1;

      // There appear to be two variants of the end-of-object marker
      // in use. As far as our interpretation of the document goes,
      // both have the same effect.
      //
      // Note that we have already advanced past the marker by the time
      // we return. If we were reading a nested object, the offset will
      // now be positioned at the next entry in its containing object.
      //
      if (t === kv_end || t === kv_end_alt)
        return r;

      const k = read_string ();

      switch (t)
      {
        case kv_none:
          // Somewhat confusingly, what is called TYPE_NONE in the
          // KeyValues implementation corresponds to a node which
          // contains other entries.
          //
          // There is no scalar value associated with this entry.
          // Instead, what follows its name is another sequence of
          // KeyValues entries terminated in exactly the same fashion
          // as the one we are currently reading.
          //
          // Since read_object() operates on the same offset, we can
          // simply resume reading entries here once it returns.
          //
          r[k] = read_object (depth + 1);
          break;

        case kv_string:
          r[k] = read_string ();
          break;

        case kv_int32:
        case kv_pointer:
        case kv_color:
          // All three of these occupy four bytes in the binary
          // representation we deal with.
          //
          // We currently have no particular use for the distinction
          // between an integer and, say, a value which originally
          // represented a pointer in the process that serialized the
          // document. Read them all as 32-bit integers for now.
          //
          // @@ If we ever need to make use of colors, we will probably
          //    want to retain their type information so we can recover
          //    the individual components without having to infer their
          //    meaning from the name of the entry.
          //
          need (4);
          r[k] = v.readInt32LE (i);
          i += 4;
          break;

        case kv_float32:
          // We can represent a single-precision floating-point value
          // as a JavaScript number without losing any of its precision.
          //
          need (4);
          r[k] = v.readFloatLE (i);
          i += 4;
          break;

        case kv_uint64:
          // Unlike the smaller integer types, there are values of
          // these 64-bit types that we cannot represent exactly using
          // a JavaScript number.
          //
          // Since we have no way of knowing what significance the
          // individual bits of a value may have to the caller, retain
          // the full integer representation.
          //
          need (8);
          r[k] = v.readBigUInt64LE (i);
          i += 8;
          break;

        case kv_int64:
          need (8);
          r[k] = v.readBigInt64LE (i);
          i += 8;
          break;

        default:
          // We could conceivably encounter a KeyValues type that is
          // valid but for which we haven't implemented the reading
          // code yet.
          //
          // The trouble with trying to skip such a value is that we
          // don't know how many bytes its representation occupies.
          // Consequently, we don't know where the next entry starts.
          //
          // Bail out at this point since any further interpretation
          // of the document would be based on a guess.
          //
          throw malformed ();
      }
    }
  };

  // The document itself can be treated as an outermost, unnamed object.
  // Reading it will recursively consume everything belonging to its
  // constituent entries up to its terminating marker.
  //
  // @@ We currently don't check if there is anything left in the buffer
  //    after reading the outermost object. Check what Steam actually
  //    puts at the end of the product information buffers before making
  //    this check stricter.
  //
  return read_object (0);
}

export function
kv_numbers (o: kv_object | undefined, k: string): number[]
{
  // KeyValues has no separate representation for an array. The way
  // Steam represents what is effectively an array in the product
  // information is by using an object whose entries have sequential
  // numbers for their names.
  //
  // For example, a package containing two depots could have something
  // along the following lines in its product information:
  //
  //   "depotids"
  //   {
  //     "0" "10191"
  //     "1" "10192"
  //   }
  //
  // In the binary representation we are dealing with, the depot IDs
  // themselves are represented as integer values.
  //
  const v = o?.[k];

  // There may simply be no entry corresponding to the particular set
  // of IDs we are interested in. For example, there is nothing
  // particularly unusual about a package having no app IDs associated
  // with it.
  //
  if (v === undefined)
    return [];

  // If there is such an entry, we expect it to have the object
  // representation described above. A scalar value here is something
  // we don't currently know how to interpret.
  //
  if (typeof v !== "object")
    throw malformed ();

  // The property names represent positions within the original
  // collection, so interpret them numerically when determining the
  // order of the values. In particular, "10" should come after "2".
  //
  // We are ultimately only interested in the values themselves. Once
  // we have established their order, discard the names and make sure
  // the values are of the expected type.
  //
  // @@ We currently make no attempt to establish that the names are
  //    actually sequential integers. For the ownership queries that
  //    make use of this function, the order and presence of gaps are
  //    of little consequence. Perhaps we should still reject names
  //    that cannot be interpreted as indices.
  //
  return Object.entries (v)
    .toSorted (([x], [y]) => Number (x) - Number (y))
    .map (([, n]) =>
    {
      if (typeof n !== "number")
        throw malformed ();

      return n;
    });
}
