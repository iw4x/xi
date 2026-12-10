import {
  spawn,
} from "node:child_process";

import {
  constants,
} from "node:fs";

import {
  access,
  readFile,
} from "node:fs/promises";

import {
  homedir,
} from "node:os";

import {
  delimiter,
  join,
} from "node:path";

import {
  node_steam_root_io,
} from "./steam-root";

// Whether Steam runs, and how to ask it to exit and to start it again,
// which changing the library takes (Steam writes the library from memory
// when it exits, over what we wrote).
//
// On Windows, Steam keeps the client's process id in the registry while it
// runs, which goes back to 0 when it exits. On Linux, it leaves the id in
// steam.pid, which stays after it exits, so we check that the process is
// still there.
//

export interface steam_process
{
  running (): Promise<boolean>;

  // Ask the Steam in root to exit, and to start, without waiting for it.
  //
  shutdown (root: string): Promise<void>;
  start (root: string): Promise<void>;
}

export interface steam_process_io
{
  readonly platform: NodeJS.Platform;
  readonly home:     string;
  readonly path:     string;

  readonly registry:   (key: string, name: string) => Promise<string | null>;
  readonly read_text:  (path: string) => Promise<string | null>;
  readonly alive:      (pid: number) => boolean;
  readonly executable: (path: string) => Promise<boolean>;
  readonly detach:     (file: string, args: readonly string[]) => Promise<void>;
}

const flatpak = "com.valvesoftware.Steam";

export function
make_steam_process (io: steam_process_io = node_steam_process_io)
  : steam_process
{
  // Return how to run the Steam in root: through Flatpak if that's where it
  // is, and otherwise the steam on the PATH, with the script in root as the
  // last resort.
  //
  type program_line = {file: string; args: string[]};

  const program = async (root: string): Promise<program_line | null> =>
  {
    if (io.platform === "win32")
      return {file: join (root, "steam.exe"), args: []};

    if (root.includes (`/${flatpak}/`))
      return {file: "flatpak", args: ["run", flatpak]};

    for (const d of io.path.split (delimiter))
    {
      const f = join (d, "steam");

      if (d !== "" && await io.executable (f))
        return {file: f, args: []};
    }

    const sh = join (root, "steam.sh");
    return await io.executable (sh) ? {file: sh, args: []} : null;
  };

  const run = async (root: string, args: readonly string[]): Promise<void> =>
  {
    const p = await program (root);

    if (p === null)
      throw new Error (`no way to run the Steam in ${root}`);

    await io.detach (p.file, [...p.args, ...args]);
  };

  return {
    running: async (): Promise<boolean> =>
    {
      if (io.platform === "win32")
      {
        const v = await io.registry (
          "HKCU\\Software\\Valve\\Steam\\ActiveProcess", "pid");

        return v !== null && Number (v) !== 0;
      }

      for (const f of [
        join (io.home, ".steam", "steam.pid"),
        join (io.home, ".var", "app", flatpak, ".steam", "steam.pid"),
      ])
      {
        const pid = Number ((await io.read_text (f))?.trim () ?? "");

        if (Number.isInteger (pid) && pid > 0 && io.alive (pid))
          return true;
      }

      return false;
    },

    shutdown: (root) => run (root, ["-shutdown"]),
    start:    (root) => run (root, []),
  };
}

export const node_steam_process_io: steam_process_io = {
  platform: process.platform,
  home:     homedir (),
  path:     process.env["PATH"] ?? "",
  registry: node_steam_root_io.registry,

  read_text: async (path) =>
  {
    try
    {
      return await readFile (path, "utf8");
    }
    catch
    {
      return null;
    }
  },

  // Signal 0 only checks that the process is there. EPERM means that it
  // is, but isn't ours to signal.
  //
  alive: (pid) =>
  {
    try
    {
      process.kill (pid, 0);
      return true;
    }
    catch (e)
    {
      return e instanceof Error && "code" in e && e.code === "EPERM";
    }
  },

  executable: async (path) =>
  {
    try
    {
      await access (path, constants.X_OK);
      return true;
    }
    catch
    {
      return false;
    }
  },

  // Start the program detached, so that it outlives us. Resolve once it
  // has started, and reject if it couldn't.
  //
  detach: (file, args) => new Promise ((resolve, reject) =>
  {
    const c = spawn (file, args, {detached:    true,
                                  stdio:       "ignore",
                                  windowsHide: true});

    c.once ("error", reject);
    c.once ("spawn", () =>
    {
      c.unref ();
      resolve ();
    });
  }),
};
