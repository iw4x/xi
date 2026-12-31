import {
  describe,
  expect,
  test,
} from "vitest";

import {
  make_launch,
  rank_protons,
} from "../../../../xi/main/operations/launch";

import {
  installed,
} from "../core/fixtures";

import type {
  command,
  launch_deps,
} from "../../../../xi/main/operations/launch";

import type {
  steam_root,
} from "../../../../xi/main/platform/steam-root";

import type {
  client,
} from "../../../../xi/shared/view";

interface system
{
  platform?:         "win32" | "linux";
  files?:            readonly string[];
  protons?:          readonly string[];
  steam?:            string | null;
  kind?:             "native" | "flatpak";
  deck?:             boolean;
  started_by_steam?: boolean;
  wine?:             string | null;

  probes?:           readonly number[];

  refused?:          readonly string[];

  running?:          readonly boolean[];

  companion?:        boolean;
  active?:           readonly boolean[];
  locked?:           boolean;
}

interface fake
{
  readonly deps: launch_deps;
  readonly log:  string[];
}

const root        = "/games/iw4x";
const steam       = "/home/u/.steam/steam";
const exe         = `${root}/iw4x.exe`;
const windows     = {...installed, root: "C:\\Games\\IW4x"};
const windows_exe = "C:\\Games\\IW4x\\iw4x.exe";
const proton      = `${steam}/steamapps/common/Proton 9.0/proton`;
const companion   = `${root}/linux/companion`;
const own         = `${root}/linux/proton/proton`;
const entry       = `${root}/linux/runtime/_v2-entry-point`;

function
ignore (): void
{
}

function
describe_command (c: command): string
{
  return [c.file, ...c.args].join (" ");
}

function
make_fake (y: system): fake
{
  const log: string[] = [];
  const probes  = [...(y.probes ?? [])];
  const running = [...(y.running ?? [])];
  const active  = [...(y.active ?? [])];
  const files   = new Set ([
    exe,
    windows_exe,
    ...(y.files ?? []),
    ...(y.protons ?? ["Proton 9.0"]).map (
      (n) => `${steam}/steamapps/common/${n}/proton`),
  ]);

  return {
    log,
    deps: {
      platform:         y.platform ?? "linux",
      env:              {HOME: "/home/u"},
      started_by_steam: y.started_by_steam ?? false,
      log:              {debug: ignore, info: ignore, warn: ignore,
                         error: ignore},

      find_steam_root: (): Promise<steam_root | null> => Promise.resolve (
        y.steam === null
          ? null
          : {path: y.steam ?? steam, kind: y.kind ?? "native"}),
      exists:          (p): Promise<boolean> =>
        Promise.resolve (files.has (p)),
      list:            (): Promise<readonly string[]> => Promise.resolve (
        [...(y.protons ?? ["Proton 9.0"]), "Half-Life"]),
      make_dir:        (d): Promise<void> =>
      {
        log.push (`mkdir ${d}`);
        return Promise.resolve ();
      },
      write_text:      (p, t): Promise<void> =>
      {
        log.push (`write ${p} ${t}`);
        return Promise.resolve ();
      },
      start:           (c): Promise<void> =>
      {
        log.push (`start ${describe_command (c)}`);

        return (y.refused ?? []).includes (c.file)
          ? Promise.reject (new Error ("ENOENT"))
          : Promise.resolve ();
      },
      run:             (c): Promise<number> =>
      {
        log.push (`run ${describe_command (c)}`);
        return Promise.resolve (probes.shift () ?? 0);
      },
      is_deck:         (): Promise<boolean> =>
        Promise.resolve (y.deck ?? false),
      steam_running:   (): Promise<boolean> =>
      {
        log.push ("pgrep");
        return Promise.resolve (running.shift () ?? true);
      },
      is_file:         (p): Promise<boolean> =>
        Promise.resolve (y.companion === true && p === companion),
      make_executable: (p): Promise<void> =>
      {
        log.push (`chmod ${p}`);

        return y.locked === true
          ? Promise.reject (new Error ("EPERM"))
          : Promise.resolve ();
      },
      companion_active: (): Promise<boolean> =>
      {
        log.push ("companion?");
        return Promise.resolve (active.shift () ?? false);
      },
      which:           (): Promise<string | null> => Promise.resolve (
        y.wine === undefined ? "/usr/bin/wine" : y.wine),
      wait:            (ms): Promise<void> =>
      {
        log.push (`wait ${String (ms)}`);
        return Promise.resolve ();
      },
    },
  };
}

const sig = new AbortController ().signal;

async function
launch (f: fake, c: client = "iw4x"): Promise<unknown>
{
  const i = f.deps.platform === "win32" ? windows : installed;

  return make_launch (f.deps) ({installation: i, client: c}, sig, () => {});
}

const done = {kind: "done", value: null};

test ("the Protons rank Experimental first, then newest first", () =>
{
  expect (rank_protons (["Proton 8.0-5", "Proton Hotfix", "Proton 10.0",
                         "Proton - Experimental", "Proton 9.0",
                         "Proton 8.0-3"]))
    .toEqual (["Proton - Experimental", "Proton 10.0", "Proton 9.0",
               "Proton 8.0-5", "Proton 8.0-3", "Proton Hotfix"]);
});

test ("Windows starts the executable itself", async () =>
{
  const f = make_fake ({platform: "win32"});

  expect (await launch (f)).toEqual (done);
  expect (f.log).toEqual ([`start ${windows_exe}`]);
});

test ("a client that isn't there is XI-5001", async () =>
{
  const f = make_fake ({platform: "win32"});

  expect (await launch (f, "iw4x_mm")).toEqual (
    {kind: "failed", failure: {code: "XI-5001", class: "other"}});
});

test ("a client that won't start is XI-5002", async () =>
{
  const f = make_fake ({platform: "win32", refused: [windows_exe]});

  expect (await launch (f)).toEqual (
    {kind: "failed", failure: {code: "XI-5002", class: "other"}});
});

describe ("Proton", () =>
{
  const probe = `${root}/iw4x-steam.exe`;

  test ("starts the client once the probe finds Steam", async () =>
  {
    const f = make_fake ({files: [probe], protons: ["Proton 8.0-5",
                                                    "Proton 9.0"]});

    expect (await launch (f)).toEqual (done);
    expect (f.log).toEqual ([
      `mkdir ${steam}/steamapps/compatdata/10190`,
      `write ${root}/steam_appid.txt 10190`,
      `run ${proton} run ${probe} check`,
      `start ${proton} run ${exe}`,
    ]);
  });

  test ("starts Steam when the probe doesn't find it", async () =>
  {
    const f = make_fake ({files: [probe], probes: [1, 1]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.slice (2)).toEqual ([
      `run ${proton} run ${probe} check`,
      "start steam",
      "wait 5000",
      `run ${proton} run ${probe} check`,
      `start ${proton} run ${exe}`,
    ]);
  });

  test ("starts Steam without a probe to ask", async () =>
  {
    const f = make_fake ({});

    expect (await launch (f)).toEqual (done);
    expect (f.log.slice (2)).toEqual ([
      "start steam",
      "wait 5000",
      `start ${proton} run ${exe}`,
    ]);
  });

  test ("leaves a Steam that started Xi alone", async () =>
  {
    const f = make_fake ({files: [probe], probes: [1],
                          started_by_steam: true});

    expect (await launch (f)).toEqual (done);
    expect (f.log.slice (2)).toEqual ([`start ${proton} run ${exe}`]);
  });

  test ("passes Steam's environment to the client", async () =>
  {
    const f = make_fake ({files: [probe]});
    let env: command["env"] = {};

    await make_launch ({...f.deps, start: (c) =>
    {
      env = c.env;
      return Promise.resolve ();
    }}) ({installation: installed, client: "iw4x"}, sig, () => {});

    expect (env).toEqual ({
      HOME:                             "/home/u",
      SteamAppId:                       "10190",
      SteamGameId:                      "10190",
      STEAM_COMPAT_DATA_PATH:           `${steam}/steamapps/compatdata/10190`,
      STEAM_COMPAT_CLIENT_INSTALL_PATH: steam,
    });
  });

  test ("runs in the Steam Linux Runtime on the Deck", async () =>
  {
    const f = make_fake ({deck: true, running: [false, true]});
    let env: command["env"] = {};

    const r = await make_launch ({...f.deps, start: (c) =>
    {
      f.log.push (`start ${describe_command (c)}`);
      env = c.env;
      return Promise.resolve ();
    }}) ({installation: installed, client: "iw4x"}, sig, () => {});

    expect (r).toEqual (done);
    expect (env["PROTON_FORCE_LARGE_ADDRESS_AWARE"]).toBe ("1");
    expect (f.log.slice (2)).toEqual ([
      "pgrep",
      "start steam",
      "wait 5000",
      "pgrep",
      `start ${steam}/ubuntu12_32/reaper SteamLaunch AppId=10190 -- ` +
        `${steam}/ubuntu12_32/steam-launch-wrapper -- ` +
        `${steam}/steamapps/common/SteamLinuxRuntime_sniper/` +
        "_v2-entry-point --verb=waitforexitandrun -- " +
        `${proton} waitforexitandrun ${exe}`,
    ]);
  });

  test ("restarts Steam through Companion for its module", async () =>
  {
    const f = make_fake ({files: [probe],
                          companion: true,
                          active: [false, false, true]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.slice (2)).toEqual ([
      "companion?",
      `chmod ${companion}`,
      `start ${companion} --steam`,
      "companion?",
      "wait 500",
      "companion?",
      `run ${proton} run ${probe} check`,
      `start ${proton} run ${exe}`,
    ]);
  });

  test ("leaves Steam alone when Companion is active", async () =>
  {
    const f = make_fake ({files: [probe], companion: true, active: [true]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.slice (2)).toEqual ([
      "companion?",
      `run ${proton} run ${probe} check`,
      `start ${proton} run ${exe}`,
    ]);
  });

  test ("leaves a Steam that started Xi without Companion alone", async () =>
  {
    const f = make_fake ({files: [probe],
                          companion: true,
                          started_by_steam: true});

    expect (await launch (f)).toEqual (done);
    expect (f.log.slice (2)).toEqual (["companion?",
                                       `start ${proton} run ${exe}`]);
  });

  test ("starts the client when Companion never comes up", async () =>
  {
    const f = make_fake ({files: [probe], companion: true});

    expect (await launch (f)).toEqual (done);
    expect (f.log.filter ((l) => l === "wait 500")).toHaveLength (360);
    expect (f.log.at (-1)).toBe (`start ${proton} run ${exe}`);
  });

  test ("starts the client when Companion won't start", async () =>
  {
    const f = make_fake ({files: [probe],
                          companion: true,
                          refused: [companion]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.slice (2, 5)).toEqual (["companion?",
                                          `chmod ${companion}`,
                                          `start ${companion} --steam`]);
    expect (f.log.at (-1)).toBe (`start ${proton} run ${exe}`);
  });

  test ("starts Steam through Companion when the probe fails", async () =>
  {
    const f = make_fake ({files: [probe],
                          companion: true,
                          probes: [1, 0],
                          active: [true, true]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.slice (2)).toEqual ([
      "companion?",
      `run ${proton} run ${probe} check`,
      `chmod ${companion}`,
      `start ${companion} --steam`,
      "companion?",
      "wait 5000",
      `run ${proton} run ${probe} check`,
      `start ${proton} run ${exe}`,
    ]);
  });

  test ("starts Companion even when its bits can't be set", async () =>
  {
    const f = make_fake ({files: [probe],
                          companion: true,
                          locked: true,
                          active: [false, true]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.slice (2, 5)).toEqual (["companion?",
                                          `chmod ${companion}`,
                                          `start ${companion} --steam`]);
  });

  test ("never uses Companion with the Flatpak Steam", async () =>
  {
    const flatpak = "/home/u/.var/app/com.valvesoftware.Steam/.local/share/" +
                    "Steam";
    const f = make_fake ({steam: flatpak,
                          kind: "flatpak",
                          companion: true,
                          files: [`${flatpak}/steamapps/common/Proton 9.0/` +
                                  "proton"]});

    expect (await launch (f)).toEqual (done);
    expect (f.log).not.toContain ("companion?");
    expect (f.log).toContain ("start flatpak run com.valvesoftware.Steam");
    expect (f.log).not.toContain ("start steam");
  });

  const three = "tries Steam three times on the Deck, then starts anyway";

  test (three, async () =>
  {
    const f = make_fake ({deck: true, running: [false, false, false]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.filter ((l) => l === "start steam")).toHaveLength (3);
  });
});

describe ("Wine", () =>
{
  test ("runs the client without a Proton", async () =>
  {
    const f = make_fake ({protons: []});

    expect (await launch (f)).toEqual (done);
    expect (f.log).toEqual ([`start /usr/bin/wine ${exe}`]);
  });

  test ("runs the client without Steam", async () =>
  {
    const f = make_fake ({steam: null});

    expect (await launch (f)).toEqual (done);
    expect (f.log).toEqual ([`start /usr/bin/wine ${exe}`]);
  });

  test ("runs the client when Proton won't start", async () =>
  {
    const f = make_fake ({refused: [proton]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.at (-1)).toBe (`start /usr/bin/wine ${exe}`);
  });

  test ("missing too is XI-5003", async () =>
  {
    const f = make_fake ({protons: [], wine: null});

    expect (await launch (f)).toEqual (
      {kind: "failed", failure: {code: "XI-5003", class: "other"}});
  });
});

describe ("the installation's own Proton", () =>
{
  const own_run = `start ${entry} --verb=waitforexitandrun -- ` +
                  `${own} waitforexitandrun ${exe}`;

  test ("runs the client without Steam", async () =>
  {
    const f = make_fake ({steam: null, files: [own, entry]});

    expect (await launch (f)).toEqual (done);
    expect (f.log).toEqual ([
      `mkdir ${root}/.xi/prefix`,
      `write ${root}/steam_appid.txt 10190`,
      own_run,
    ]);
  });

  test ("runs the client when Steam has no Proton", async () =>
  {
    const f = make_fake ({protons: [], files: [own, entry]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.at (-1)).toBe (own_run);
  });

  test ("gives way to Steam's Proton when there is one", async () =>
  {
    const f = make_fake ({files: [own, entry, `${root}/iw4x-steam.exe`]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.at (-1)).toBe (`start ${proton} run ${exe}`);
    expect (f.log.some ((l) => l.startsWith (`start ${entry}`))).toBe (false);
  });

  test ("passes umu-launcher's environment", async () =>
  {
    const f = make_fake ({steam: null, files: [own, entry]});
    let env: command["env"] = {};

    await make_launch ({...f.deps, start: (c) =>
    {
      env = c.env;
      return Promise.resolve ();
    }}) ({installation: installed, client: "iw4x"}, sig, () => {});

    const tools = `${root}/linux/proton:${root}/linux/runtime`;

    expect (env).toEqual ({
      HOME:                             "/home/u",
      SteamAppId:                       "10190",
      SteamGameId:                      "10190",
      STEAM_COMPAT_DATA_PATH:           `${root}/.xi/prefix`,
      STEAM_COMPAT_CLIENT_INSTALL_PATH: "",
      STEAM_COMPAT_INSTALL_PATH:        root,
      STEAM_COMPAT_TOOL_PATHS:          tools,
      STEAM_COMPAT_MOUNTS:              tools,
      UMU_ID:                           "umu-10190",
      PROTON_FORCE_LARGE_ADDRESS_AWARE: "1",
    });
  });

  test ("without its runtime, Wine runs the client", async () =>
  {
    const f = make_fake ({steam: null, files: [own]});

    expect (await launch (f)).toEqual (done);
    expect (f.log).toEqual ([`start /usr/bin/wine ${exe}`]);
  });

  test ("that won't start, Wine runs the client", async () =>
  {
    const f = make_fake ({steam: null, files: [own, entry],
                          refused: [entry]});

    expect (await launch (f)).toEqual (done);
    expect (f.log.at (-1)).toBe (`start /usr/bin/wine ${exe}`);
  });
});

test ("a root that can't be written is classified", async () =>
{
  const f = make_fake ({});
  const e = Object.assign (new Error ("EACCES"), {code: "EACCES"});

  const r = await make_launch ({...f.deps,
                                write_text: () => Promise.reject (e)}) (
    {installation: installed, client: "iw4x"}, sig, () => {});

  expect (r).toEqual (
    {kind: "failed", failure: {code: "XI-3001", class: "other"}});
});
