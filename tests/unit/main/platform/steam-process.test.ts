import {
  expect,
  test,
} from "vitest";

import {
  make_steam_process,
} from "../../../../xi/main/platform/steam-process";

import type {
  steam_process_io,
} from "../../../../xi/main/platform/steam-process";

import type {
  steam_root,
} from "../../../../xi/main/platform/steam-root";

interface fake
{
  readonly io:       steam_process_io;
  readonly detached: string[];
}

function
make_io (platform: NodeJS.Platform,
         o: {readonly pid?:   string;
             readonly files?: Readonly<Record<string, string>>;
             readonly alive?: readonly number[];
             readonly exes?:  readonly string[]} = {}): fake
{
  const detached: string[] = [];

  return {
    detached,
    io: {
      platform,
      home:       "/home/u",
      path:       "/usr/local/bin:/usr/bin",
      registry:   (k, n) => Promise.resolve (
        k === "HKCU\\Software\\Valve\\Steam\\ActiveProcess" && n === "pid"
          ? o.pid ?? null
          : null),
      read_text:  (p) => Promise.resolve (o.files?.[p] ?? null),
      alive:      (pid) => (o.alive ?? []).includes (pid),
      executable: (p) => Promise.resolve ((o.exes ?? []).includes (p)),
      detach:     (f, args): Promise<void> =>
      {
        detached.push ([f, ...args].join (" "));
        return Promise.resolve ();
      },
    },
  };
}

const native_steam: steam_root = {path: "/home/u/.local/share/Steam",
                                  kind: "native"};

const flatpak_steam: steam_root = {
  path: "/home/u/.var/app/com.valvesoftware.Steam/.local/share/Steam",
  kind: "flatpak",
};

test ("Windows: Steam runs while its pid isn't 0", async () =>
{
  expect (await make_steam_process (make_io ("win32", {pid: "0x1f40"}).io)
    .running ()).toBe (true);
  expect (await make_steam_process (make_io ("win32", {pid: "0x0"}).io)
    .running ()).toBe (false);
  expect (await make_steam_process (make_io ("win32").io).running ())
    .toBe (false);
});

test ("Linux: Steam runs while its pid file's process does", async () =>
{
  const flatpak = "/home/u/.var/app/com.valvesoftware.Steam/.steam/steam.pid";

  expect (await make_steam_process (make_io ("linux", {
    files: {"/home/u/.steam/steam.pid": "77\n", [flatpak]: "88"},
    alive: [88],
  }).io).running ()).toBe (true);

  expect (await make_steam_process (make_io ("linux", {
    files: {"/home/u/.steam/steam.pid": "77\n"},
  }).io).running ()).toBe (false);
});

test.each ([
  {what: "the Flatpak",
   root: flatpak_steam,
   exes: ["/usr/bin/steam"],
   line: "flatpak run com.valvesoftware.Steam -shutdown"},
  {what: "the steam on the PATH",
   root: native_steam,
   exes: ["/usr/bin/steam", "/home/u/.local/share/Steam/steam.sh"],
   line: "/usr/bin/steam -shutdown"},
  {what: "the root's script",
   root: native_steam,
   exes: ["/home/u/.local/share/Steam/steam.sh"],
   line: "/home/u/.local/share/Steam/steam.sh -shutdown"},
]) ("Linux: $what is asked to exit", async ({root, exes, line}) =>
{
  const f = make_io ("linux", {exes});

  await make_steam_process (f.io).shutdown (root);

  expect (f.detached).toEqual ([line]);
});

test ("Linux: no way to run Steam fails", async () =>
{
  await expect (make_steam_process (make_io ("linux").io).start (
    {path: "/s", kind: "native"}, null)).rejects.toThrow ();
});

test ("Linux: Steam starts through Companion when it is there", async () =>
{
  const c = "/games/iw4x/linux/companion";
  const f = make_io ("linux", {exes: ["/usr/bin/steam", c]});

  await make_steam_process (f.io).start (native_steam, c);

  expect (f.detached).toEqual ([`${c} --steam`]);
});

test ("Linux: Steam starts itself without Companion", async () =>
{
  const f = make_io ("linux", {exes: ["/usr/bin/steam"]});

  await make_steam_process (f.io).start (native_steam,
                                         "/games/iw4x/linux/companion");

  expect (f.detached).toEqual (["/usr/bin/steam"]);
});

test ("Linux: the Flatpak never starts through Companion", async () =>
{
  const c = "/games/iw4x/linux/companion";
  const f = make_io ("linux", {exes: [c]});

  await make_steam_process (f.io).start (flatpak_steam, c);

  expect (f.detached).toEqual (["flatpak run com.valvesoftware.Steam"]);
});

test ("Windows: steam.exe in the root starts", async () =>
{
  const f = make_io ("win32");

  await make_steam_process (f.io).start ({path: "C:\\Steam", kind: "native"},
                                         null);

  expect (f.detached).toEqual (["C:\\Steam\\steam.exe"]);
});
