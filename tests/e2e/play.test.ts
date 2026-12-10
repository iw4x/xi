import {
  mkdtemp,
  rm,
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

// Play mode, from a shortcut's --play, with a home of its own and so no
// installation: play mode hands over to the main machine, whose welcome
// takes the window.
//

const executable = join ("out", "Xi-linux-x64", "xi");

const handover = "play mode without an installation hands over to onboarding";

test (handover, async () =>
{
  const home = await mkdtemp (join (tmpdir (), "xi-e2e-"));

  try
  {
    const xi = await electron.launch ({
      executablePath: executable,
      args:           ["--play", "iw4x"],
      env:            {...process.env,
                       HOME:            home,
                       XDG_CONFIG_HOME: join (home, ".config"),
                       XDG_DATA_HOME:   join (home, ".local", "share")},
    });

    const page = await xi.firstWindow ();

    await expect (page.getByRole ("button", {name: "Sign in to Steam"}))
      .toBeVisible ();

    // The main machine's window is the main size again, not the splash's.
    //
    expect (await xi.evaluate ((e) =>
      e.BrowserWindow.getAllWindows ().map ((w) => w.getSize ())))
      .toEqual ([[960, 600]]);

    const closed = xi.waitForEvent ("close");

    await page.getByRole ("button", {name: "Not now"}).click ();
    await closed;
  }
  finally
  {
    await rm (home, {recursive: true, force: true});
  }
});
