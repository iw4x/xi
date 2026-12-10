import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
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
  describe,
  expect,
  test,
} from "vitest";

import {
  escape_value,
  file_shortcuts,
  quote_argument,
} from "../../../../xi/main/services/shortcuts";

import type {
  shortcuts_io,
  windows_link,
} from "../../../../xi/main/services/shortcuts";

let dir = "";

beforeEach (async () =>
{
  dir = await mkdtemp (join (tmpdir (), "xi-shortcuts-"));
  await mkdir (join (dir, "desktop"));
});

afterEach (async () =>
{
  await rm (dir, {recursive: true, force: true});
});

// The shortcuts on the test's directory, with the links Windows would get
// written as JSON files and the files marked trusted listed.
//
interface fake
{
  readonly io:      shortcuts_io;
  readonly trusted: string[];
}

function
make_io (platform: "win32" | "linux"): fake
{
  const trusted: string[] = [];

  return {
    trusted,
    io: {
      platform,
      xi:         "/opt/xi/Xi.AppImage",
      desktop:    join (dir, "desktop"),
      menu:       join (dir, "menu"),
      icons:      join (dir, "icons"),
      icon:       (c) => Buffer.from (`png of ${c}`),
      write_link: (file: string, l: windows_link): Promise<void> =>
        writeFile (file, JSON.stringify (l)),
      trust:      (file): Promise<void> =>
      {
        trusted.push (file);
        return Promise.resolve ();
      },
    },
  };
}

const both = {desktop: true, menu: true};

describe ("desktop entries", () =>
{
  test ("both clients, in both places, the desktop's trusted", async () =>
  {
    const f = make_io ("linux");
    const s = new file_shortcuts (f.io);

    await s.make ("/games/iw4x", both);

    expect ((await readdir (join (dir, "desktop"))).sort ()).toEqual (
      ["iw4x-x64.desktop", "iw4x-x86.desktop"]);
    expect ((await readdir (join (dir, "menu"))).sort ()).toEqual (
      ["iw4x-x64.desktop", "iw4x-x86.desktop"]);
    expect (f.trusted.length).toBe (2);

    const d = join (dir, "desktop", "iw4x-x64.desktop");
    const m = join (dir, "menu", "iw4x-x64.desktop");

    expect ((await stat (d)).mode & 0o777).toBe (0o755);
    expect ((await stat (m)).mode & 0o777).toBe (0o644);
    expect (await readFile (join (dir, "icons", "iw4x-mm.png"), "utf8"))
      .toBe ("png of iw4x-mm");

    const text = await readFile (m, "utf8");

    expect (text).toContain ("Name=IW4x (mm)\n");
    expect (text).toContain (
      'Exec="/opt/xi/Xi.AppImage" "--play" "iw4x-mm"\n');
    expect (text).toContain ("Path=/games/iw4x\n");
  });

  test ("only the places chosen", async () =>
  {
    await new file_shortcuts (make_io ("linux").io).make (
      "/r", {desktop: false, menu: true});

    expect (await readdir (join (dir, "desktop"))).toEqual ([]);
  });

  test ("missing, and removing", async () =>
  {
    const s = new file_shortcuts (make_io ("linux").io);

    expect (await s.missing (both)).toBe (true);
    expect (await s.missing ({desktop: false, menu: false})).toBe (false);

    await s.make ("/r", both);
    expect (await s.missing (both)).toBe (false);

    await rm (join (dir, "desktop", "iw4x-x86.desktop"));
    expect (await s.missing (both)).toBe (true);
    expect (await s.missing ({desktop: false, menu: true})).toBe (false);

    await s.remove (both);
    expect (await readdir (join (dir, "menu"))).toEqual ([]);
  });

  test.each ([
    {value: "a\\b",     escaped: "a\\\\b"},
    {value: "a\nb\tc",  escaped: "a\\nb\\tc"},
    {value: " lead",    escaped: "\\slead"},
    {value: "in side",  escaped: "in side"},
  ]) ("$value is escaped as $escaped", ({value, escaped}) =>
  {
    expect (escape_value (value)).toBe (escaped);
  });

  test.each ([
    {arg: "/a b/xi",   quoted: '"/a b/xi"'},
    {arg: 'say "$x"',  quoted: '"say \\"\\$x\\""'},
    {arg: "100%",      quoted: '"100%%"'},
    {arg: "a`b\\c",    quoted: '"a\\`b\\\\c"'},
  ]) ("$arg is quoted as $quoted", ({arg, quoted}) =>
  {
    expect (quote_argument (arg)).toBe (quoted);
  });
});

describe ("Windows links", () =>
{
  test ("links in the desktop and the Start menu's folder", async () =>
  {
    const s = new file_shortcuts (make_io ("win32").io);

    await mkdir (join (dir, "menu", "IW4x"), {recursive: true});
    await writeFile (join (dir, "menu", "IW4x", "IW4x (x86).lnk"), "old");

    await s.make ("/games/iw4x", both);

    expect ((await readdir (join (dir, "menu", "IW4x"))).sort ()).toEqual (
      ["IW4x (mm).lnk", "IW4x.lnk"]);

    const l: unknown = JSON.parse (
      await readFile (join (dir, "desktop", "IW4x (mm).lnk"), "utf8"));

    expect (l).toEqual ({
      target:      "/opt/xi/Xi.AppImage",
      args:        "--play iw4x-mm",
      cwd:         "/games/iw4x",
      description: "IW4x (mm) is built around matchmaking, with friends " +
                   "and parties available directly in the client.",
      icon:        "/games/iw4x/iw4x (mm).exe",
      icon_index:  0,
    });
  });

  test ("removing takes the Start menu's folder once empty", async () =>
  {
    const s = new file_shortcuts (make_io ("win32").io);

    await s.make ("/r", both);
    await s.remove (both);

    expect (await readdir (join (dir, "menu"))).toEqual ([]);
    expect (await readdir (join (dir, "desktop"))).toEqual ([]);
  });
});
