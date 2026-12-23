import {
  createHash,
} from "node:crypto";

import {
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";

import {
  createServer,
  type Server,
} from "node:http";

import {
  dirname,
  join,
  resolve,
} from "node:path";

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import {
  environment,
  executable,
} from "./home";

const components = ["client",
                    "rawfiles",
                    "client-x64",
                    "assets-x64",
                    "dlc",
                    "steam-helper",
                    "umu-proton",
                    "steam-runtime-sniper",
                    "launcher"];

const channels = ["stable", "nightly", "devel"];

function
sha256 (b: string | Buffer): string
{
  return createHash ("sha256").update (b).digest ("hex");
}

async function
target_of (p: string): Promise<string | null>
{
  try
  {
    return await readlink (p);
  }
  catch (e)
  {
    if (e instanceof Error && "code" in e && e.code === "ENOENT")
      return null;

    throw e;
  }
}

async function
put (root: string, path: string, data: string | Buffer): Promise<void>
{
  await mkdir (dirname (join (root, path)), {recursive: true});
  await writeFile (join (root, path), data);
}

async function
make_cdn (root: string): Promise<void>
{
  await put (root, "components.json",
             JSON.stringify ({format: 1, components}));

  for (const c of components)
  {
    for (const ch of channels)
    {
      const devel   = ch === "devel";
      const content = Buffer.alloc ((devel ? 1024 : 64) * 1024,
                                    `${c}-${ch}`);
      const digest  = sha256 (content);
      const version = devel ? "2.0.0" : "1.0.0";
      const build   = `${c}-${version}`;
      const date    = "2026-12-01T00:00:00.000Z";
      const linked  = c === "umu-proton";
      const m       = JSON.stringify ({
        format:    linked ? 2 : 1,
        component: c,
        version,
        created:   date,
        files:     [{path:   `iw4x/${c}.bin`,
                     size:   content.length,
                     sha256: digest}],
        ...(linked
          ? {links: [{path: `iw4x/${c}.so`, target: `${c}.bin`}]}
          : {}),
        moves:     [],
        removes:   [],
      });

      await put (root, `objects/${digest.slice (0, 2)}/${digest}`, content);
      await put (root, `components/${c}/builds/${build}.json`, m);
      await put (root, `components/${c}/${ch}.json`, m);
      await put (root, `components/${c}/${ch}.history.json`, JSON.stringify ({
        format:    1,
        component: c,
        channel:   ch,
        releases:  [{build, version, date}],
      }));
    }
  }
}

let stall_ms = 0;

function
serve (root: string): Promise<Server>
{
  const piece = 64 * 1024;
  const s     = createServer ((rq, rs) =>
  {
    const path = join (root, new URL (rq.url ?? "/", "http://x").pathname);

    readFile (path).then (async (b) =>
    {
      if (stall_ms !== 0 && path.includes ("objects"))
        await new Promise ((r) => {setTimeout (r, stall_ms);});

      rs.writeHead (200, {"Content-Length": b.length});

      for (let o = 0; o < b.length; o += piece)
      {
        if (o !== 0)
          await new Promise ((r) => {setTimeout (r, 20);});

        rs.write (b.subarray (o, o + piece));
      }

      rs.end ();
    }, () =>
    {
      rs.writeHead (404);
      rs.end ();
    });
  });

  return new Promise ((done) =>
  {
    s.listen (0, "127.0.0.1", () => {done (s);});
  });
}

function
port_of (s: Server): number
{
  const a = s.address ();

  if (a === null || typeof a === "string")
    throw new Error ("no port");

  return a.port;
}

function
series_of (page: Page, name: string): Promise<number[]>
{
  return page.evaluate ((n) =>
  {
    const w: unknown = Reflect.get (window, n);

    return Array.isArray (w)
      ? w.filter ((x): x is number => typeof x === "number")
      : [];
  }, name);
}

const base = resolve ("out", "e2e");

type restart = (between: (home: string) => Promise<void>) => Promise<Page>;
type body    = (
  xi:    ElectronApplication,
  page:  Page,
  again: restart
) => Promise<void>;

async function
with_xi (name: string, f: body): Promise<void>
{
  const dir = join (base, `${name}-${String (process.pid)}`);
  const cdn = join (dir, "cdn");

  await rm (dir, {recursive: true, force: true});
  await make_cdn (cdn);

  const server = await serve (cdn);

  try
  {
    const home   = join (dir, "home");
    const launch = (): Promise<ElectronApplication> => electron.launch ({
      executablePath: executable,
      env:            {...environment (home),
                       XI_TEST_CDN:
                         `http://127.0.0.1:${String (port_of (server))}/`,
                       XI_TEST_STEAM:   JSON.stringify ({files:    6,
                                                         size:     512 * 1024,
                                                         chunk:    64 * 1024,
                                                         delay_ms: 200})},
    });

    let xi = await launch ();

    const again: restart = async (between) =>
    {
      await xi.close ();
      await between (home);
      xi = await launch ();
      return xi.firstWindow ();
    };

    try
    {
      await f (xi, await xi.firstWindow (), again);
    }
    finally
    {
      stall_ms = 0;
      await xi.close ();
    }
  }

  finally
  {
    server.close ();
    await rm (dir, {recursive: true, force: true});
  }
}

async function
below (page: Page, over: string, under: string): Promise<boolean>
{
  const bottom = await page.locator (over).evaluate ((e) =>
    e.getBoundingClientRect ().bottom);
  const top    = await page.locator (under).evaluate ((e) =>
    e.getBoundingClientRect ().top);

  return bottom <= top;
}

async function
onboard (page: Page): Promise<void>
{
  const next = page.getByRole ("button", {name: "Next"});

  const continue_ = page.getByRole ("button", {name: "Continue"});
  const account   = page.getByLabel ("Account name");
  const password  = page.getByLabel ("Password", {exact: true});

  await continue_.click ();
  await expect (account).toBeFocused ();
  await page.keyboard.type ("test");
  await password.fill ("test");

  expect (await password.evaluate ((e) => getComputedStyle (e).fontSize))
    .toBe ("19px");
  expect (await password.evaluate ((e) =>
    [matchMedia ("(prefers-color-scheme: dark)").matches,
     getComputedStyle (e, "::selection").backgroundColor]))
    .toEqual (await page.evaluate (() =>
      matchMedia ("(prefers-color-scheme: dark)").matches
        ? [true, "rgba(143, 214, 41, 0.35)"]
        : [false, "rgba(77, 138, 0, 0.25)"]));

  await page.getByRole ("button", {name: "Back"}).click ();
  await continue_.click ();
  await expect (account).toHaveValue ("test");
  await expect (password).toHaveValue ("test");

  expect (await below (page, "#sign-in", ".alternative .or")).toBe (true);

  await page.getByRole ("button", {name: "Sign in with a QR code"}).click ();
  await expect (page.getByRole ("img",
                                {name: "QR code for signing in to Steam"}))
    .toBeVisible ();
  await expect (page.getByText ("Scan a QR code")).toBeVisible ();
  expect (await below (page, ".qr-card", ".alternative .or")).toBe (true);

  await page.getByRole ("button", {name: "Use account name and password"})
    .click ();
  await expect (account).toHaveValue ("test");
  await expect (password).toHaveValue ("test");

  await next.click ();

  await expect (page.getByText ("Choose your updates")).toBeVisible ();
  expect (await page.locator (".cards").evaluate ((e) =>
    Math.round (e.getBoundingClientRect ().width))).toBe (400);
  await next.click ();

  await expect (page.getByText ("Choose where to install")).toBeVisible ({
    timeout: 30_000});

  const field = page.locator (".picker-field");

  await expect (next).toBeEnabled ();
  await expect (field).toContainText ("Recommended");
  expect (await field.evaluate ((e) =>
    Math.round (e.getBoundingClientRect ().width))).toBe (400);

  await field.click ();
  await expect (page.getByRole ("listbox")).toBeVisible ();
  expect (await page.locator (".drive-check").first ().evaluate ((e) =>
    getComputedStyle (e).borderTopWidth)).toBe ("0px");
  await page.keyboard.press ("Escape");
  await expect (field).toHaveAttribute ("aria-expanded", "false");

  await field.click ();
  expect (await page.getByRole ("option").first ().evaluate ((e) =>
    getComputedStyle (e).getPropertyValue ("app-region"))).toBe ("no-drag");
  await page.getByRole ("option").first ().click ();
  await expect (field).toHaveAttribute ("aria-expanded", "false");

  await next.click ();

  await expect (page.getByText ("Add shortcuts")).toBeVisible ();
  expect (await page.locator (".switches").evaluate ((e) =>
    Math.round (e.getBoundingClientRect ().width))).toBe (400);
  expect (await page.locator (".toggle.on .knob").first ().evaluate ((e) =>
  {
    const s = getComputedStyle (e);
    return [s.transform, s.transitionProperty];
  })).toEqual (["matrix(1, 0, 0, 1, 20, 0)", "transform"]);
  await next.click ();
}

async function
root_of (home: string): Promise<string>
{
  const config = join (home, ".config");
  const files  = await readdir (config, {recursive: true});
  const state  = files.find ((f) => f.endsWith ("state.json"));

  if (state === undefined)
    throw new Error ("no state.json");

  const r: unknown = JSON.parse (await readFile (join (config, state), "utf8"));
  const i: unknown = Reflect.get (Object (r), "installation");
  const root: unknown = Reflect.get (Object (i), "root");

  if (typeof root !== "string")
    throw new Error ("no installation root");

  return root;
}

function
ready (page: Page): Promise<void>
{
  return expect (page.getByText ("IW4x is ready"))
    .toBeVisible ({timeout: 60_000});
}

test ("the download's bar never goes back, through a pause", async () =>
{
  await with_xi ("download", async (_xi, page) =>
  {
    await page.evaluate (() =>
    {
      const widths: number[]   = [];
      const percents: number[] = [];

      Reflect.set (window, "widths", widths);
      Reflect.set (window, "percents", percents);

      const record = (xs: number[], s: string | null | undefined): void =>
      {
        const x = parseFloat (s ?? "");

        if (!Number.isNaN (x) && xs.at (-1) !== x)
          xs.push (x);
      };

      new MutationObserver (() =>
      {
        const t = document.querySelector<HTMLElement> (".track");

        record (widths, t?.querySelector<HTMLElement> (".fill")?.style.width);
        record (percents, t?.getAttribute ("aria-valuenow"));
      }).observe (document.body, {subtree:         true,
                                  childList:       true,
                                  attributes:      true,
                                  attributeFilter: ["style",
                                                    "aria-valuenow"]});
    });

    await onboard (page);

    await expect.poll (async () =>
      (await series_of (page, "widths")).some ((w) => w > 0)).toBe (true);

    expect (await page.locator (".track .fill").evaluate ((e) =>
    {
      const t = getComputedStyle (e.parentElement ?? e);
      const n = getComputedStyle (document.querySelector (".percent") ?? e);
      const dark = matchMedia ("(prefers-color-scheme: dark)").matches;

      return [n.fontWeight, t.backgroundColor === (dark
        ? "rgb(33, 35, 39)"
        : "rgb(220, 221, 217)")];
    })).toEqual (["400", true]);

    await page.getByRole ("button", {name: "Pause"}).click ();
    await expect (page.locator (".track .fill")).not.toHaveClass (/moving/);
    await page.getByRole ("button", {name: "Resume"}).click ();
    await ready (page);

    const widths   = await series_of (page, "widths");
    const percents = await series_of (page, "percents");

    expect (percents.at (-1)).toBe (100);
    expect (percents).toEqual (percents.toSorted ((a, b) => a - b));
    expect (widths).toEqual (widths.toSorted ((a, b) => a - b));
  });
});

test ("the bar follows a switch of channel", async () =>
{
  await with_xi ("switch", async (_xi, page) =>
  {
    await onboard (page);
    await ready (page);

    await page.evaluate (() =>
    {
      const percents: number[] = [];

      Reflect.set (window, "percents", percents);

      new MutationObserver (() =>
      {
        const t = document.querySelector<HTMLElement> (".track");
        const v = Number (t?.getAttribute ("aria-valuenow") ?? "NaN");

        if (!Number.isNaN (v) && percents.at (-1) !== v)
          percents.push (v);
      }).observe (document.body, {subtree:         true,
                                  childList:       true,
                                  attributes:      true,
                                  attributeFilter: ["aria-valuenow"]});
    });

    await page.getByRole ("button", {name: /^Updates/}).click ();
    await page.getByText ("Devel").click ();
    await page.getByRole ("button", {name: "Switch"}).click ();

    await expect (page.getByText ("Updating IW4x")).toBeVisible ();
    await expect (page.getByText ("Updating IW4x")).toBeHidden ({
      timeout: 30_000});

    const percents = await series_of (page, "percents");

    expect (Math.max (...percents)).toBeGreaterThan (50);
    expect (percents).toEqual (percents.toSorted ((a, b) => a - b));
  });
});

test ("the release's list is the page's own", async () =>
{
  await with_xi ("select", async (_xi, page) =>
  {
    await onboard (page);
    await ready (page);

    await page.getByRole ("button", {name: /^Updates/}).click ();

    const select = page.locator ("select");

    await select.click ();

    expect (await select.evaluate ((e) => getComputedStyle (e).appearance))
      .toBe ("base-select");
    expect (await page.locator ("option").first ().evaluate ((e) =>
      getComputedStyle (e).borderRadius)).toBe ("6px");

    await page.screenshot ({path: join (base, "select.png")});
  });
});

test ("Play hands over to play mode in the same window", async () =>
{
  await with_xi ("play", async (xi, page) =>
  {
    await onboard (page);
    await ready (page);

    expect (await page.locator (".page").evaluate ((e) =>
      getComputedStyle (e).scrollbarWidth)).toBe ("none");

    await page.getByRole ("button", {name: "Play"}).click ();

    await expect (page.locator (".splash")).toBeVisible ();
    await expect.poll (() => xi.evaluate ((e) =>
      e.BrowserWindow.getAllWindows ().map ((w) =>
        [...w.getSize (), w.isResizable ()])))
      .toEqual ([[480, 300, false]]);
    await expect (page.getByRole ("button", {name: "Try again"}))
      .toBeVisible ({timeout: 30_000});
  });
});

test ("the Updates dialog fits the window", async () =>
{
  await with_xi ("dialog", async (_xi, page) =>
  {
    await onboard (page);
    await ready (page);

    await page.getByRole ("button", {name: /^Updates/}).click ();
    await page.getByText ("Devel", {exact: true}).click ();
    await page.getByRole ("button", {name: "Switch"}).click ();
    await expect (page.getByText ("Updating IW4x")).toBeHidden ({
      timeout: 30_000});

    const dialog = page.locator (".dialog");
    let   sizes: [number, number][] = [];

    await expect (async () =>
    {
      if (!await dialog.isVisible ())
      {
        await page.getByRole ("button", {name: /^Updates/})
          .click ({timeout: 2_000});
      }

      const r: [number, number][] = [];

      for (const c of ["Devel", "Nightly", "Stable"])
      {
        await page.getByText (c, {exact: true}).click ({timeout: 2_000});
        r.push (await dialog.evaluate ((e): [number, number] =>
          [e.scrollHeight, e.clientHeight], undefined, {timeout: 2_000}));
      }

      sizes = r;
    }).toPass ({timeout: 30_000});

    expect (sizes.filter (([s, c]) => s > c)).toEqual ([]);
  });
});

test ("a start puts deleted IW4x files back, through a pause", async () =>
{
  await with_xi ("repair", async (_xi, first, again) =>
  {
    await onboard (first);
    await ready (first);

    let root = "";

    const page = await again (async (home) =>
    {
      root = await root_of (home);
      await rm (join (root, "iw4x"), {recursive: true, force: true});
      stall_ms = 2_000;
    });

    await expect (page.getByText ("Restoring missing files")).toBeVisible ({
      timeout: 30_000});

    await page.getByRole ("button", {name: "Pause"}).click ();
    await expect (page.getByRole ("button", {name: "Resume"})).toBeVisible ({
      timeout: 30_000});
    await expect (page.getByText ("Paused")).toBeVisible ();

    stall_ms = 0;

    await page.getByRole ("button", {name: "Resume"}).click ();
    await ready (page);

    expect ((await readFile (join (root, "iw4x", "client.bin"))).length)
      .toBe (64 * 1024);
    expect (await target_of (join (root, "iw4x", "umu-proton.so")))
      .toBe (process.platform === "linux" ? "umu-proton.bin" : null);
  });
});

test ("a start fetches deleted game files from Steam again", async () =>
{
  await with_xi ("steam-repair", async (_xi, first, again) =>
  {
    await onboard (first);
    await ready (first);

    let game = "";

    const page = await again (async (home) =>
    {
      const root  = await root_of (home);
      const files = await readdir (root, {recursive: true});
      const f     = files.find ((x) => x.endsWith (join ("10183", "0.bin")));

      if (f === undefined)
        throw new Error ("no game file");

      game = join (root, f);
      await rm (game);
    });

    const account = page.getByLabel ("Account name");

    await expect (account.or (page.getByText ("Downloading"))).toBeVisible ({
      timeout: 30_000});

    if (await account.isVisible ())
    {
      await account.fill ("test");
      await page.getByLabel ("Password", {exact: true}).fill ("test");
      await page.getByRole ("button", {name: "Next"}).click ();
    }

    await ready (page);

    expect ((await readFile (game)).length).toBe (512 * 1024);
  });
});
