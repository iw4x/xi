import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";

import {
  tmpdir,
} from "node:os";

import {
  join,
} from "node:path";

import {
  afterEach,
  beforeEach,
  expect,
  test,
} from "vitest";

import {
  replace_file,
} from "../../../../xi/main/platform/atomic-file";

import {
  file_mode,
  mode_of,
} from "../../file-mode";

let dir = "";

beforeEach (async () =>
{
  dir = await mkdtemp (join (tmpdir (), "xi-atomic-"));
});

afterEach (async () =>
{
  await rm (dir, {recursive: true, force: true});
});

test ("bytes are written with the mode, over a leftover file", async () =>
{
  const path = join (dir, "f");

  await writeFile (`${path}.tmp`, "left behind", {mode: 0o600});
  await replace_file (path, Buffer.from ([1, 2, 3]), undefined, 0o755);

  expect (await readFile (path)).toEqual (Buffer.from ([1, 2, 3]));
  expect (await mode_of (path)).toBe (file_mode (0o755));
});
