import {
  execFile,
} from "node:child_process";

import {
  stat,
} from "node:fs/promises";

import {
  homedir,
} from "node:os";

import {
  posix,
  win32,
} from "node:path";

import {
  promisify,
} from "node:util";

// Steam's directory on this machine, for the Steam library entries, which
// go into each account's shortcuts.vdf under userdata/.
//
// On Windows, Steam says where it is in the registry: SteamPath in the
// user's key, and InstallPath in the machine's key, which its installer
// writes. The installer is a 32-bit program, so on a 64-bit Windows the
// key ends up under WOW6432Node. On Linux, we look where the distributions'
// packages and the Flatpak put it.
//

// What finding Steam touches, which a test replaces.
//
export interface steam_root_io
{
  readonly platform: NodeJS.Platform;
  readonly home:     string;

  // Return the registry value, null if there is none.
  //
  readonly registry:  (key: string, name: string) => Promise<string | null>;
  readonly directory: (path: string) => Promise<boolean>;
}

const flatpak = "com.valvesoftware.Steam";

// Return the directories where Steam may be, in the order we look.
//
async function
candidates (io: steam_root_io): Promise<string[]>
{
  if (io.platform === "win32")
  {
    const r: string[] = [];

    for (const [k, n] of [
      ["HKCU\\Software\\Valve\\Steam",             "SteamPath"],
      ["HKLM\\Software\\WOW6432Node\\Valve\\Steam", "InstallPath"],
    ] as const)
    {
      // SteamPath comes with forward slashes.
      //
      const v = await io.registry (k, n);

      if (v !== null && v !== "")
        r.push (win32.normalize (v));
    }

    return r;
  }

  const h = io.home;

  return [
    posix.join (h, ".steam", "steam"),
    posix.join (h, ".steam", "root"),
    posix.join (h, ".local", "share", "Steam"),
    posix.join (h, ".var", "app", flatpak, ".local", "share", "Steam"),
  ];
}

// Return Steam's directory, null if Steam isn't installed. It counts as
// installed once an account has signed in, which is when userdata/ exists,
// since that is where the Steam library entries go.
//
export async function
find_steam_root (io: steam_root_io = node_steam_root_io)
  : Promise<string | null>
{
  const path = io.platform === "win32" ? win32 : posix;

  for (const d of await candidates (io))
  {
    if (await io.directory (path.join (d, "userdata")))
      return d;
  }

  return null;
}

// Return the value's data from reg.exe query's output, which has a line
// like this for it, the fields separated by four spaces:
//
//   SteamPath    REG_SZ    c:/program files (x86)/steam
//
export function
parse_reg_query (stdout: string, name: string): string | null
{
  for (const l of stdout.split (/\r?\n/))
  {
    const m = /^\s*(.+?) {4}(REG_[A-Z_]+) {4}(.*)$/.exec (l);

    if (m?.[1] === name)
      return m[3] ?? null;
  }

  return null;
}

export const node_steam_root_io: steam_root_io = {
  platform: process.platform,
  home:     homedir (),

  // There is no registry API in Node, so we ask reg.exe, which fails when
  // the key or the value isn't there.
  //
  registry: async (key, name) =>
  {
    try
    {
      const {stdout} = await promisify (execFile) (
        "reg.exe", ["query", key, "/v", name],
        {windowsHide: true, timeout: 15_000});

      return parse_reg_query (stdout, name);
    }
    catch
    {
      return null;
    }
  },

  directory: async (path) =>
  {
    try
    {
      return (await stat (path)).isDirectory ();
    }
    catch
    {
      return false;
    }
  },
};
