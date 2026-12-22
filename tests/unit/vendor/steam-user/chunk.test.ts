import {
  crc32,
} from "node:zlib";

import {
  expect,
  test,
} from "vitest";

import {
  decompress,
} from "../../../../vendor/steam-user/src/chunk";

function
vzip (original: Buffer, props: string, stream: string): Buffer
{
  const t = Buffer.alloc (8);
  t.writeUInt32LE (crc32 (original), 0);
  t.writeUInt32LE (original.length, 4);

  return Buffer.concat ([Buffer.from ("VZa"),
                         Buffer.alloc (4),
                         Buffer.from (props, "hex"),
                         Buffer.from (stream, "hex"),
                         t,
                         Buffer.from ("zv")]);
}

test ("a VZip chunk decompresses", async () =>
{
  const b = Buffer.from (Array.from ({length: 300},
                                     (_, i) => (i * 7 + 128) & 255));
  const s = "004021cd86f6bdc9714a03ab4758a6e1cea2b4cc1710787fce356e7e542a0c80" +
    "1b2495acd3d2b777cd21084f26590fcadf4cf10ea82bce9a70997243ae9f10c3" +
    "a4ef36b0cdf66d1e3495dcbd354b712caffb2c8719eb574255932615206f5863" +
    "d8d1a388b86087d5964b35e20b16e273c6a687275aa668499d8980d340508c6a" +
    "1fc2f8549f3793a13f65853dd2b958c458ffcd3703ed154843fff411fae8e998" +
    "8573ae2f7140384f10748faee23bbf152bdf1c20900043f1a9e625ef26ac6731" +
    "a8af5454ebc619470d10bfb00f4af18a7c1dd827c428c92bc09b38a4684d8873" +
    "9e95783e978ace2458a56568143ab109f7c6c5597225a3fffff3a7c000";
  const v = vzip (b, "5d00000100", s);

  expect (Buffer.from (await decompress (v))).toEqual (b);
});

test ("a VZip chunk of text decompresses to its bytes", async () =>
{
  const b = Buffer.from ("IW4x ".repeat (60));
  const v = vzip (b, "5d00000100", "002495c285df2dfa8515c776c07bffff08780000");

  expect (Buffer.from (await decompress (v))).toEqual (b);
});

test ("a damaged VZip chunk fails", async () =>
{
  const b = Buffer.from ("IW4x ".repeat (60));
  const v = vzip (b, "5d00000100", "00ffffffffffffffffffffffffffffffffffffff");

  await expect (decompress (v)).rejects.toThrow ("vzip");
});
