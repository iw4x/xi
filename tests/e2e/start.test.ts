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

    const closed = xi.waitForEvent ("close");

    await page.getByRole ("button", {name: "Not now"}).click ();
    await closed;
  }
  finally
  {
    await rm (home, {recursive: true, force: true});
  }
});
