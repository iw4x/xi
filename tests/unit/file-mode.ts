import {
  stat,
} from "node:fs/promises";

export async function
mode_of (path: string): Promise<number>
{
  return (await stat (path)).mode & 0o777;
}

export function
file_mode (mode: number): number
{
  return process.platform === "win32" ? 0o666 : mode;
}
