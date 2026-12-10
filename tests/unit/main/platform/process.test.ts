import {
  chmod,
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
  run_to_end,
  start_detached,
  steamos,
  which,
} from "../../../../xi/main/platform/process";

let dir = "";

beforeEach (async () =>
{
  dir = await mkdtemp (join (tmpdir (), "xi-process-"));
});

afterEach (async () =>
{
  await rm (dir, {recursive: true, force: true});
});

function
sh (script: string): {file: string;
                      args: string[];
                      cwd: string;
                      env: NodeJS.ProcessEnv}
{
  return {file: "/bin/sh", args: ["-c", script], cwd: dir, env: {X: "x"}};
}

test.each ([
  ["ID=steamos\n",             true],
  ['NAME="SteamOS"\nID="steamos"\n', true],
  ["ID=fedora\nID_LIKE=steamos\n", false],
  ["",                         false],
]) ("os-release %j is SteamOS: %s", (text, deck) =>
{
  expect (steamos (text)).toBe (deck);
});

test ("which finds an executable on the PATH", async () =>
{
  await writeFile (join (dir, "wine"), "#!/bin/sh\n");
  await chmod (join (dir, "wine"), 0o755);
  await writeFile (join (dir, "plain"), "");

  expect (await which ("wine", `/nonexistent:${dir}`))
    .toBe (join (dir, "wine"));
  expect (await which ("plain", dir)).toBeNull ();
  expect (await which ("wine", undefined)).toBeNull ();
});

test ("run_to_end returns the exit code", async () =>
{
  expect (await run_to_end (sh ("exit 0"), 10_000)).toBe (0);
  expect (await run_to_end (sh ("exit 3"), 10_000)).toBe (3);
  expect (await run_to_end ({...sh (""), file: join (dir, "none")}, 10_000))
    .toBe (-1);
});

test ("run_to_end gives up on a command that takes too long", async () =>
{
  expect (await run_to_end (sh ("sleep 10"), 100)).toBe (-1);
});

test ("start_detached starts in the directory, with the environment",
      async () =>
      {
        await start_detached (sh ('echo "$X $(pwd)" > out'));

        await expect.poll (() => readFile (join (dir, "out"), "utf8")
          .catch (() => "")).toBe (`x ${dir}\n`);
      });

test ("start_detached rejects what can't start", async () =>
{
  await expect (start_detached ({...sh (""), file: join (dir, "none")}))
    .rejects.toThrow ("ENOENT");
});
