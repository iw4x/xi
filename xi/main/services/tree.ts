import {
  createHash,
} from "node:crypto";

import {
  constants,
} from "node:fs";

import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open as open_file,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
} from "node:fs/promises";

import {
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  node_atomic_ops,
  replace_file,
} from "../platform/atomic-file";

import {
  not_found,
} from "../platform/file-error";

import {
  try_parse_digest,
} from "../../shared/content";

import type {
  Stats,
} from "node:fs";

import type {
  FileHandle,
} from "node:fs/promises";

import type {
  atomic_ops,
} from "../platform/atomic-file";

import type {
  directory_path,
  file_path,
  sha256_digest,
} from "../../shared/content";

import type {
  state_name,
  tree,
  tree_entry,
  tree_error,
  tree_file,
  tree_result,
} from "../core/contract";

// An installation's files.
//
// Every call checks each directory from the root down to its path with
// lstat() before it touches anything, and refuses a link on the way: a
// link that someone made for a good reason (main/ moved to another drive,
// say) must not make us write and delete outside the installation. On
// Windows, lstat() reports junctions as links too.
//
// Node has no openat(), so between a check and the call the file system can
// still change. Whoever can do that writes with the user's rights inside
// the installation, and could remove those files directly, so we live with
// it.
//

// What the checks refuse, thrown inside the class and returned as a value
// by each of its methods.
//
class refusal extends Error
{
  readonly error: tree_error;

  constructor (e: tree_error)
  {
    super (e.kind);
    this.error = e;
  }
}

function
refuse (kind: "link" | "blocked", path: string): never
{
  throw new refusal ({kind, path});
}

// Return the entry's lstat(), null when there is none.
//
async function
lstat_of (path: string): Promise<Stats | null>
{
  try
  {
    return await lstat (path);
  }
  catch (e)
  {
    if (not_found (e))
      return null;

    throw e;
  }
}

export class file_tree implements tree
{
  readonly root: string;

  readonly #home:     string;
  readonly #platform: NodeJS.Platform;
  readonly #ops:      atomic_ops;

  constructor (root: string,
               home: string,
               platform: NodeJS.Platform = process.platform,
               ops: atomic_ops = node_atomic_ops)
  {
    this.root      = resolve (root);
    this.#home     = resolve (home);
    this.#platform = platform;
    this.#ops      = ops;
  }

  stat (p: file_path | directory_path): Promise<tree_result<tree_entry>>
  {
    return this.#run (async () =>
    {
      const segs = segments_of (p);
      const path = await this.#reach (segs.slice (0, -1), false);

      if (path === null)
        return {kind: "none"};

      const s = await lstat_of (join (path, segs.at (-1) ?? ""));

      if (s === null)
        return {kind: "none"};

      if (s.isSymbolicLink ())
        return {kind: "other"};

      if (s.isFile ())
        return {kind: "file", size: s.size, mtime_ms: s.mtimeMs};

      return s.isDirectory () ? {kind: "directory"} : {kind: "other"};
    });
  }

  hash (p: file_path): Promise<tree_result<sha256_digest | null>>
  {
    return this.#run (async () =>
    {
      const path = await this.#file (p);

      if (path === null)
        return null;

      // Open the file without following a link that may have appeared since
      // the check (where the platform can say so).
      //
      const h = createHash ("sha256");

      await using f = await open_file (path,
                                       constants.O_RDONLY | this.#nofollow ());

      for await (const c of f.readableWebStream ())
      {
        if (c instanceof Uint8Array)
          h.update (c);
      }

      const d = try_parse_digest (h.digest ("hex"));

      if (d === null)
        throw new Error ("SHA-256 gave an invalid digest");

      return d;
    });
  }

  open (p: file_path, size: number): Promise<tree_result<tree_file>>
  {
    return this.#run (async () =>
    {
      const segs = segments_of (p);
      const dir  = await this.#reach (segs.slice (0, -1), true);
      const path = join (dir, segs.at (-1) ?? "");

      await this.#refuse_non_file (path);

      // Keep what the file has, and set its size, which extends it with
      // zeros and cuts what is beyond.
      //
      const f = await open_file (
        path,
        constants.O_RDWR | constants.O_CREAT | this.#nofollow ());

      try
      {
        await f.truncate (size);
      }
      catch (e)
      {
        await f.close ();
        throw e;
      }

      return make_file (f);
    });
  }

  staging (digest: sha256_digest): Promise<tree_result<string>>
  {
    return this.#run (async () =>
    {
      return join (await this.#reach ([".xi", "staging"], true), digest);
    });
  }

  place (digest: sha256_digest,
         to: file_path,
         executable: boolean): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      const from = join (await this.#reach ([".xi", "staging"], true), digest);
      await this.#replace (from, to, executable);
      return null;
    });
  }

  copy (from: file_path,
        to: file_path,
        executable: boolean): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // Copy to the staging directory, then rename into place, so that a
      // link at the destination is replaced and never written through.
      //
      const src = await this.#existing (from);
      const tmp = join (await this.#reach ([".xi", "staging"], true), "copy");

      await copyFile (src, tmp);
      await this.#replace (tmp, to, executable);
      return null;
    });
  }

  move (from: file_path, to: file_path): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      const src = await this.#existing (from);

      // A change of case only is a rename to the same file on a file system
      // that ignores case, and rename(2) does nothing when both names are
      // the same file (which happens on Linux, with an NTFS drive and with
      // ext4's casefold). So go through another name first.
      //
      if (from !== to && from.toLowerCase () === to.toLowerCase ())
      {
        const tmp = join (await this.#reach ([".xi", "staging"], true),
                          "move");

        await rename (src, tmp);
        await this.#replace (tmp, to, null);
      }
      else
        await this.#replace (src, to, null);

      return null;
    });
  }

  remove_file (p: file_path): Promise<tree_result<boolean>>
  {
    return this.#run (async () =>
    {
      const segs = segments_of (p);
      const dir  = await this.#reach (segs.slice (0, -1), false);

      if (dir === null)
        return false;

      // Only a file: what is something else on disk isn't what the path
      // says, and is left alone.
      //
      const path = join (dir, segs.at (-1) ?? "");
      const s    = await lstat_of (path);

      if (s === null || !s.isFile () || s.isSymbolicLink ())
        return false;

      await unlink (path);
      return true;
    });
  }

  remove_directory (p: directory_path): Promise<tree_result<boolean>>
  {
    return this.#run (async () =>
    {
      const segs = segments_of (p);
      const dir  = await this.#reach (segs.slice (0, -1), false);

      if (dir === null)
        return false;

      const path = join (dir, segs.at (-1) ?? "");
      const s    = await lstat_of (path);

      if (s === null || !s.isDirectory () || s.isSymbolicLink ())
        return false;

      try
      {
        await rmdir (path);
        return true;
      }
      catch (e)
      {
        if (error_code (e) === "ENOTEMPTY" || error_code (e) === "EEXIST")
          return false;

        throw e;
      }
    });
  }

  read_state (n: state_name): Promise<tree_result<string | null>>
  {
    return this.#run (async () =>
    {
      const [segs, name] = state_segments (n);
      const dir = await this.#reach (segs, false);

      if (dir === null)
        return null;

      const path = join (dir, name);

      if ((await this.#refuse_non_file (path)) === null)
        return null;

      try
      {
        return await readFile (path, "utf8");
      }
      catch (e)
      {
        if (not_found (e))
          return null;

        throw e;
      }
    });
  }

  write_state (n: state_name, text: string): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      const [segs, name] = state_segments (n);
      const path = join (await this.#reach (segs, true), name);

      await this.#refuse_non_file (path);
      await replace_file (path, text, this.#ops);
      return null;
    });
  }

  remove_state (n: state_name): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      const [segs, name] = state_segments (n);
      const dir = await this.#reach (segs, false);

      if (dir !== null)
        await rm (join (dir, name), {force: true});

      return null;
    });
  }

  clear_staging (): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      const dir = await this.#reach ([".xi"], false);

      if (dir !== null)
        await rm (join (dir, "staging"), {recursive: true, force: true});

      return null;
    });
  }

  remove_all (): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // Make sure this is an installation, and not a directory whose
      // removal would take far more with it.
      //
      const xi = await this.#reach ([".xi"], false);
      const s  = xi === null ? null : await lstat_of (xi);

      if (s === null || !s.isDirectory () || s.isSymbolicLink ())
        refuse ("blocked", this.root);

      if (this.root === parse (this.root).root || this.#contains_home ())
        refuse ("blocked", this.root);

      // rm() removes a link as a link, never what it points to.
      //
      await rm (this.root, {recursive: true, force: true});
      return null;
    });
  }

  // Run the call, returning what it gives, a refusal, and an error as a
  // value.
  //
  async #run<value> (f: () => Promise<value>): Promise<tree_result<value>>
  {
    try
    {
      return {kind: "done", value: await f ()};
    }
    catch (e)
    {
      return {kind: "failed", error: to_error (e)};
    }
  }

  // Return the directory at the segments under the root, after checking
  // the root and each of them, null when one doesn't exist. Create the
  // missing ones when asked to, which never gives null.
  //
  async #reach (s: readonly string[], create: true): Promise<string>;
  async #reach (s: readonly string[], create: false): Promise<string | null>;
  async #reach (segs: readonly string[],
                create: boolean): Promise<string | null>
  {
    let path = this.root;

    for (let i = -1; i < segs.length; i++)
    {
      if (i >= 0)
        path = join (path, segs[i] ?? "");

      let s = await lstat_of (path);

      if (s === null)
      {
        if (!create)
          return null;

        await mkdir (path);
        s = await lstat (path);
      }

      if (s.isSymbolicLink ())
        refuse ("link", path);

      if (!s.isDirectory ())
        refuse ("blocked", path);
    }

    return path;
  }

  // Return the path of the file, after the checks, null when there is
  // none.
  //
  async #file (p: file_path): Promise<string | null>
  {
    const segs = segments_of (p);
    const dir  = await this.#reach (segs.slice (0, -1), false);
    const path = dir === null ? null : join (dir, segs.at (-1) ?? "");

    return path !== null && (await this.#refuse_non_file (path)) !== null
      ? path
      : null;
  }

  // As above, but fail with ENOENT when there is no file.
  //
  async #existing (p: file_path): Promise<string>
  {
    const path = await this.#file (p);

    if (path === null)
      throw Object.assign (new Error (`${p} doesn't exist`),
                           {code: "ENOENT"});

    return path;
  }

  // Refuse a link and anything else that isn't a file at the path, and
  // return its lstat(), null when there is nothing.
  //
  async #refuse_non_file (path: string): Promise<Stats | null>
  {
    const s = await lstat_of (path);

    if (s !== null && s.isSymbolicLink ())
      refuse ("link", path);

    if (s !== null && !s.isFile ())
      refuse ("blocked", path);

    return s;
  }

  // Rename the file to the content path, creating its directories, and
  // set its executable bit on Linux (null leaves the mode as it is).
  //
  async #replace (from: string,
                  to: file_path,
                  executable: boolean | null): Promise<void>
  {
    const segs = segments_of (to);
    const dir  = await this.#reach (segs.slice (0, -1), true);
    const path = join (dir, segs.at (-1) ?? "");
    const s    = await lstat_of (path);

    if (s !== null && s.isDirectory () && !s.isSymbolicLink ())
      refuse ("blocked", path);

    await rename (from, path);

    if (executable !== null && this.#platform !== "win32")
      await chmod (path, executable ? 0o755 : 0o644);
  }

  #nofollow (): number
  {
    return this.#platform === "win32" ? 0 : constants.O_NOFOLLOW;
  }

  // Return true if the root is the home directory and one of its
  // ancestors, comparing ignoring case on Windows.
  //
  #contains_home (): boolean
  {
    const win  = this.#platform === "win32";
    const root = win ? this.root.toLowerCase () : this.root;
    const home = win ? this.#home.toLowerCase () : this.#home;
    const r    = relative (root, home);

    return r === "" || (!r.startsWith (`..${sep}`) && r !== ".." &&
                        !isAbsolute (r));
  }
}

// Return the segments of a content path, without a directory's trailing /.
//
function
segments_of (p: file_path | directory_path): string[]
{
  return p.split ("/").filter ((s) => s !== "");
}

function
error_code (e: unknown): string | null
{
  return e instanceof Error && "code" in e && typeof e.code === "string"
    ? e.code
    : null;
}

// Return the directory segments of the state file, from the root, and its
// name.
//
function
state_segments (n: state_name): [string[], string]
{
  const segs = [".xi", ...n.split ("/")];
  const name = segs.pop () ?? n;

  return [segs, name];
}

function
to_error (e: unknown): tree_error
{
  if (e instanceof refusal)
    return e.error;

  return {kind: "io", code: error_code (e), cause: e};
}

function
make_file (f: FileHandle): tree_file
{
  const run = async (g: () => Promise<void>): Promise<tree_result<null>> =>
  {
    try
    {
      await g ();
      return {kind: "done", value: null};
    }
    catch (e)
    {
      return {kind: "failed", error: to_error (e)};
    }
  };

  return {
    read: async (offset, size): Promise<tree_result<Uint8Array>> =>
    {
      try
      {
        // A read can be partial too, so go on until the end of the file.
        //
        const b = new Uint8Array (size);
        let n = 0;

        while (n < size)
        {
          const r = await f.read (b, n, size - n, offset + n);

          if (r.bytesRead === 0)
            break;

          n += r.bytesRead;
        }

        return {kind: "done", value: b.subarray (0, n)};
      }
      catch (e)
      {
        return {kind: "failed", error: to_error (e)};
      }
    },

    write: (offset, data) => run (async () =>
    {
      // A write can be partial, so go on until everything is written.
      //
      for (let n = 0; n < data.length; )
      {
        const w = await f.write (data, n, data.length - n, offset + n);
        n += w.bytesWritten;
      }
    }),

    close: () => run (() => f.close ()),
  };
}
