import {
  expect,
  test,
} from "vitest";

import {
  parse_vdf,
  vdf_object,
} from "../../../../xi/main/platform/vdf";

// A shortcuts.vdf the way Steam writes one, with one entry.
//
function
document (): Uint8Array
{
  const parts: number[][] = [
    [0x00], [...Buffer.from ("shortcuts\0")],
    [0x00], [...Buffer.from ("0\0")],
    [0x02], [...Buffer.from ("appid\0")], [0x9c, 0xff, 0xff, 0xff],
    [0x01], [...Buffer.from ("AppName\0")], [...Buffer.from ("IW4x\0")],
    [0x00], [...Buffer.from ("tags\0")], [0x08],
    [0x08],
    [0x08],
    [0x08],
  ];

  return Uint8Array.from (parts.flat ());
}

test ("a document round-trips byte for byte", () =>
{
  const b = document ();

  expect (Buffer.from (parse_vdf (b).serialize ())).toEqual (Buffer.from (b));
});

test ("values are read by type", () =>
{
  const e = parse_vdf (document ()).object ("shortcuts")?.object ("0");

  expect (e?.number ("appid")).toBe (-100);
  expect (e?.string ("AppName")).toBe ("IW4x");
  expect (e?.object ("tags")?.keys ()).toEqual ([]);
  expect (e?.string ("appid")).toBeNull ();
});

test.each ([
  {what: "cut short",     b: document ().subarray (0, 20)},
  {what: "trailing data", b: Uint8Array.from ([...document (), 0x08])},
  {what: "a 64-bit type", b: Uint8Array.from ([0x07, 0x6b, 0x00,
                                               0, 0, 0, 0, 0, 0, 0, 0,
                                               0x08])},
  {what: "an unknown type at its end",
   b:    Uint8Array.from ([0x07, 0x6b, 0x00])},
]) ("a document $what is refused", ({b}) =>
{
  expect (() => parse_vdf (b)).toThrow ();
});

test ("set replaces in place, and appends a new key", () =>
{
  const o = new vdf_object ();

  o.set ("a", 1);
  o.set ("b", "x");
  o.set ("a", 2);
  o.remove ("b");
  o.set ("c", new vdf_object ());

  expect (o.keys ()).toEqual (["a", "c"]);
  expect (o.number ("a")).toBe (2);
  expect (() => {o.set ("a", 2 ** 31);}).toThrow (RangeError);
});
