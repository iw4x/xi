import {
  rm,
} from "node:fs/promises";

import {
  join,
} from "node:path";

export const executable = process.platform === "win32"
  ? join ("out", "Xi-win32-x64", "xi.exe")
  : join ("out", "Xi-linux-x64", "xi");

export function
environment (home: string): Record<string, string>
{
  const e: Record<string, string> = {};

  for (const [k, v] of Object.entries (process.env))
  {
    if (v !== undefined)
      e[k] = v;
  }

  return {...e,
          HOME:            home,
          USERPROFILE:     home,
          LOCALAPPDATA:    join (home, "AppData", "Local"),
          XDG_CONFIG_HOME: join (home, ".config"),
          XDG_DATA_HOME:   join (home, ".local", "share"),
          XI_TEST_HOME:    home};
}

export async function
remove (dir: string): Promise<void>
{
  await rm (dir, {recursive: true, force: true, maxRetries: 10});
}
