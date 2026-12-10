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

import type {
  ElectronApplication,
} from "@playwright/test";

// Installing Xi from an AppImage, on Linux. Xi runs from the packaged test
// build here, with APPIMAGE naming a script that stands in for the
// AppImage: the installed copy is that script, and starting it records
// that it ran, and what it got of APPIMAGE.
//

const executable = join ("out", "Xi-linux-x64", "xi");

let home = "";

test.beforeEach (async () =>
{
  home = await mkdtemp (join (tmpdir (), "xi-e2e-"));
});

test.afterEach (async () =>
{
  await rm (home, {recursive: true, force: true});
});

// Write the script that stands in for an AppImage at path.
//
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
    env:            {...process.env,
                     HOME:            home,
                     XDG_CONFIG_HOME: join (home, ".config"),
                     XDG_DATA_HOME:   join (home, ".local", "share"),
                     APPIMAGE:        appimage},
  });
}

// Wait until the file is there, and return what it holds.
//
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

  const xi = await launch (appimage);

  await xi.waitForEvent ("close");
  expect (await wait_for (started)).toBe ("none\n");
});
