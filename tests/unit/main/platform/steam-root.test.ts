import {
  expect,
  test,
} from "vitest";

import {
  find_steam_root,
  parse_reg_query,
} from "../../../../xi/main/platform/steam-root";

import type {
  steam_root_io,
} from "../../../../xi/main/platform/steam-root";

function
make_io (platform: NodeJS.Platform,
         dirs: readonly string[],
         values: Readonly<Record<string, string>> = {}): steam_root_io
{
  return {
    platform,
    home:      platform === "win32" ? "C:\\Users\\u" : "/home/u",
    registry:  (k, n) => Promise.resolve (values[`${k} ${n}`] ?? null),
    directory: (p) => Promise.resolve (dirs.includes (p)),
  };
}

test ("reg.exe's output gives the value's data", () =>
{
  const out = "\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n" +
              "    SteamExe    REG_SZ    c:/x/steam.exe\r\n" +
              "    SteamPath    REG_SZ    c:/program files (x86)/steam\r\n";

  expect (parse_reg_query (out, "SteamPath")).toBe (
    "c:/program files (x86)/steam");
  expect (parse_reg_query (out, "Missing")).toBeNull ();
});

test ("Windows: the user's key first, normalized", async () =>
{
  const io = make_io ("win32", ["c:\\steam\\userdata"],
                      {"HKCU\\Software\\Valve\\Steam SteamPath": "c:/steam"});

  expect (await find_steam_root (io)).toBe ("c:\\steam");
});

test ("Windows: the machine's key without the user's", async () =>
{
  const io = make_io (
    "win32", ["D:\\Steam\\userdata"],
    {"HKLM\\Software\\WOW6432Node\\Valve\\Steam InstallPath": "D:\\Steam"});

  expect (await find_steam_root (io)).toBe ("D:\\Steam");
});

test ("Linux: the Flatpak when there is no native Steam", async () =>
{
  const flatpak = "/home/u/.var/app/com.valvesoftware.Steam/.local/share/" +
                  "Steam";

  expect (await find_steam_root (make_io ("linux",
                                          [`${flatpak}/userdata`])))
    .toBe (flatpak);
});

test ("Linux: the native Steam first", async () =>
{
  const io = make_io ("linux", [
    "/home/u/.local/share/Steam/userdata",
    "/home/u/.var/app/com.valvesoftware.Steam/.local/share/Steam/userdata",
  ]);

  expect (await find_steam_root (io)).toBe ("/home/u/.local/share/Steam");
});

test ("a Steam nobody signed in to isn't installed", async () =>
{
  expect (await find_steam_root (make_io ("linux",
                                          ["/home/u/.steam/steam"])))
    .toBeNull ();
});
