import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";

import {
  tmpdir,
} from "node:os";

import {
  join,
  sep,
} from "node:path";

import {
  crc32,
} from "node:zlib";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import {
  parse_vdf,
  vdf_object,
} from "../../../../xi/main/platform/vdf";

import {
  app_id,
  file_steam_library,
} from "../../../../xi/main/services/steam-library";

import type {
  flatpak_access,
  flatpak_change,
} from "../../../../xi/main/platform/flatpak";

import type {
  steam_process,
} from "../../../../xi/main/platform/steam-process";

import type {
  steam_root,
} from "../../../../xi/main/platform/steam-root";

import type {
  client_art,
  steam_library_io,
} from "../../../../xi/main/services/steam-library";

let base  = "";
let steam = "";

const xi   = "/opt/xi/Xi.AppImage";
const root = "/games/iw4x";

beforeEach (async () =>
{
  base  = await mkdtemp (join (tmpdir (), "xi-library-"));
  steam = join (base, "steam");

  await mkdir (join (steam, "userdata", "123", "config"), {recursive: true});
  await mkdir (join (steam, "userdata", "0"), {recursive: true});
});

afterEach (async () =>
{
  await rm (base, {recursive: true, force: true});
});

function
art (): client_art
{
  return {icon:  Buffer.from ("icon"),
          wide:  Buffer.from ("wide"),
          cover: Buffer.from ("cover"),
          hero:  Buffer.from ("hero"),
          logo:  Buffer.from ("logo")};
}

interface fake_steam
{
  readonly process: steam_process;
  readonly calls:   string[];
}

function
make_steam (running: boolean,
            exits_after: number | null = 0,
            on_exit: () => Promise<void> = () => Promise.resolve ())
  : fake_steam
{
  const calls: string[] = [];
  let up    = running;
  let looks = 0;
  let asked = false;

  return {
    calls,
    process: {
      running: async (): Promise<boolean> =>
      {
        calls.push ("running");

        if (asked && up && exits_after !== null && looks++ >= exits_after)
        {
          up = false;
          await on_exit ();
        }

        return up;
      },
      shutdown: (r): Promise<void> =>
      {
        calls.push (`shutdown ${r.path}`);
        asked = true;
        return Promise.resolve ();
      },
      start: (r, c): Promise<void> =>
      {
        calls.push (c === null ? `start ${r.path}` : `start ${r.path} ${c}`);
        return Promise.resolve ();
      },
    },
  };
}

const access = ["/data/xi", "/config/Xi"];

function
make_flatpak (calls: string[],
              result: flatpak_change = "changed"): flatpak_access
{
  return {
    grant: (dirs): Promise<flatpak_change> =>
    {
      calls.push (`grant ${dirs.join (" ")}`);
      return Promise.resolve (result);
    },
    revoke: (dirs): Promise<flatpak_change> =>
    {
      calls.push (`revoke ${dirs.join (" ")}`);
      return Promise.resolve (result);
    },
  };
}

function
make_library (s: fake_steam,
              started_by_steam = false,
              kind: steam_root["kind"] = "native",
              flatpak: flatpak_access = make_flatpak (s.calls))
  : file_steam_library
{
  const io: steam_library_io = {
    xi,
    icons:           join (base, "icons"),
    art,
    find_steam_root: () => Promise.resolve ({path: steam, kind}),
    process:         s.process,
    started_by_steam,
    wait:            () => Promise.resolve (),
    flatpak,
    access,
  };

  return new file_steam_library (io);
}

const list_path = (): string =>
  join (steam, "userdata", "123", "config", "shortcuts.vdf");

const grid = (): string => join (steam, "userdata", "123", "config", "grid");

async function
read_entries (): Promise<vdf_object[]>
{
  const l = parse_vdf (await readFile (list_path ())).object ("shortcuts");

  return (l?.keys () ?? []).flatMap ((k) =>
  {
    const o = l?.object (k);
    return o === null || o === undefined ? [] : [o];
  });
}

async function
write_list (es: readonly Readonly<Record<string, string | number>>[])
  : Promise<void>
{
  const doc  = new vdf_object ();
  const list = new vdf_object ();

  es.forEach ((e, i) =>
  {
    const o = new vdf_object ();

    for (const [k, v] of Object.entries (e))
      o.set (k, v);

    list.set (String (i), o);
  });

  doc.set ("shortcuts", list);
  await writeFile (list_path (), doc.serialize ());
}

describe ("adding", () =>
{
  test ("both entries with their images, Steam left alone", async () =>
  {
    const s = make_steam (false);

    expect (await make_library (s).add (root)).toEqual ({kind: "done"});

    const es = await read_entries ();

    expect (es.map ((o) => o.string ("AppName"))).toEqual (
      ["IW4x", "IW4x (mm)"]);
    expect (es[1]?.string ("Exe")).toBe (`"${xi}"`);
    expect (es[1]?.string ("StartDir")).toBe (`${root}${sep}`);
    expect (es[1]?.string ("LaunchOptions")).toBe ("--play iw4x-mm");
    expect (es[1]?.string ("icon")).toBe (join (base, "icons", "iw4x-mm.png"));
    expect (es[1]?.number ("appid")).toBe (app_id (xi, "IW4x (mm)"));
    expect (es[1]?.object ("tags")?.keys ()).toEqual ([]);

    const id = String (app_id (xi, "IW4x") >>> 0);

    expect ((await readdir (grid ())).filter ((n) => n.startsWith (id))
      .sort ()).toEqual ([`${id}.png`, `${id}_hero.png`, `${id}_logo.png`,
                          `${id}p.png`]);
    expect (await readdir (join (base, "icons"))).toEqual (
      ["iw4x-mm.png", "iw4x.png"]);
    expect (s.calls).not.toContain (`shutdown ${steam}`);
    expect (await readdir (join (steam, "userdata", "0"))).toEqual ([]);
  });

  test ("nothing to change doesn't look at Steam", async () =>
  {
    await make_library (make_steam (false)).add (root);

    const s = make_steam (true);

    expect (await make_library (s).add (root)).toEqual ({kind: "done"});
    expect (s.calls).toEqual ([]);
  });

  test ("our entry is corrected, the id and settings kept", async () =>
  {
    await write_list ([{appid: -5, AppName: "IW4x", Exe: '"old.exe"',
                        StartDir: "/old/", LaunchOptions: "", icon: "",
                        IsHidden: 1}]);

    await make_library (make_steam (false)).add (root);

    const o = (await read_entries ())[0];

    expect (o?.number ("appid")).toBe (-5);
    expect (o?.number ("IsHidden")).toBe (1);
    expect (await readdir (grid ())).toContain (`${String (-5 >>> 0)}p.png`);
    expect (o?.string ("Exe")).toBe (`"${xi}"`);
  });

  test ("the launcher's old entries go, with their images", async () =>
  {
    await write_list ([{appid: -7, AppName: "IW4x (x86)"},
                       {appid: -8, AppName: "Something else"}]);
    await mkdir (grid ());
    await writeFile (join (grid (), `${String (-7 >>> 0)}p.png`), "x");

    await make_library (make_steam (false)).add (root);

    expect ((await read_entries ()).map ((o) => o.string ("AppName")))
      .toEqual (["Something else", "IW4x", "IW4x (mm)"]);
    expect (await readdir (grid ())).not.toContain (
      `${String (-7 >>> 0)}p.png`);
  });

  test ("a running Steam exits first, and starts again after", async () =>
  {
    const s = make_steam (true, 2);

    expect (await make_library (s).add (root)).toEqual ({kind: "done"});
    expect (s.calls.filter ((c) => c !== "running")).toEqual (
      [`shutdown ${steam}`,
       `start ${steam} ${join (root, "linux", "companion")}`]);
    expect ((await read_entries ()).length).toBe (2);
  });

  test ("a removal starts Steam again without Companion", async () =>
  {
    await make_library (make_steam (false)).add (root);

    const s = make_steam (true, 2);

    expect (await make_library (s).remove (root)).toEqual ({kind: "done"});
    expect (s.calls.filter ((c) => c !== "running")).toEqual (
      [`shutdown ${steam}`, `start ${steam}`]);
  });

  test ("the lists are read again once Steam has exited", async () =>
  {
    const s = make_steam (true, 0, () => write_list ([{appid: -9,
                                                       AppName: "New"}]));

    await make_library (s).add (root);

    expect ((await read_entries ()).map ((o) => o.string ("AppName")))
      .toEqual (["New", "IW4x", "IW4x (mm)"]);
  });

  test ("a Steam that doesn't exit changes nothing", async () =>
  {
    const s = make_steam (true, null);

    expect (await make_library (s).add (root)).toEqual (
      {kind: "steam_running"});
    expect (await readdir (join (steam, "userdata", "123", "config")))
      .toEqual ([]);
  });

  test ("a Steam that started us is left running", async () =>
  {
    const s = make_steam (true);

    await make_library (s, true).add (root);

    expect (s.calls).toEqual ([]);
    expect ((await read_entries ()).length).toBe (2);
  });

  test ("a list we don't understand is left alone", async () =>
  {
    const odd = Buffer.from ([0x01, 0x61, 0x00, 0x78, 0x00,
                              0x01, 0x61, 0x00, 0x79, 0x00,
                              0x08]);

    await writeFile (list_path (), odd);
    await make_library (make_steam (false)).add (root);

    expect (await readFile (list_path ())).toEqual (odd);
  });

  test ("a list with something else than entries is left alone", async () =>
  {
    const doc  = new vdf_object ();
    const list = new vdf_object ();

    list.set ("0", "not an entry");
    doc.set ("shortcuts", list);

    const b = Buffer.from (doc.serialize ());

    await writeFile (list_path (), b);
    await make_library (make_steam (false)).add (root);

    expect (await readFile (list_path ())).toEqual (b);
  });
});

describe ("removing and missing", () =>
{
  test ("only our entries go, with their images", async () =>
  {
    const l = make_library (make_steam (false));

    await l.add (root);

    const es = await read_entries ();
    const mine = {appid: -3, AppName: "IW4x", LaunchOptions: "-mine"};

    await write_list ([...es.map ((o) => ({
      appid:         o.number ("appid") ?? 0,
      AppName:       o.string ("AppName") ?? "",
      LaunchOptions: o.string ("LaunchOptions") ?? "",
    })), mine]);

    expect (await l.remove (root)).toEqual ({kind: "done"});
    expect ((await read_entries ()).map ((o) => o.string ("LaunchOptions")))
      .toEqual (["-mine"]);
    expect (await readdir (grid ())).toEqual ([]);
  });

  test ("missing until both entries are in every list", async () =>
  {
    const l = make_library (make_steam (false));

    expect (await l.missing ()).toBe (true);
    await l.add (root);
    expect (await l.missing ()).toBe (false);

    await mkdir (join (steam, "userdata", "456", "config"),
                 {recursive: true});
    expect (await l.missing ()).toBe (true);

    await writeFile (join (steam, "userdata", "456", "config",
                           "shortcuts.vdf"), "not key-values");
    expect (await l.missing ()).toBe (false);
  });

  test ("no Steam has nothing to add, remove, and miss", async () =>
  {
    const l = new file_steam_library ({
      xi,
      icons:            join (base, "icons"),
      art,
      find_steam_root:  (): Promise<null> => Promise.resolve (null),
      process:          make_steam (true).process,
      started_by_steam: false,
      wait:             (): Promise<void> => Promise.resolve (),
      flatpak:          make_flatpak ([]),
      access,
    });

    expect (await l.add (root)).toEqual ({kind: "done"});
    expect (await l.remove (root)).toEqual ({kind: "done"});
    expect (await l.missing ()).toBe (false);
  });
});

test ("an app id is the CRC-32 with its high bit set, kept signed", () =>
{
  let n = 0;

  while ((crc32 (`"${xi}"${String (n)}`) & 0x80000000) !== 0)
    n++;

  const c  = crc32 (`"${xi}"${String (n)}`);
  const id = app_id (xi, String (n));

  expect (id).toBeLessThan (0);
  expect (id >>> 0).toBe (c + 0x80000000);
});

describe ("a Flatpak's Steam", () =>
{
  const extracted = "APPIMAGE_EXTRACT_AND_RUN=1 %command% --play";

  test ("access first, then entries that extract the AppImage", async () =>
  {
    const s = make_steam (false);

    expect (await make_library (s, false, "flatpak").add (root))
      .toEqual ({kind: "done"});
    expect (s.calls[0]).toBe (`grant ${access.join (" ")} ${root}`);
    expect ((await read_entries ()).map ((o) => o.string ("LaunchOptions")))
      .toEqual ([`${extracted} iw4x`, `${extracted} iw4x-mm`]);
  });

  test ("refused access changes nothing", async () =>
  {
    const s = make_steam (true);
    const l = make_library (s, false, "flatpak",
                            make_flatpak (s.calls, "failed"));

    expect (await l.add (root)).toEqual ({kind: "access_refused"});
    expect (s.calls).toEqual ([`grant ${access.join (" ")} ${root}`]);
    expect (await readdir (join (steam, "userdata", "123", "config")))
      .toEqual ([]);
  });

  test ("a new grant restarts a running Steam", async () =>
  {
    await make_library (make_steam (false), false, "flatpak").add (root);

    const s = make_steam (true, 2);

    expect (await make_library (s, false, "flatpak").add (root))
      .toEqual ({kind: "done"});
    expect (s.calls.filter ((c) => c.startsWith ("shutdown") ||
                                   c.startsWith ("start"))).toEqual (
      [`shutdown ${steam}`,
       `start ${steam} ${join (root, "linux", "companion")}`]);
  });

  test ("access already there leaves a running Steam alone", async () =>
  {
    await make_library (make_steam (false), false, "flatpak").add (root);

    const s = make_steam (true);
    const l = make_library (s, false, "flatpak",
                            make_flatpak (s.calls, "unchanged"));

    expect (await l.add (root)).toEqual ({kind: "done"});
    expect (s.calls).toEqual ([`grant ${access.join (" ")} ${root}`]);
  });

  test ("removing takes the entries, then the access", async () =>
  {
    await make_library (make_steam (false), false, "flatpak").add (root);

    const s = make_steam (false);

    expect (await make_library (s, false, "flatpak").remove (root))
      .toEqual ({kind: "done"});
    expect (await read_entries ()).toEqual ([]);
    expect (s.calls.at (-1)).toBe (`revoke ${access.join (" ")} ${root}`);
  });

  test ("access that won't go back is told", async () =>
  {
    const s = make_steam (false);
    const l = make_library (s, false, "flatpak",
                            make_flatpak (s.calls, "failed"));

    expect (await l.remove (root)).toEqual ({kind: "access_refused"});
  });

  test ("either Steam's entries are ours to remove", async () =>
  {
    await make_library (make_steam (false), false, "flatpak").add (root);
    await make_library (make_steam (false)).remove (root);

    expect (await read_entries ()).toEqual ([]);
  });

  test ("a native Steam is given no access", async () =>
  {
    const s = make_steam (false);

    await make_library (s).add (root);
    await make_library (s).remove (root);

    expect (s.calls.some ((c) => c.startsWith ("grant") ||
                                 c.startsWith ("revoke"))).toBe (false);
  });
});
