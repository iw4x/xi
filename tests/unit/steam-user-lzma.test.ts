import {
  createRequire,
} from "node:module";

import {
  expect,
  test,
} from "vitest";

// The shim that the bundle gives steam-user for its LZMA decoder: it
// decodes what lzma itself encodes, through the callback steam-user uses.
//

type callback = (result: unknown, error: unknown) => void;

const load = createRequire (import.meta.url);

function
coder (path: string, name: "compress" | "decompress"): (...a: unknown[]) => void
{
  const f: unknown = Reflect.get (Object (load (path)), name);

  if (typeof f !== "function")
    throw new Error (`${path} has no ${name}`);

  return (...a) => {Reflect.apply (f, undefined, a);};
}

// Call the coder with the arguments and a callback, and return its result.
//
function
call (f: (...a: unknown[]) => void, ...a: unknown[]): Promise<unknown>
{
  return new Promise ((resolve, reject) =>
  {
    const done: callback = (r, e) =>
    {
      // The worker's error is 0 on success, so we test it the way
      // steam-user does, for truth.
      //
      if (!e)
        resolve (r);
      else
        reject (new Error ("unable to code", {cause: e}));
    };

    f (...a, done);
  });
}

test ("the shim decodes LZMA", async () =>
{
  const compress   = coder ("lzma", "compress");
  const decompress = coder ("../../xi/steam-user-lzma.ts", "decompress");

  const text = "Modern Warfare 2 ".repeat (64);

  // Unlike decompress (), which steam-user calls with the data and the
  // callback alone, compress () calls a progress callback unconditionally.
  //
  const packed   = await call (
    (...a) => {compress (...a, () => {});}, text, 1);
  const unpacked = await call (decompress, packed);

  expect (unpacked).toBe (text);
});
