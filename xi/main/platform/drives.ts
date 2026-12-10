import {
  execFile,
} from "node:child_process";

import {
  constants,
} from "node:fs";

import {
  access,
  readdir,
  readFile,
  readlink,
  statfs,
} from "node:fs/promises";

import {
  homedir,
} from "node:os";

import {
  basename,
  join,
  posix,
  resolve,
  win32,
} from "node:path";

import {
  promisify,
} from "node:util";

// The drives we offer to install to, each with the directory we propose
// there and its free space, the one holding the user's files first.
//
// On Windows the drives are the drive letters. On the system drive we
// propose %LOCALAPPDATA%\IW4x, which needs no administrator rights, and
// X:\IW4x on the others. On Linux they are the file system holding the
// home directory, where we propose ~/Games/IW4x (Lutris puts games under
// ~/Games too, which is about as close to a convention as there is), and
// the user's mounted drives, where we propose <mount>/IW4x.
//

export interface drive
{
  readonly label:     string;
  readonly mount:     string;
  readonly root:      string;
  readonly free_size: number;
}

// A drive before we know its free space.
//
export interface volume
{
  readonly label: string;
  readonly mount: string;
  readonly root:  string;
}

// What listing the drives touches, which a test replaces.
//
export interface drives_io
{
  readonly platform:   NodeJS.Platform;
  readonly home:       string;
  readonly env:        Readonly<Record<string, string | undefined>>;
  readonly powershell: (command: string) => Promise<string>;
  readonly read_text:  (path: string) => Promise<string>;
  readonly labels:     () => Promise<Map<string, string>>;
  readonly free_size:  (path: string) => Promise<number>;
  readonly writable:   (path: string) => Promise<boolean>;
}

// Return the drives we can offer. A drive whose free space we can't get (a
// card reader without a card, say) isn't worth offering.
//
export async function
list_drives (io: drives_io = node_drives_io): Promise<drive[]>
{
  const vs = io.platform === "win32"
    ? parse_logical_disks (await io.powershell (cim_query),
                           io.env["SystemDrive"] ?? "C:",
                           io.env["LOCALAPPDATA"] ?? null)
    : await linux_volumes (io);

  const r: drive[] = [];

  for (const v of vs)
  {
    try
    {
      r.push ({...v, free_size: await io.free_size (v.mount)});
    }
    catch
    {
      // Not worth offering, as above.
    }
  }

  return r;
}

// Node has no way to list the drives, and WMIC, the classic way to ask, is
// no longer installed by default on recent Windows 11 releases. So we ask
// PowerShell for the logical disks, which also gives us the labels that
// Explorer shows.
//
export const cim_query =
  "Get-CimInstance -ClassName Win32_LogicalDisk | " +
  "Select-Object DeviceID,VolumeName,DriveType | " +
  "ConvertTo-Json -Compress";

// Parse the query's output. ConvertTo-Json gives a single object without
// the array for one disk, and nothing at all for none.
//
// We offer local disks (DriveType 3) and removable ones (2), which is what
// USB sticks and SD cards are. A network share (4) is probably too slow for
// a game and an optical drive (5) is read-only.
//
export function
parse_logical_disks (json: string,
                     system: string,
                     local_app_data: string | null): volume[]
{
  if (json.trim () === "")
    return [];

  const v: unknown    = JSON.parse (json);
  const ds: unknown[] = Array.isArray (v) ? v : [v];
  const r: volume[]   = [];

  for (const d of ds)
  {
    if (typeof d !== "object" || d === null)
      continue;

    const id: unknown   = Reflect.get (d, "DeviceID");
    const name: unknown = Reflect.get (d, "VolumeName");
    const type: unknown = Reflect.get (d, "DriveType");

    if (typeof id !== "string" || !/^[A-Za-z]:$/.test (id) ||
        (type !== 2 && type !== 3))
      continue;

    const mount  = `${id.toUpperCase ()}\\`;
    const sys    = id.toUpperCase () === system.toUpperCase ();
    const label  = typeof name === "string" && name !== "" ? name : id;
    const root   = sys && local_app_data !== null
      ? win32.join (local_app_data, "IW4x")
      : win32.join (mount, "IW4x");

    const e: volume = {label, mount, root};

    if (sys)
      r.unshift (e);
    else
      r.push (e);
  }

  return r;
}

// The file systems that can hold a game. fuseblk is what ntfs-3g mounts
// show up as. Everything else is virtual (proc, tmpfs, and so on) or a
// snap package (squashfs), which we don't want either.
//
const disk_types: ReadonlySet<string> = new Set ([
  "bcachefs", "btrfs", "exfat", "ext2", "ext3", "ext4", "f2fs", "fuseblk",
  "ntfs", "ntfs3", "vfat", "xfs", "zfs",
]);

// Where the user's drives get mounted: udisks uses /run/media/<user> on
// Fedora and Arch and /media/<user> on Debian and Ubuntu, while /mnt is
// the traditional place for a drive in fstab.
//
const user_mounts = ["/run/media/", "/media/", "/mnt/"];

export interface mount
{
  readonly device: string;    // major:minor
  readonly point:  string;
  readonly fstype: string;
  readonly source: string;
  readonly ro:     boolean;
}

// Undo mountinfo's escaping of whitespace and backslashes in octal (\040
// for a space).
//
function
unescape_octal (s: string): string
{
  return s.replace (/\\([0-7]{3})/g,
                    (_, o: string) => String.fromCharCode (parseInt (o, 8)));
}

// Parse /proc/self/mountinfo, documented in proc_pid_mountinfo(5). A line
// looks like this:
//
//   36 35 98:0 /mnt1 /mnt2 rw,noatime master:1 - ext3 /dev/root rw,errors=...
//
// The optional fields before the - vary in number, so we find the
// separator.
//
export function
parse_mountinfo (text: string): mount[]
{
  const r: mount[] = [];

  for (const l of text.split ("\n"))
  {
    const fs  = l.split (" ");
    const sep = fs.indexOf ("-", 6);

    if (fs.length < 10 || sep === -1 || sep + 2 >= fs.length)
      continue;

    r.push ({
      device: fs[2] ?? "",
      point:  unescape_octal (fs[4] ?? ""),
      fstype: fs[sep + 1] ?? "",
      source: unescape_octal (fs[sep + 2] ?? ""),
      ro:     (fs[5] ?? "").split (",").includes ("ro"),
    });
  }

  return r;
}

// Return the home directory's drive, and the user's drives that they can
// write to, each device once.
//
// The same device often shows up more than once: btrfs subvolumes are
// mounted separately (/ and /home, for example), and so are bind mounts.
// Those share their free space, so we offer each device once, starting with
// the one holding home, which is the longest mount point above it.
//
async function
linux_volumes (io: drives_io): Promise<volume[]>
{
  const ms = parse_mountinfo (await io.read_text ("/proc/self/mountinfo"))
    .filter ((m) => disk_types.has (m.fstype) && !m.ro);

  const under = (p: string, m: string): boolean =>
    m === "/" || p === m || p.startsWith (`${m}/`);

  const home = ms
    .filter ((m) => under (io.home, m.point))
    .sort ((a, b) => b.point.length - a.point.length)[0];

  const labels = await io.labels ();
  const seen   = new Set<string> ();
  const r: volume[] = [];

  if (home !== undefined)
  {
    seen.add (home.device);
    r.push ({label: "Home",
             mount: home.point,
             root:  posix.join (io.home, "Games", "IW4x")});
  }

  for (const m of ms)
  {
    if (seen.has (m.device) ||
        !user_mounts.some ((u) => m.point.startsWith (u)) ||
        !(await io.writable (m.point)))
      continue;

    seen.add (m.device);
    r.push ({label: labels.get (m.source) ?? basename (m.point),
             mount: m.point,
             root:  posix.join (m.point, "IW4x")});
  }

  return r;
}

// Return the device labels from udev's /dev/disk/by-label, by the device's
// path. udev escapes some characters in the names (a space is \x20).
//
async function
by_label (): Promise<Map<string, string>>
{
  const dir = "/dev/disk/by-label";
  const r   = new Map<string, string> ();

  let ns: string[];

  try
  {
    ns = await readdir (dir);
  }
  catch
  {
    return r;
  }

  for (const n of ns)
  {
    try
    {
      const dev = resolve (dir, await readlink (join (dir, n)));
      r.set (dev, n.replace (/\\x([0-9a-fA-F]{2})/g,
                             (_, h: string) =>
                               String.fromCharCode (parseInt (h, 16))));
    }
    catch
    {
      // A label that went away as we looked.
    }
  }

  return r;
}

export const node_drives_io: drives_io = {
  platform:   process.platform,
  home:       homedir (),
  env:        process.env,

  powershell: async (command) =>
  {
    const {stdout} = await promisify (execFile) (
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {windowsHide: true, timeout: 15_000});

    return stdout;
  },

  read_text:  (path) => readFile (path, "utf8"),
  labels:     by_label,

  // The blocks available to the user, not to root.
  //
  free_size:  async (path) =>
  {
    const s = await statfs (path);
    const n = s.bavail * s.bsize;

    if (!Number.isSafeInteger (n))
      throw new Error (`unexpected free space ${String (n)}`);

    return n;
  },

  // A mount can be read-write and still not let us write to it (a drive
  // that belongs to another user, say).
  //
  writable:   async (path) =>
  {
    try
    {
      await access (path, constants.W_OK);
      return true;
    }
    catch
    {
      return false;
    }
  },
};
