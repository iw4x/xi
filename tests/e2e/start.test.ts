import {
  execFileSync,
} from "node:child_process";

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

const executable = join ("out", "Xi-linux-x64", "xi");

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

    await expect (page.getByRole ("button", {name: "Continue"}))
      .toBeVisible ();

    expect (await xi.evaluate ((e) =>
      e.BrowserWindow.getAllWindows ().map ((w) =>
        [w.getSize (), w.isResizable (), w.isFullScreenable ()])))
      .toEqual ([[[960, 600], false, false]]);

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

test ("a package in a folder with a space shows its page", async () =>
{
  const home = await mkdtemp (join (tmpdir (), "xi-e2e-"));
  const dir  = join ("out", "e2e", "Xi with space");

  await rm (dir, {recursive: true, force: true});
  await mkdir (join ("out", "e2e"), {recursive: true});
  execFileSync ("cp", ["-al", join ("out", "Xi-linux-x64"), dir]);

  try
  {
    const xi = await electron.launch ({
      executablePath: join (dir, "xi"),
      env:            {...process.env,
                       HOME:            home,
                       XDG_CONFIG_HOME: join (home, ".config"),
                       XDG_DATA_HOME:   join (home, ".local", "share")},
    });

    const page = await xi.firstWindow ();

    await expect (page.getByRole ("button", {name: "Continue"}))
      .toBeVisible ();

    await xi.close ();
  }
  finally
  {
    await rm (home, {recursive: true, force: true});
    await rm (dir, {recursive: true, force: true});
  }
});

test ("the welcome's buttons answer hover", async () =>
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

    for (const name of ["Continue", "Not now", "Close"])
    {
      const b = page.getByRole ("button", {name, exact: true});

      await expect (b).toBeVisible ();
      await page.mouse.move (0, 0);

      const before = await b.evaluate ((e) =>
        getComputedStyle (e).backgroundColor);

      await b.hover ();

      expect (await b.evaluate ((e) => getComputedStyle (e).backgroundColor))
        .not.toBe (before);
    }

    await xi.close ();
  }
  finally
  {
    await rm (home, {recursive: true, force: true});
  }
});

test ("the window's ground is the theme's", async () =>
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

    await expect (page.getByRole ("button", {name: "Continue"})).toBeVisible ();

    expect (await page.locator ("#xi").evaluate ((e) =>
    {
      const dark = matchMedia ("(prefers-color-scheme: dark)").matches;

      return getComputedStyle (e).backgroundColor === (dark
        ? "rgb(10, 11, 13)"
        : "rgb(247, 247, 245)");
    })).toBe (true);

    await xi.close ();
  }
  finally
  {
    await rm (home, {recursive: true, force: true});
  }
});

test ("a waiting page's spinner keeps its distance from the text", async () =>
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

    await expect (page.getByRole ("button", {name: "Continue"}))
      .toBeVisible ();

    const gaps = await page.evaluate (() =>
      ["Signing in to Steam.", ""].map ((lead) =>
      {
        const box = document.createElement ("div");

        box.innerHTML =
          `<h1>Title</h1><p class="lead busy">${lead}</p>` +
          "<svg class=\"spinner normal\"></svg>";
        document.body.append (box);

        const s = box.querySelector ("svg")?.getBoundingClientRect ();
        const t = (lead === ""
          ? box.querySelector ("h1")
          : box.querySelector ("p"))?.getBoundingClientRect ();

        box.remove ();
        return Math.round ((s?.top ?? 0) - (t?.bottom ?? 0));
      }));

    expect (gaps).toEqual ([40, 40]);

    await xi.close ();
  }
  finally
  {
    await rm (home, {recursive: true, force: true});
  }
});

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
    await expect (page.getByRole ("button", {name: "Continue"}))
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
