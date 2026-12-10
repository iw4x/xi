import {
  join,
} from "node:path";

import {
  classify_error,
} from "./classify";

import type {
  client,
  failure,
} from "../../shared/view";

import type {
  installation,
  logger,
  operation,
} from "../core/contract";

// Start the client in the installation's root, detached so that it outlives
// Xi, and be done once its process has started. Windows runs the executable
// itself. Linux runs it through Steam's Proton, since IW4x is a Windows
// program that needs the Steam API, which works only through Proton and
// only while the native Steam client runs. Without a Proton that starts,
// Wine runs it. It isn't cancellable.
//
// What we know of Proton comes from the IW4x launcher, which started IW4x
// this way for its users.
//

export interface launch_input
{
  readonly installation: installation;
  readonly client:       client;
}

// A process to start, run and wait for.
//
export interface command
{
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd:  string;
  readonly env:  Readonly<Record<string, string | undefined>>;
}

export interface launch_deps
{
  readonly platform: "win32" | "linux";
  readonly env:      Readonly<Record<string, string | undefined>>;
  readonly log:      logger;

  // Whether Steam started Xi (SteamGameId set), in which case it runs.
  //
  readonly started_by_steam: boolean;

  readonly find_steam_root: () => Promise<string | null>;
  readonly exists:          (path: string) => Promise<boolean>;

  // Return the names in the directory, none when there is none.
  //
  readonly list:       (dir: string) => Promise<readonly string[]>;
  readonly make_dir:   (dir: string) => Promise<void>;
  readonly write_text: (path: string, text: string) => Promise<void>;

  // Start the command detached, resolving once its process has started
  // and rejecting when it can't.
  //
  readonly start: (c: command) => Promise<void>;

  // Run the command to its end, and return its exit code, which is not 0
  // when it can't run, and when it takes too long.
  //
  readonly run: (c: command) => Promise<number>;

  readonly is_deck:       () => Promise<boolean>;
  readonly steam_running: () => Promise<boolean>;

  // Return the program's path on PATH, null if it isn't there.
  //
  readonly which: (name: string) => Promise<string | null>;
  readonly wait:  (ms: number) => Promise<void>;
}

// The executables of the clients, as the CDN installs them.
//
const executables: {readonly [c in client]: string} = {
  iw4x:    "iw4x.exe",
  iw4x_mm: "iw4x (mm).exe",
};

// MW2 multiplayer, which the client runs as.
//
const app_id = "10190";

// The Steam probe of the steam-helper component. Proton runs every program
// through its own steam.exe, which takes a program of that name for itself,
// hence the name.
//
const probe = "iw4x-steam.exe";

const steam_wait_ms = 5000;

type failed = {readonly kind: "failed"; readonly failure: failure};
type done   = {readonly kind: "done"; readonly value: null};

const done: done = {kind: "done", value: null};

const not_there:   failed = {kind:    "failed",
                             failure: {code: "XI-5001", class: "other"}};
const not_started: failed = {kind:    "failed",
                             failure: {code: "XI-5002", class: "other"}};
const no_runner:   failed = {kind:    "failed",
                             failure: {code: "XI-5003", class: "other"}};

// Return the version in a Proton directory's name: its first number with
// the dots and dashes after it (Proton 9.0, Proton 8.0-5), as numbers, and
// null for one without (Proton Hotfix).
//
function
version_of (name: string): readonly number[] | null
{
  const m = /\d+(?:[.-]\d+)*/.exec (name);

  return m === null ? null : m[0].split (/[.-]/).map (Number);
}

// Return the Protons' directory names, best first: Experimental, which
// usually has the latest fixes, then the numbered releases, newest first,
// then everything without a number, which Valve means for a few games only
// (Proton Hotfix, which Steam downloads on its own).
//
export function
rank_protons (names: readonly string[]): string[]
{
  const rank = (n: string): number =>
    n === "Proton - Experimental" ? 0 : version_of (n) !== null ? 1 : 2;

  const newer = (a: string, b: string): number =>
  {
    const x = version_of (a) ?? [];
    const y = version_of (b) ?? [];

    for (let i = 0; i < Math.max (x.length, y.length); i++)
    {
      const d = (y[i] ?? 0) - (x[i] ?? 0);

      if (d !== 0)
        return d;
    }

    return a.localeCompare (b);
  };

  return [...names].sort ((a, b) => rank (a) - rank (b) || newer (a, b));
}

export function
make_launch (
  deps: launch_deps
): operation<launch_input, null, never, failure>
{
  // Start the command, returning whether it started, logged when not.
  //
  const started = async (c: command): Promise<boolean> =>
  {
    try
    {
      await deps.start (c);
      return true;
    }
    catch (e)
    {
      deps.log.error ("unable to start a process", e, {file: c.file});
      return false;
    }
  };

  // Start Steam, which a failure to start doesn't stop us over.
  //
  const start_steam = async (root: string): Promise<void> =>
  {
    await started ({file: "steam", args: [], cwd: root, env: deps.env});
    await deps.wait (steam_wait_ms);
  };

  // Run the client through Wine, the last resort, which fails with
  // XI-5003 when there is no Wine either.
  //
  const through_wine = async (root: string,
                              exe: string): Promise<done | failed> =>
  {
    const wine = await deps.which ("wine");

    if (wine === null)
      return no_runner;

    return await started ({file: wine, args: [exe], cwd: root, env: deps.env})
      ? done
      : not_started;
  };

  // Return the best Proton in Steam's library, null if there is none.
  //
  const find_proton = async (steam: string): Promise<string | null> =>
  {
    const common = join (steam, "steamapps", "common");
    const names  = (await deps.list (common))
      .filter ((n) => n.startsWith ("Proton"));

    for (const n of rank_protons (names))
    {
      const p = join (common, n, "proton");

      if (await deps.exists (p))
        return p;
    }

    return null;
  };

  return async (x) =>
  {
    const root = x.installation.root;
    const exe  = join (root, executables[x.client]);

    try
    {
      if (!await deps.exists (exe))
        return not_there;

      // Windows runs the executable itself.
      //
      if (deps.platform === "win32")
      {
        return await started ({file: exe, args: [], cwd: root, env: deps.env})
          ? done
          : not_started;
      }

      // Find the best Proton in Steam's library.
      //
      const steam  = await deps.find_steam_root ();
      const proton = steam === null ? null : await find_proton (steam);

      if (steam === null || proton === null)
      {
        deps.log.info ("no proton, so wine runs the client");
        return await through_wine (root, exe);
      }

      // Set up what Proton and the Steam API need: the Wine prefix where
      // Steam would put MW2's, Steam's directory, the app id (which names
      // Proton's log), and steam_appid.txt in the root, without which the
      // client's SteamAPI_Init () fails when Steam didn't start it.
      //
      const deck   = await deps.is_deck ();
      const prefix = join (steam, "steamapps", "compatdata", app_id);

      await deps.make_dir (prefix);
      await deps.write_text (join (root, "steam_appid.txt"), app_id);

      const env = {
        ...deps.env,
        SteamAppId:                       app_id,
        SteamGameId:                      app_id,
        STEAM_COMPAT_DATA_PATH:           prefix,
        STEAM_COMPAT_CLIENT_INSTALL_PATH: steam,

        // Without it, MW2, a 32-bit program, seems to run out of address
        // space on the Deck.
        //
        ...(deck ? {PROTON_FORCE_LARGE_ADDRESS_AWARE: "1"} : {}),
      };

      // Make sure Steam runs. The probe exits with 0 only when it
      // initializes the Steam API. It usually fails on the Deck, apparently
      // for want of the .NET runtimes the Steam API expects in the prefix,
      // so there we look for Steam's process. A Steam that started us runs,
      // whatever they say, and the client starts either way: without
      // Steam it still beats no client.
      //
      if (!deps.started_by_steam)
      {
        if (deck)
        {
          for (let i = 0; i < 3 && !await deps.steam_running (); i++)
            await start_steam (root);
        }
        else
        {
          const p = join (root, probe);
          const check = (): Promise<number> =>
            deps.run ({file: proton,
                       args: ["run", p, "check"],
                       cwd:  root,
                       env});

          if (!await deps.exists (p) || await check () !== 0)
          {
            await start_steam (root);

            if (await deps.exists (p) && await check () !== 0)
              deps.log.warn ("steam isn't running, starting the client anyway");
          }
        }
      }

      // Start the client. On the Deck, it runs in the Steam Linux Runtime
      // container, as Steam runs its games: the reaper watches the process
      // tree, the launch wrapper sets up the libraries, and the container's
      // entry point switches into it, where Proton runs the client.
      //
      const c: command = deck
        ? {file: join (steam, "ubuntu12_32", "reaper"),
           args: ["SteamLaunch", `AppId=${app_id}`, "--",
                  join (steam, "ubuntu12_32", "steam-launch-wrapper"), "--",
                  join (steam, "steamapps", "common",
                        "SteamLinuxRuntime_sniper", "_v2-entry-point"),
                  "--verb=waitforexitandrun", "--",
                  proton, "waitforexitandrun", exe],
           cwd:  root,
           env}
        : {file: proton, args: ["run", exe], cwd: root, env};

      if (await started (c))
        return done;

      deps.log.info ("proton wouldn't start, so wine runs the client");
      return await through_wine (root, exe);
    }
    catch (e)
    {
      return {kind: "failed", failure: classify_error (e)};
    }
  };
}
