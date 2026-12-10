import {
  access,
  mkdir,
  mkdtemp,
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

// The packaged test build, which npm run e2e makes first.
//
const executable = join ("out", "Xi-linux-x64", "xi");

// A first start, with a home of its own: there is no record and no token,
// so Xi welcomes without asking anything of the network, and Not now goes
// through the machine's closing to its exit.
//
test ("a first start welcomes, and Not now quits", async () =>
{
  const home = await mkdtemp (join (tmpdir (), "xi-e2e-"));

  try
  {
    const xi = await electron.launch ({
      executablePath: executable,
      env:            {...process.env,
                       HOME:            home,
                       XDG_CONFIG_HOME: join (home, ".config"),
                       XDG_DATA_HOME:   join (home, ".local", "share")},
    });

    const page = await xi.firstWindow ();

    await expect (page.getByRole ("button", {name: "Sign in to Steam"}))
      .toBeVisible ();

    // The page draws the window's shell, so there is no menu. Electron
    // can't tell us whether a window has a frame, so that much only shows
    // on the screen.
    //
    expect (await xi.evaluate ((e) =>
      e.Menu.getApplicationMenu () === null &&
      e.BrowserWindow.getAllWindows ().every ((w) => !w.isMenuBarVisible ())))
      .toBe (true);

    const closed = xi.waitForEvent ("close");

    await page.getByRole ("button", {name: "Not now"}).click ();
    await closed;
  }
  finally
  {
    await rm (home, {recursive: true, force: true});
  }
});

// A record that doesn't decode, as the draft Xi's version 1 doesn't: the
// store keeps it aside, and starting over is a first run.
//
test ("a damaged record starts over", async () =>
{
  const home = await mkdtemp (join (tmpdir (), "xi-e2e-"));
  const data = join (home, ".config", "Xi");

  try
  {
    await mkdir (data, {recursive: true});
    await writeFile (join (data, "state.json"), "{\"version\": 1}");

    const xi = await electron.launch ({
      executablePath: executable,
      env:            {...process.env,
                       HOME:            home,
                       XDG_CONFIG_HOME: join (home, ".config"),
                       XDG_DATA_HOME:   join (home, ".local", "share")},
    });

    const page = await xi.firstWindow ();

    await page.getByRole ("button", {name: "Start over"}).click ();
    await expect (page.getByRole ("button", {name: "Sign in to Steam"}))
      .toBeVisible ();
    await access (join (data, "state.json.damaged"));

    const closed = xi.waitForEvent ("close");

    await page.getByRole ("button", {name: "Not now"}).click ();
    await closed;
  }
  finally
  {
    await rm (home, {recursive: true, force: true});
  }
});
