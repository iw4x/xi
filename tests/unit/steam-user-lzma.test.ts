import {
  createRequire,
} from "node:module";

import {
  expect,
  test,
} from "vitest";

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

function
call (f: (...a: unknown[]) => void, ...a: unknown[]): Promise<unknown>
{
  return new Promise ((resolve, reject) =>
  {
    const done: callback = (r, e) =>
    {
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

  const packed   = await call (
    (...a) => {compress (...a, () => {});}, text, 1);
  const unpacked = await call (decompress, packed);

  expect (unpacked).toBe (text);
});
