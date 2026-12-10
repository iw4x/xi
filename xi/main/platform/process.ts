import {
  execFile,
  spawn,
} from "node:child_process";

import {
  access,
  constants,
  readFile,
} from "node:fs/promises";

import {
  delimiter,
  join,
} from "node:path";

// Processes, the way starting a client needs them: started detached, run to
// their end, and found on PATH, and what tells the Steam Deck and a running
// Steam apart.
//

export interface process_command
{
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd:  string;
  readonly env:  Readonly<Record<string, string | undefined>>;
}

// Start the command detached, so that it outlives us, with nothing of ours
// on its standard streams. Resolve once its process has started (Node's
// spawn event), and reject when it can't (the error event).
//
export function
start_detached (c: process_command): Promise<void>
{
  return new Promise ((resolve, reject) =>
  {
    const p = spawn (c.file, c.args, {cwd:         c.cwd,
                                      env:         c.env,
                                      detached:    true,
                                      stdio:       "ignore",
                                      windowsHide: false});

    p.once ("spawn", () =>
    {
      p.unref ();
      resolve ();
    });

    p.once ("error", reject);
  });
}

// Run the command to its end and return its exit code: -1 when it can't
// run, and when it takes longer than the time given, in which case it is
// killed.
//
export function
run_to_end (c: process_command, timeout_ms: number): Promise<number>
{
  return new Promise ((resolve) =>
  {
    execFile (c.file, c.args, {cwd:         c.cwd,
                               env:         c.env,
                               timeout:     timeout_ms,
                               windowsHide: true},
              (e) =>
              {
                if (e === null)
                  resolve (0);
                else
                  resolve (typeof e.code === "number" ? e.code : -1);
              });
  });
}

// Return the program's path on the PATH given, null if it isn't there.
//
export async function
which (name: string, path: string | undefined): Promise<string | null>
{
  for (const d of (path ?? "").split (delimiter))
  {
    if (d === "")
      continue;

    const p = join (d, name);

    try
    {
      await access (p, constants.X_OK);
      return p;
    }
    catch
    {
      // Not here.
    }
  }

  return null;
}

// Return true if the os-release text is SteamOS's, which identifies itself
// in its ID (the Steam Deck).
//
export function
steamos (os_release: string): boolean
{
  return /^ID="?steamos"?$/m.test (os_release);
}

// Return true if we run on SteamOS.
//
export async function
is_steam_deck (): Promise<boolean>
{
  try
  {
    return steamos (await readFile ("/etc/os-release", "utf8"));
  }
  catch
  {
    return false;
  }
}

// Return true if a process named steam runs (pgrep -x steam).
//
export async function
steam_process_running (): Promise<boolean>
{
  return await run_to_end ({file: "pgrep",
                            args: ["-x", "steam"],
                            cwd:  "/",
                            env:  process.env},
                           10_000) === 0;
}
