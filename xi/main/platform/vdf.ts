// Valve's binary key-values format, in which Steam keeps the library's
// non-Steam games (shortcuts.vdf).
//
// An object consists of a sequence of entries followed by a byte with the
// value 0x08. Each entry starts with a byte identifying the type of its
// value, followed by the NUL-terminated key and then the value itself.
// In the case of an object (0x00), what follows is another such sequence,
// complete with its own terminating byte. A string (0x01) is another
// NUL-terminated string and an integer (0x02) occupies four bytes in the
// little-endian byte order.
//
// Note that there is no special provision for the document itself in this
// format. We can think of it as an object whose type and key are implied,
// which is why reading and writing it amounts to reading and writing an
// object.
//
// There are other types in this format (a 64-bit integer, for example)
// that so far we haven't come across in shortcuts.vdf. If we do encounter
// one, then we fail to parse the document. Keep in mind that the document
// belongs to Steam and most of what is in it has nothing to do with Xi.
// We should only modify it if we can account for everything that was there
// to begin with.
//
// To this end, the caller serializes the result of parsing and compares it
// byte for byte to the original document before making any changes to it.
// This is in part why some of the things below that might otherwise seem
// immaterial (such as the order of the keys) need to be preserved.
//
const type_object = 0x00;
const type_string = 0x01;
const type_int32  = 0x02;
const end         = 0x08;

export type vdf_value = string | number | vdf_object;

export class vdf_object
{
  // Keep the entries in the order in which they occur in the document.
  // In particular, updating the value of an existing entry should have
  // no effect on its position relative to the other entries.
  //
  // We could probably use a Map here. There is little to be gained from
  // making the lookup more efficient, though, seeing that an individual
  // shortcut has relatively few keys and we normally only have to go
  // through the document a handful of times.
  //
  readonly #entries: [string, vdf_value][] = [];

  keys (): string[]
  {
    // Return a separate array so that the caller can rearrange the keys
    // without inadvertently rearranging the contents of the object.
    // The order in which we return them is the document order (see
    // write_object() below).
    //
    return this.#entries.map (([k]) => k);
  }

  get (key: string): vdf_value | undefined
  {
    // Compare the keys as they are spelled in the document. There may
    // well be some latitude in how Steam interprets the spelling of
    // certain keys, but that is something for the caller that knows
    // what a particular key means to deal with.
    //
    return this.#entries.find (([k]) => k === key)?.[1];
  }

  string (key: string): string | null
  {
    // From the caller's point of view there is usually little difference
    // between an entry that is missing and one whose value is of a type
    // that we don't expect for this key. In both cases there is no string
    // value that we can use.
    //
    // Note that an empty string is a perfectly good value here (Steam
    // may have an entry for something that hasn't been specified).
    //
    const v = this.get (key);
    return typeof v === "string" ? v : null;
  }

  number (key: string): number | null
  {
    // We could conceivably have a string containing the textual
    // representation of an integer. The type of such an entry in the
    // document is still that of a string and we leave it as such.
    //
    // Note that the number, if present, has already been checked to be
    // representable as a signed 32-bit integer by set().
    //
    const v = this.get (key);
    return typeof v === "number" ? v : null;
  }

  object (key: string): vdf_object | null
  {
    // Return the object as it exists in the document. This is what allows
    // the caller to modify an individual shortcut without having to
    // assemble it again and put it back into its containing object.
    //
    const v = this.get (key);
    return v instanceof vdf_object ? v : null;
  }

  // Set the value of an entry, adding the entry at the end of the object
  // if there is none with this key.
  //
  set (key: string, v: vdf_value): void
  {
    // While JavaScript has a single number type for both integers and
    // floating-point numbers, the integer type that we support in this
    // format is a signed 32-bit integer.
    //
    // The bitwise operation converts the number to such an integer and
    // we can use the result to see whether anything would be lost in
    // the conversion. In particular, this takes care of the case where
    // the number is within the range but has a fractional part.
    //
    // Note that some of Steam's integers (the application id comes to
    // mind) are more naturally thought of as unsigned. It is up to the
    // caller to express such a value as the corresponding signed
    // integer if its high bit is set. The four bytes that we end up
    // writing to the document will be the same.
    //
    // Do this check here, where the value is introduced into the object,
    // so that every number in an object can subsequently be serialized
    // without losing any of its bits.
    //
    if (typeof v === "number" && (v | 0) !== v)
      throw new RangeError (`${String (v)} isn't a 32-bit integer`);

    // If the entry is already there, change just its value. Removing it
    // and appending another entry with the same key would have the same
    // effect as far as looking up the value is concerned, but would
    // change an unrelated aspect of the document.
    //
    const e = this.#entries.find (([k]) => k === key);

    if (e !== undefined)
      e[1] = v;
    else
      this.#entries.push ([key, v]);
  }

  remove (key: string): void
  {
    // There is nothing to do if the key is already absent. This is
    // useful when undoing something Xi may have added to the library
    // since the user could have removed it in Steam in the meantime.
    //
    // Note that splicing out the entry preserves the relative order
    // of everything that remains in the object.
    //
    const i = this.#entries.findIndex (([k]) => k === key);

    if (i !== -1)
      this.#entries.splice (i, 1);
  }

  serialize (): Uint8Array
  {
    // We don't know the size of the resulting document at this point.
    // In particular, the size of a string in the document is that of
    // its UTF-8 representation, which need not correspond to the length
    // of the JavaScript string.
    //
    // Accumulate the pieces of the document as we go through the object
    // and join them once we have all of them. This saves us from having
    // to visit the object twice, with the first visit doing essentially
    // the same work as the second just to establish how much memory
    // we need.
    //
    const out: Uint8Array[] = [];
    write_object (this, out);
    return Buffer.concat (out);
  }
}

// Parse a complete binary key-values document. Throw if we cannot account
// for its entire contents.
//
export function
parse_vdf (b: Uint8Array): vdf_object
{
  // All the functions involved in reading the document work with the
  // same cursor. When one of them returns, the cursor is positioned
  // immediately after whatever that function was responsible for reading.
  //
  // This is particularly convenient for reading nested objects since
  // we don't know in advance how many bytes such an object will occupy.
  //
  const c = {b, p: 0};
  const o = read_object (c);

  // At this point we have seen the byte that terminates the outermost
  // object and consumed it. There should be nothing left in the document.
  //
  // Note that accepting some more data here would mean that this data
  // disappears when we serialize the object. It could be something
  // meaningful that a newer version of Steam started putting at the
  // end of the file.
  //
  if (c.p !== b.length)
    throw new Error ("data after the key-values document");

  return o;
}

// The position is that of the next byte to be read. It can be equal to the
// size of the document, in which case there is nothing left to read.
//
// It is the responsibility of each function advancing the position to make
// sure that there is enough data left for whatever it is about to read.
//
interface cursor
{
  readonly b: Uint8Array;
  p:          number;
}

function
read_byte (c: cursor): number
{
  // Reaching the end of the buffer is only acceptable once we have
  // finished reading the outermost object. If we are here asking for
  // another byte, then there must be one.
  //
  // In particular, the absence of another byte cannot serve as an
  // implicit end of an object. An object with no entries still occupies
  // one byte in the document (its terminator).
  //
  const v = c.b[c.p];

  if (v === undefined)
    throw new Error ("key-values document cut short");

  c.p++;
  return v;
}

function
read_cstring (c: cursor): string
{
  // Both the keys and the string values are terminated by a zero byte.
  // Look for it starting at the current position since the string can
  // be anywhere in the document.
  //
  // Note that finding it at the current position is fine and amounts
  // to reading an empty string. What we cannot make sense of is a
  // string for which there is no terminating byte in the remainder
  // of the document.
  //
  const i = c.b.indexOf (0, c.p);

  if (i === -1)
    throw new Error ("key-values document cut short");

  // The offsets above are byte offsets. Decode just the part of the
  // buffer that makes up the string, excluding its terminating byte.
  //
  // Note that Buffer's UTF-8 decoder substitutes the replacement
  // character for an invalid sequence of bytes. Such a string will
  // serialize differently from how it occurred in the document and
  // the caller's round-trip check will fail.
  //
  // @@ Perhaps we should use a strict UTF-8 decoder here and fail
  //    to parse the document in this case? For the time being the
  //    round-trip check affords us the same protection when modifying
  //    the library.
  //
  const s = Buffer.from (c.b.subarray (c.p, i)).toString ("utf8");

  // Advance past the terminating byte as well. The caller can now
  // proceed with whatever follows the string without knowing anything
  // about how much space the string occupied in the document.
  //
  c.p = i + 1;
  return s;
}

function
read_object (c: cursor): vdf_object
{
  // On entry the cursor points at the type byte of the first entry
  // in the object (which could be the end byte for an empty object).
  // If this is a nested object, then its type and key have already
  // been read by the containing object's invocation of this function.
  //
  const o = new vdf_object ();

  for (;;)
  {
    // There is no entry count in the format. We discover the extent
    // of the object in the process of reading its entries, with the
    // end byte being what tells us that we are done.
    //
    const t = read_byte (c);

    // Note that the end byte is part of the object we are reading.
    // By the time we return to the containing object, its cursor will
    // already be positioned at whatever follows the nested object.
    //
    // In particular, if the nested object was the last entry in its
    // containing object, then there will be another end byte waiting
    // to be read by that object's invocation of read_object().
    //
    if (t === end)
      return o;

    // All the entry types that we support have a key in the same
    // representation. It is only after the key that we need to know
    // what kind of value we are dealing with.
    //
    // @@ Can a binary key-values object contain multiple entries with
    //    the same key? If it can, then our representation is insufficient
    //    in this respect since set() below will replace the earlier
    //    entry's value. We haven't encountered such an object in
    //    shortcuts.vdf so far. The round-trip check will prevent us
    //    from writing one back in this form.
    //
    const k = read_cstring (c);

    switch (t)
    {
      case type_object:
      {
        // We are now positioned at the first byte of the nested
        // object's contents, which is exactly the position that
        // read_object() expects on entry.
        //
        // Let the recursive invocation consume the whole object,
        // including its terminator. When we get back here there is
        // nothing more to read for this entry.
        //
        // @@ We may want to impose some limit on the nesting depth.
        //    A shortcuts document normally has very little nesting
        //    and there is no apparent reason for accepting thousands
        //    of objects nested one inside another.
        //
        o.set (k, read_object (c));
        break;
      }

      case type_string:
      {
        // The value has exactly the same representation as the key
        // we have just read. There is no length or other information
        // associated with the string preceding its contents.
        //
        o.set (k, read_cstring (c));
        break;
      }

      case type_int32:
      {
        // Unlike a string, there is nothing in the representation of
        // an integer that tells us where it ends. The type implies
        // that the next four bytes belong to this value (any of them
        // could be zero or, for that matter, equal to the end byte).
        //
        // Check that we have all four bytes before taking the subarray
        // since subarray() will happily give us fewer bytes if the
        // document ends somewhere in the middle of the integer.
        //
        if (c.p + 4 > c.b.length)
          throw new Error ("key-values document cut short");

        // Read the signed interpretation of these four bytes. This is
        // convenient since it is the same interpretation that JavaScript
        // uses for the result of its bitwise operations. See the range
        // check in set() and the corresponding write in write_object().
        //
        o.set (k, Buffer.from (c.b.subarray (c.p, c.p + 4)).readInt32LE ());
        c.p += 4;
        break;
      }

      default:
      {
        // There is no common length field in an entry that would allow
        // us to skip a value whose representation we don't know. At
        // this point we don't even know where to look for the next
        // entry's type byte.
        //
        // Fail the whole parse. It is quite possible that the unknown
        // entry belongs to one of the user's other shortcuts, which
        // would otherwise have remained untouched by whatever brought
        // us here.
        //
        throw new Error (`unknown key-values type ${String (t)}`);
      }
    }
  }
}

function
cstring (s: string): Uint8Array
{
  // Convert the string to the byte representation that we use in the
  // document and append the terminating byte. Note that the empty
  // string still occupies one byte in the document.
  //
  // @@ Should probably check for an embedded NUL here (or perhaps in
  //    set(), where the same check could be made for the key). Such a
  //    character cannot be represented as part of a string in this
  //    format since the reader will interpret it as the end of the
  //    string. None of the values we currently construct are expected
  //    to contain one.
  //
  return Buffer.concat ([Buffer.from (s, "utf8"), Buffer.from ([0])]);
}

function
write_object (o: vdf_object, out: Uint8Array[]): void
{
  // Write the entries in the order in which they occur in the object.
  // For an object that came from parsing a document, this should still
  // be the order in which Steam wrote them, except for whatever changes
  // the caller has since made to the object.
  //
  // Note that we only write the contents of the object here. If this
  // object is itself the value of an entry in another object, then
  // its type byte and key will have been written by the containing
  // object's invocation of this function.
  //
  for (const k of o.keys ())
  {
    // We have just obtained this key from the object and there is
    // nothing between the two calls that can modify it, so we expect
    // there to be a corresponding value.
    //
    // @@ Perhaps provide a way to iterate over the entries directly?
    //    Currently we end up searching for each key in the same array
    //    that we used to obtain the keys. This could become noticeable
    //    for a user with a particularly large library of non-Steam
    //    games.
    //
    const v = o.get (k);

    if (v instanceof vdf_object)
    {
      // Write the part of the entry that identifies the nested object
      // and let the recursive invocation write its contents to the
      // same output sequence.
      //
      // Note that the recursive invocation will write the end byte
      // for this object. There is nothing for us to append to the
      // entry once it returns.
      //
      out.push (Buffer.from ([type_object]), cstring (k));
      write_object (v, out);
    }
    else if (typeof v === "string")
    {
      // Both the key and the value have the same representation in
      // the document, complete with their respective terminating bytes.
      //
      out.push (Buffer.from ([type_string]), cstring (k), cstring (v));
    }
    else if (typeof v === "number")
    {
      // Every number in the object should already be representable
      // as a signed 32-bit integer (see set()). All that remains to
      // be done here is to arrange its bytes in the order expected
      // by Steam.
      //
      // Note that there is no terminating byte after the integer.
      // The next byte in the document will be the type of the next
      // entry or the end byte of this object.
      //
      const n = Buffer.alloc (4);
      n.writeInt32LE (v);
      out.push (Buffer.from ([type_int32]), cstring (k), n);
    }
  }

  // Terminate the object. We do this for every object, including the
  // outermost one and those that have no entries.
  //
  // As a result, if the last entry in an object is itself an object,
  // we will end up with two consecutive end bytes (one written by
  // the recursive invocation and one written here). This corresponds
  // exactly to the way read_object() unwinds in this situation.
  //
  out.push (Buffer.from ([end]));
}
