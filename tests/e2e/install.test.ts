import {
  spawn,
} from "node:child_process";

import {
  once,
} from "node:events";

import {
  chmod,
  mkdir,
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
  _electron as electron,
  expect,
  test,
} from "@playwright/test";

import {
  environment,
  executable,
} from "./home";

import type {
  ElectronApplication,
} from "@playwright/test";

test.skip (process.platform !== "linux", "an AppImage is Linux's");

let home = "";

test.beforeEach (async () =>
{
  home = await mkdtemp (join (tmpdir (), "xi-e2e-"));
});

test.afterEach (async () =>
{
  await rm (home, {recursive: true, force: true});
});

async function
write_appimage (path: string, started: string): Promise<void>
{
  await writeFile (path,
                   "#!/bin/sh\n" +
                   `echo "\${APPIMAGE:-none}" > '${started}'\n`);
  await chmod (path, 0o755);
}

function
launch (appimage: string): Promise<ElectronApplication>
{
  return electron.launch ({
    executablePath: executable,
    env:            {...environment (home), APPIMAGE: appimage},
  });
}

async function
wait_for (path: string): Promise<string>
{
  await expect.poll (() => readFile (path, "utf8").catch (() => null))
    .not.toBeNull ();

  return readFile (path, "utf8");
}

test ("an AppImage installs Xi, and starts the installed copy", async () =>
{
  const data     = join (home, ".local", "share");
  const started  = join (home, "started");
  const appimage = join (home, "Xi-download.AppImage");

  await write_appimage (appimage, started);

  const xi   = await launch (appimage);
  const page = await xi.firstWindow ();
  const done = xi.waitForEvent ("close");

  await page.getByRole ("button", {name: "Add to applications"}).click ();
  await done;

  expect (await wait_for (started)).toBe ("none\n");
  expect (await readFile (join (data, "xi", "Xi.AppImage"), "utf8"))
    .toBe (await readFile (appimage, "utf8"));
  expect (await readFile (join (data, "applications", "xi.desktop"), "utf8"))
    .toContain (`Exec="${join (data, "xi", "Xi.AppImage")}"\n`);
});

test ("an AppImage hands over to an installed Xi", async () =>
{
  const started   = join (home, "started");
  const installed = join (home, ".local", "share", "xi", "Xi.AppImage");
  const appimage  = join (home, "Xi-download.AppImage");

  await mkdir (join (home, ".local", "share", "xi"), {recursive: true});
  await write_appimage (installed, started);
  await write_appimage (appimage, join (home, "wrong"));

  const env = {...environment (home), APPIMAGE: appimage};
  const xi  = spawn (executable, [], {env, stdio: "ignore"});

  await once (xi, "exit");
  expect (await wait_for (started)).toBe ("none\n");
});
