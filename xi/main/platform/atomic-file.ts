import {
  copyFile,
  open,
  rename,
} from "node:fs/promises";

import {
  dirname,
} from "node:path";

// Replace a file's contents atomically and durably: after a crash, the
// file holds either its old contents or the new ones, whole.
//
// The steps are the usual ones: write the new contents to a temporary file
// in the same directory (so that the rename doesn't cross file systems),
// flush it, rename it over the file, and flush the directory, which makes
// the rename itself durable. Windows has no way to flush a directory, and
// NTFS journals the rename, so we skip that step there.
//

// The file system calls that the replacement makes, one per step, so that a
// test can stop it at each of them.
//
export interface atomic_ops
{
  // Write the file, with the mode given on Linux (null keeps the mode a
  // new file gets).
  //
  write_synced (
    path: string,
    data: string | Uint8Array,
    mode: number | null
  ): Promise<void>;
  rename (from: string, to: string): Promise<void>;
  sync_directory (path: string): Promise<void>;
}

export const node_atomic_ops: atomic_ops = {
  write_synced: async (path, data, mode) =>
  {
    await using h = await open_disposable (path, "w");

    // The temporary file may be one that a crash left behind, with another
    // mode, so set it whether the file is new or not.
    //
    if (mode !== null && process.platform !== "win32")
      await h.handle.chmod (mode);

    await h.handle.writeFile (data);
    await h.handle.sync ();
  },

  rename: (from, to) => rename (from, to),

  sync_directory: async (path) =>
  {
    if (process.platform === "win32")
      return;

    await using h = await open_disposable (path, "r");
    await h.handle.sync ();
  },
};

// A file handle that is closed whatever way the scope ends.
//
interface disposable_handle extends AsyncDisposable
{
  readonly handle: Awaited<ReturnType<typeof open>>;
}

async function
open_disposable (path: string, flags: string): Promise<disposable_handle>
{
  const handle = await open (path, flags);

  return {
    handle,
    [Symbol.asyncDispose]: () => handle.close (),
  };
}

// Replace the file at path with data, with the mode given on Linux. The
// temporary file is path with .tmp added, which a crash can leave behind
// and the next replacement overwrites.
//
export async function
replace_file (path: string,
              data: string | Uint8Array,
              ops: atomic_ops = node_atomic_ops,
              mode: number | null = null): Promise<void>
{
  const tmp = `${path}.tmp`;

  await ops.write_synced (tmp, data, mode);
  await ops.rename (tmp, path);
  await ops.sync_directory (dirname (path));
}

// Copy the file at from to to, with the mode given, and flush the copy.
// Like write_synced (), it is the first step of a replacement, which a
// rename then completes.
//
export async function
copy_synced (from: string, to: string, mode: number): Promise<void>
{
  await copyFile (from, to);

  await using h = await open_disposable (to, "r+");

  await h.handle.chmod (mode);
  await h.handle.sync ();
}
