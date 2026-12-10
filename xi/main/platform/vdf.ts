// Valve's binary key-values format, in which Steam keeps the library's
// non-Steam games (shortcuts.vdf).
//
// An object is a sequence of entries that ends with the byte 0x08. Each
// entry is its type byte, its NUL-terminated key, and its value: 0x00 an
// object, 0x01 a NUL-terminated UTF-8 string, 0x02 a little-endian 32-bit
// integer. The document is an object, so it ends with the byte too.
//
// The format has more types (a 64-bit integer, for one), which we have
// never seen in shortcuts.vdf, and one of them makes us refuse the
// document: we would rather leave a file alone than write it back without
// something we didn't understand. For the same reason we keep the entries
// in their order, so that a document we parse and serialize comes back
// byte for byte, which is how the caller makes sure of it.
//

const type_object = 0x00;
const type_string = 0x01;
const type_int32  = 0x02;
const end         = 0x08;

export type vdf_value = string | number | vdf_object;

export class vdf_object
{
  readonly #entries: [string, vdf_value][] = [];

  keys (): string[]
  {
    return this.#entries.map (([k]) => k);
  }

  get (key: string): vdf_value | undefined
  {
    return this.#entries.find (([k]) => k === key)?.[1];
  }

  string (key: string): string | null
  {
    const v = this.get (key);
    return typeof v === "string" ? v : null;
  }

  number (key: string): number | null
  {
    const v = this.get (key);
    return typeof v === "number" ? v : null;
  }

  object (key: string): vdf_object | null
  {
    const v = this.get (key);
    return v instanceof vdf_object ? v : null;
  }

  // Set the value, in its entry's place if the key has one, and at the end
  // otherwise. A number must be a 32-bit integer.
  //
  set (key: string, v: vdf_value): void
  {
    if (typeof v === "number" && (v | 0) !== v)
      throw new RangeError (`${String (v)} isn't a 32-bit integer`);

    const e = this.#entries.find (([k]) => k === key);

    if (e !== undefined)
      e[1] = v;
    else
      this.#entries.push ([key, v]);
  }

  remove (key: string): void
  {
    const i = this.#entries.findIndex (([k]) => k === key);

    if (i !== -1)
      this.#entries.splice (i, 1);
  }

  serialize (): Uint8Array
  {
    const out: Uint8Array[] = [];
    write_object (this, out);
    return Buffer.concat (out);
  }
}

// Parse the document. Throw if it is malformed: a type we don't know, a
// document cut short, and data after it.
//
export function
parse_vdf (b: Uint8Array): vdf_object
{
  const c = {b, p: 0};
  const o = read_object (c);

  if (c.p !== b.length)
    throw new Error ("data after the key-values document");

  return o;
}

interface cursor
{
  readonly b: Uint8Array;
  p:          number;
}

function
read_byte (c: cursor): number
{
  const v = c.b[c.p];

  if (v === undefined)
    throw new Error ("key-values document cut short");

  c.p++;
  return v;
}

function
read_cstring (c: cursor): string
{
  const i = c.b.indexOf (0, c.p);

  if (i === -1)
    throw new Error ("key-values document cut short");

  const s = Buffer.from (c.b.subarray (c.p, i)).toString ("utf8");
  c.p = i + 1;
  return s;
}

function
read_object (c: cursor): vdf_object
{
  const o = new vdf_object ();

  for (;;)
  {
    const t = read_byte (c);

    if (t === end)
      return o;

    const k = read_cstring (c);

    switch (t)
    {
      case type_object:
        o.set (k, read_object (c));
        break;

      case type_string:
        o.set (k, read_cstring (c));
        break;

      case type_int32:
      {
        if (c.p + 4 > c.b.length)
          throw new Error ("key-values document cut short");

        o.set (k, Buffer.from (c.b.subarray (c.p, c.p + 4)).readInt32LE ());
        c.p += 4;
        break;
      }

      default:
        throw new Error (`unknown key-values type ${String (t)}`);
    }
  }
}

function
cstring (s: string): Uint8Array
{
  return Buffer.concat ([Buffer.from (s, "utf8"), Buffer.from ([0])]);
}

function
write_object (o: vdf_object, out: Uint8Array[]): void
{
  for (const k of o.keys ())
  {
    const v = o.get (k);

    if (v instanceof vdf_object)
    {
      out.push (Buffer.from ([type_object]), cstring (k));
      write_object (v, out);
    }
    else if (typeof v === "string")
      out.push (Buffer.from ([type_string]), cstring (k), cstring (v));
    else if (typeof v === "number")
    {
      const n = Buffer.alloc (4);
      n.writeInt32LE (v);
      out.push (Buffer.from ([type_int32]), cstring (k), n);
    }
  }

  out.push (Buffer.from ([end]));
}
