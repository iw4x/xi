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

import {
  environment,
  executable,
} from "./home";

const handover = "play mode without an installation hands over to onboarding";

test (handover, async () =>
{
  const home = await mkdtemp (join (tmpdir (), "xi-e2e-"));

  try
  {
    const xi = await electron.launch ({
      executablePath: executable,
      args:           ["--play", "iw4x"],
      env:            environment (home),
    });

    const page = await xi.firstWindow ();

    await expect (page.getByRole ("button", {name: "Continue"}))
      .toBeVisible ();

    await expect.poll (() => xi.evaluate ((e) =>
      e.BrowserWindow.getAllWindows ().map ((w) => w.getSize ())))
      .toEqual ([[960, 600]]);
    await expect.poll (() => xi.evaluate ((e) =>
      e.BrowserWindow.getAllWindows ().map ((w) =>
        [w.isResizable (), w.isFullScreenable ()])))
      .toEqual ([[false, false]]);

    const closed = xi.waitForEvent ("close");

    await page.getByRole ("button", {name: "Not now"}).click ();
    await closed;
  }
  finally
  {
    await rm (home, {recursive: true, force: true});
  }
});
