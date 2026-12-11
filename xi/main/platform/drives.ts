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

// The drives that we offer in the location view, in the order in which
// we would like the user to consider them for installation.
//
// Note that what we call a drive here is somewhat different on the two
// platforms. On Windows there is a fairly natural correspondence between
// a drive letter and what the user thinks of as a drive. On Linux we have
// to arrive at something similar from the mounted file systems.
//
// There is the question of where on each drive to install the game. On
// Windows we use %USERPROFILE%\Games\IW4x for the system drive so that a
// normal user can install the game without having to run Xi as
// administrator. For the other drives we propose a Games directory
// immediately under the drive root (D:\Games\IW4x, for example).
//
// On Linux we do something similar for the file system holding the user's
// home directory, proposing ~/Games/IW4x. Lutris uses ~/Games, which is
// about as close to an established convention for this as we have. For
// the remaining drives we propose an IW4x directory under the mount point.
//
export interface drive
{
  readonly label:     string;
  readonly mount:     string;
  readonly root:      string;
  readonly free_size: number;
}

// A prospective drive for which we haven't established the amount of
// space available yet.
//
// Keeping this separate from drive lets us work out which file systems
// are suitable on each platform before we get around to querying them
// for free space, which is done in the same way on both platforms.
//
export interface volume
{
  readonly label: string;
  readonly mount: string;
  readonly root:  string;
}

// The system facilities used in discovering drives.
//
// We would like to exercise the discovery logic on either platform
// without having to arrange for the corresponding drives to actually
// exist on the machine running the test. In particular, a Windows drive
// layout should be something that we can test on Linux.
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

// Return the drives that we can offer for installation.
//
export async function
list_drives (io: drives_io = node_drives_io): Promise<drive[]>
{
  // Work out which drives we are interested in and where on each of them
  // we would propose to install the game.
  //
  // Note that discovering the drives is allowed to fail. If we can't
  // establish what drives there are in the first place, there is little
  // point in presenting the location view with an empty list and leaving
  // the user to wonder where their drives went.
  //
  // @@ This assumes that the only platforms on which we get here are
  //    Windows and Linux. See if we ever need to make this explicit here.
  //
  const vs = io.platform === "win32"
    ? parse_logical_disks (await io.powershell (cim_query),
                           io.env["SystemDrive"] ?? "C:",
                           io.env["USERPROFILE"] ?? null)
    : await linux_volumes (io);

  const r: drive[] = [];

  // At this point we have what appear to be suitable drives. We still
  // need to establish how much space there is on each of them before
  // the location view can tell the user whether the game will fit.
  //
  // Note that there need not be anything accessible at the mount path
  // by the time we get here. A fairly ordinary case on Windows is a card
  // reader which has a drive letter assigned to it with no card inserted.
  // A drive could have been unplugged since we enumerated it as well.
  //
  // We can afford to lose such a drive from the result. In particular,
  // its disappearance shouldn't prevent us from offering the remaining
  // drives, which are presumably what the user came here to install to.
  //
  for (const v of vs)
  {
    try
    {
      r.push ({...v, free_size: await io.free_size (v.mount)});
    }
    catch
    {
      // We have no useful free space information for this drive and so
      // leave it out of the result.
    }
  }

  return r;
}

// There is currently no facility in Node for enumerating the Windows
// drives. We could try accessing all the possible drive letters, though
// we would then have to establish what kind of drive each of them refers
// to.
//
// Windows already maintains this information in Win32_LogicalDisk. The
// old command-line interface to it (wmic) is no longer installed by
// default on recent versions of Windows 11, so use the corresponding
// CIM interface through PowerShell.
//
// We only ask for the properties that we are going to use below. Having
// the result formatted as JSON saves us from having to make assumptions
// about the presentation of the command's output (the width of a column,
// for example).
//
export const cim_query =
  "Get-CimInstance -ClassName Win32_LogicalDisk | " +
  "Select-Object DeviceID,VolumeName,DriveType | " +
  "ConvertTo-Json -Compress";

// Parse the result of the above query into prospective installation
// locations.
//
export function
parse_logical_disks (json: string,
                     system: string,
                     profile: string | null): volume[]
{
  // There is a peculiarity of ConvertTo-Json in that the representation
  // of the result depends on how many objects came down the pipeline.
  // In particular, on a machine with only one drive we get an object
  // directly and, if there are no objects at all, we get no output.
  //
  // Deal with both cases here so that the rest of the function can
  // always work with an array of prospective drives.
  //
  if (json.trim () === "")
    return [];

  const v: unknown    = JSON.parse (json);
  const ds: unknown[] = Array.isArray (v) ? v : [v];

  const r: volume[]   = [];

  for (const d of ds)
  {
    // We are interpreting the output of an external command here. A
    // successful JSON parse tells us very little about whether there
    // is actually a usable drive described by the resulting object.
    //
    // Check the shape of the individual entry before trying to get at
    // the properties we requested. We can skip an entry that we don't
    // recognize and still make use of the rest of the query's result.
    //
    if (typeof d !== "object" || d === null)
      continue;

    const id: unknown   = Reflect.get (d, "DeviceID");
    const name: unknown = Reflect.get (d, "VolumeName");
    const type: unknown = Reflect.get (d, "DriveType");

    // We are interested in drives with a conventional drive letter
    // which are either local disks (3) or removable disks (2).
    //
    // The latter includes things like USB sticks and SD cards. There
    // is nothing inherent in their being removable that prevents the
    // game from running from them, provided there is enough space.
    //
    // For now we leave network drives (4) out of the picture. It seems
    // unlikely that installing the game on one would make for a good
    // experience. Optical drives (5) are of little use to us as well.
    //
    if (typeof id !== "string" || !/^[A-Za-z]:$/.test (id) ||
        (type !== 2 && type !== 3))
      continue;

    // DeviceID is something like C:, which on Windows has a rather
    // different meaning from C:\. In particular, C: can refer to the
    // current directory associated with the drive. We need an absolute
    // path to its root, both for constructing the installation path
    // below and for querying the drive's free space later.
    //
    const mount = `${id.toUpperCase ()}\\`;

    // We use the system drive as an approximation of the drive the user
    // would normally install applications on. There is no significance
    // to the case in which the drive letter was returned to us.
    //
    const sys = id.toUpperCase () === system.toUpperCase ();

    // A drive need not have a volume name. In fact, it is quite common
    // for a newly formatted drive to have none. The drive letter should
    // be sufficiently recognizable to the user in this case.
    //
    const label = typeof name === "string" && name !== "" ? name : id;

    // There is a good chance that a normal user can't create a directory
    // in the root of the system drive. We should have the user's profile
    // directory available in USERPROFILE which avoids this problem, and
    // a Games directory there is where Linux puts the game too (~/Games).
    //
    // For other drives, proposing a Games directory directly under the
    // drive root seems reasonable. There is little we can infer about how the
    // user organizes their files on these drives.
    //
    // Note that we use win32.join() explicitly since this function can
    // be exercised by a test running on Linux.
    //
    // @@ If USERPROFILE has been relocated to another drive, the free
    //    space we eventually report for the system drive won't
    //    necessarily be that of the proposed installation directory.
    //    We may need to account for this separately.
    //
    // @@ We fall back to the drive root if USERPROFILE is unavailable.
    //    It is questionable how useful this is in a normal per-user
    //    installation.
    //
    const root = sys && profile !== null
      ? win32.join (profile, "Games", "IW4x")
      : win32.join (mount, "Games", "IW4x");

    const e: volume = {label, mount, root};

    // Make the system drive the first choice independently of the
    // order in which Windows happened to enumerate its logical disks.
    // Preserve that order for the remaining drives.
    //
    if (sys)
      r.unshift (e);
    else
      r.push (e);
  }

  return r;
}

// The file systems that we recognize as prospective places to install
// the game on Linux.
//
// The kernel's mount table contains quite a bit more than what the user
// would recognize as their drives. For example, there can be dozens of
// tmpfs mounts on an ordinary desktop system. Some of these are writable
// and would even give us a plausible answer if we queried their free
// space.
//
// For now it seems simpler to recognize the file systems that we expect
// to encounter on a user's disks. Note that fuseblk covers the usual
// ntfs-3g mount, which we are likely to encounter on a drive shared with
// a Windows installation.
//
// @@ This is necessarily an incomplete list. We will probably have to
//    extend it as people try installing the game on other file systems.
//    Being on this list doesn't imply that the file system can represent
//    everything we need for an installation.
//
const disk_types: ReadonlySet<string> = new Set ([
  "bcachefs", "btrfs", "exfat", "ext2", "ext3", "ext4", "f2fs", "fuseblk",
  "ntfs", "ntfs3", "vfat", "xfs", "zfs",
]);

// The places where we expect the user to have their additional drives
// mounted.
//
// There doesn't appear to be a single convention across Linux
// distributions for this. On Fedora, for example, a drive mounted from
// the file manager normally ends up under /run/media/<user>. On Debian
// and its derivatives it is commonly /media/<user>. There is a good
// chance that a drive mounted by the user through fstab will be under
// /mnt.
//
// Note that the home directory's file system is dealt with separately.
// We want to offer it regardless of where in the file system hierarchy
// it happens to be mounted.
//
// @@ Perhaps we should eventually allow the user to specify an arbitrary
//    directory. There is only so much we can infer from the mount point
//    and a perfectly suitable drive may be mounted somewhere else.
//
const user_mounts = ["/run/media/", "/media/", "/mnt/"];

export interface mount
{
  readonly device: string;    // The kernel's major:minor device number.
  readonly point:  string;
  readonly fstype: string;
  readonly source: string;
  readonly ro:     boolean;
}

// Undo the escaping used in the kernel's mount table.
//
function
unescape_octal (s: string): string
{
  // The fields in mountinfo are separated by spaces. A space that is
  // part of a mount point (a drive called "My Games", for example) is
  // represented as \040 so that it doesn't interfere with the field
  // separation. The backslash itself is represented in the same way
  // (\134).
  //
  // We do this in one pass over the string. In particular, a backslash
  // that we recover here could be followed by something that looks like
  // another octal escape but which was part of the actual path.
  //
  return s.replace (/\\([0-7]{3})/g,
                    (_, o: string) => String.fromCharCode (parseInt (o, 8)));
}

// Parse /proc/self/mountinfo (see proc_pid_mountinfo(5)).
//
// A typical entry looks like this:
//
//   36 35 98:0 /mnt1 /mnt2 rw,noatime master:1 - ext3 /dev/root rw,errors=...
//
// We are interested in the mount table of this process since that
// describes the file systems that Xi actually has access to. There
// may be a different set of mounts visible to another process on the
// same machine.
//
export function
parse_mountinfo (text: string): mount[]
{
  const r: mount[] = [];

  for (const l of text.split ("\n"))
  {
    // There are six fields at the beginning of each entry whose positions
    // are fixed. Following them is a variable number of optional fields
    // describing such things as mount propagation.
    //
    // The kernel puts a field consisting of a single dash between these
    // optional fields and the remainder of the entry. Find it to establish
    // where the file system type and its source are.
    //
    // Note that we split the line before undoing the octal escaping.
    // Otherwise a space in a mount point would look like a field
    // separator to us.
    //
    const fs  = l.split (" ");
    const sep = fs.indexOf ("-", 6);

    // Bail out if there isn't enough of an entry here for us to make
    // use of it. This takes care of the empty line at the end of the
    // file as well.
    //
    if (fs.length < 10 || sep === -1 || sep + 2 >= fs.length)
      continue;

    // We retain the device number since it will allow us to recognize
    // some of the cases where the same underlying file system is visible
    // at several places in the directory hierarchy.
    //
    // Note the distinction between the mount point and the source. The
    // former is where we can access the file system (/mnt/games, say).
    // The latter is normally the device from which it was mounted
    // (/dev/sdb1, say), which we can use to look up its volume label.
    //
    // There are two sets of mount options in an entry. The one before
    // the separator describes this particular mount and the one after
    // it describes the file system (superblock). We are interested in
    // whether the former allows writes through this mount point.
    //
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

// Arrive at something resembling a list of drives from the Linux mount
// table, with the file system holding the user's home directory first.
//
async function
linux_volumes (io: drives_io): Promise<volume[]>
{
  // Start with the mounted file systems that we recognize as suitable
  // for holding the game and that are mounted read-write.
  //
  // At this stage we know that the mount permits writes in principle.
  // Whether the user running Xi can actually create a directory there
  // is a separate question that we deal with below.
  //
  const ms = parse_mountinfo (await io.read_text ("/proc/self/mountinfo"))
    .filter ((m) => disk_types.has (m.fstype) && !m.ro);

  // Test whether a path is at or below a mount point.
  //
  // Note that a simple prefix comparison is insufficient here. A mount
  // at /home would then appear to contain /home-backup, for example.
  // Include the directory separator in the comparison, dealing with
  // the root directory separately since it already ends in one.
  //
  const under = (p: string, m: string): boolean =>
    m === "/" || p === m || p.startsWith (`${m}/`);

  // Establish which of these file systems contains the user's home
  // directory.
  //
  // There could be several mount points above it. For example, on a
  // fairly typical Linux installation we might have both / and /home
  // mounted, with the latter residing on a separate partition. Querying
  // the free space at / would give us an entirely unrelated figure in
  // this case.
  //
  // Of all the prospective mount points that contain the home directory,
  // the longest is the one nearest to it in the directory hierarchy.
  //
  // @@ We look among the mounts that survived the above filtering. If
  //    home is actually on an unsupported or read-only mount, we could
  //    end up picking a mount further up the hierarchy. Perhaps we
  //    should establish which mount contains home before filtering it.
  //
  // @@ This assumes that home is expressed in terms of the mounted
  //    directory hierarchy (in particular, that there isn't a symlink
  //    somewhere along the way taking us onto another file system).
  //
  const home = ms
    .filter ((m) => under (io.home, m.point))
    .sort ((a, b) => b.point.length - a.point.length)[0];

  // Get the volume labels once for this survey. There is little point
  // in querying them separately for each mount since the information
  // comes from the same directory in /dev.
  //
  // A label is purely for the user's benefit. We have enough information
  // in the mount table to offer an otherwise suitable drive for which
  // we couldn't find a label.
  //
  const labels = await io.labels ();

  // Try to offer the same device only once.
  //
  // There can be quite a few entries in the mount table which ultimately
  // give access to the same storage. A bind mount is one example. If we
  // offered each of these as a separate drive, the user would get the
  // impression that there were several places with independent amounts
  // of free space.
  //
  // For now we use the kernel's major:minor number as the identity of
  // the device backing a mount.
  //
  // @@ This is an approximation. In particular, btrfs subvolumes can
  //    have different device numbers despite drawing their free space
  //    from the same underlying file system. We may need a better notion
  //    of storage identity if this turns out to produce duplicate
  //    drives on common installations.
  //
  const seen = new Set<string> ();

  const r: volume[] = [];

  // Give the home directory's file system precedence over any other
  // mount through which we can access the same device.
  //
  // We know of a reasonable place on this file system to install the
  // game. In particular, we don't need to be able to create a directory
  // in the root of the mount. On a system where home is part of the
  // root file system, that would require privileges we don't normally
  // have.
  //
  // We assume here that the user can write to their home directory.
  // Whether we can actually create the proposed installation directory
  // will have to be established when we get around to using it.
  //
  if (home !== undefined)
  {
    seen.add (home.device);

    r.push ({label: "Home",
             mount: home.point,
             root:  posix.join (io.home, "Games", "IW4x")});
  }

  // Now see what other drives we can offer.
  //
  // The fact that a file system appears in the mount table doesn't
  // necessarily mean that it is available for this sort of use. We
  // could be looking at a system partition that happens to use ext4,
  // for example.
  //
  // Restrict ourselves to the usual places for additional user-mounted
  // drives and check that we can write to the mount point. We are going
  // to propose creating an IW4x directory immediately below it, so this
  // is where we need write access.
  //
  for (const m of ms)
  {
    // Note the order of the checks. There is no reason to touch the file
    // system of a mount whose device we have already accounted for or
    // whose mount point we aren't interested in.
    //
    if (seen.has (m.device) ||
        !user_mounts.some ((u) => m.point.startsWith (u)) ||
        !(await io.writable (m.point)))
      continue;

    // Only account for the device once we have found a mount through
    // which we can actually use it. We could encounter an unsuitable
    // mount of a device before coming across one that the user can
    // write to.
    //
    // For a device mounted at several suitable locations, the first
    // such location encountered in the mount table wins.
    //
    seen.add (m.device);

    // Try to use the file system's volume label, which is presumably
    // what the user sees in their file manager.
    //
    // It is quite possible that there is no corresponding entry in
    // /dev/disk/by-label. The last component of the mount point should
    // serve as a reasonable substitute (and may well have been derived
    // from the volume label by udisks in the first place).
    //
    r.push ({label: labels.get (m.source) ?? basename (m.point),
             mount: m.point,
             root:  posix.join (m.point, "IW4x")});
  }

  return r;
}

// Get the file system labels maintained by udev, keyed by the path to
// the corresponding device.
//
async function
by_label (): Promise<Map<string, string>>
{
  const dir = "/dev/disk/by-label";
  const r   = new Map<string, string> ();

  let ns: string[];

  // On a system using udev we can normally get the labels without having
  // to open any block devices ourselves. The directory contains symbolic
  // links named after the file system labels and pointing to their
  // respective devices.
  //
  // There is no guarantee that the directory exists. There may simply
  // be no labeled file systems on this machine, or we could be running
  // in an environment where this part of /dev isn't available to us.
  //
  // Treat this as having no labels. We can still identify the drives to
  // the user by their mount points.
  //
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
      // A typical entry here is something along the lines of:
      //
      //   /dev/disk/by-label/Games -> ../../sdb1
      //
      // The link's target is relative to the directory containing the
      // link. Resolve it in terms of that directory so that we arrive
      // at the absolute device path (/dev/sdb1 in this case), which is
      // normally how the device appears in mountinfo.
      //
      // @@ This is a lexical resolution of the path. If mountinfo names
      //    the device through a different alias, we won't necessarily
      //    find the corresponding label. It seems sufficient to fall
      //    back to the mount point for now.
      //
      const dev = resolve (dir, await readlink (join (dir, n)));

      // The name of the link is itself an escaped representation of
      // the file system label. For example, a drive labeled "My Games"
      // can have a link named My\x20Games.
      //
      // Recover the label for presentation to the user. Note that the
      // escaping here is hexadecimal, unlike the octal escaping used
      // in mountinfo.
      //
      // @@ We are interpreting each escaped byte as a character here.
      //    This works for ASCII but could produce an incorrect label
      //    if udev escaped the individual bytes of a UTF-8 sequence.
      //    We may need to do the unescaping in terms of bytes.
      //
      r.set (dev, n.replace (/\\x([0-9a-fA-F]{2})/g,
                             (_, h: string) =>
                               String.fromCharCode (parseInt (h, 16))));
    }
    catch
    {
      // Presumably the device (and with it the symbolic link) went away
      // between enumerating the directory and getting here.
      //
      // There is little we can do about this and the label was optional
      // to begin with. Carry on with the remaining entries.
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
    // Run the query in a session which is as independent of the user's
    // shell configuration as we can reasonably make it.
    //
    // In particular, loading the user's profile could result in additional
    // output on stdout which would then become part of what we are going
    // to interpret as JSON. We have no way to interact with the session
    // either, so arrange for anything requiring interaction to fail.
    //
    // There is no reason for the user to see a console window appear
    // briefly as a side effect of Xi discovering their drives.
    //
    // Put a limit on how long we are prepared to wait for the query.
    // This could otherwise leave the survey waiting indefinitely on a
    // machine where there is something wrong with the CIM infrastructure.
    //
    // @@ 15 seconds is somewhat arbitrary. Normally we would expect this
    //    query to complete well before then.
    //
    const {stdout} = await promisify (execFile) (
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {windowsHide: true, timeout: 15_000});

    return stdout;
  },

  read_text:  (path) => readFile (path, "utf8"),
  labels:     by_label,

  free_size: async (path) =>
  {
    const s = await statfs (path);

    // Note that there are two potentially useful free block counts in
    // the result of statfs(). There is the total number of free blocks
    // in the file system (bfree) and there is the number that an
    // unprivileged user can allocate (bavail).
    //
    // A file system can reserve some of its free blocks for use by the
    // administrator. Counting those as available could lead us to tell
    // the user that there is enough space to install the game only to
    // have the installation run out of space partway through.
    //
    // Since Xi normally runs as an ordinary user, bavail is the figure
    // that we are interested in.
    //
    const n = s.bavail * s.bsize;

    // We represent sizes as JavaScript numbers throughout the installer.
    // There is no sense in returning a value here for which the caller
    // can't reliably do integer arithmetic (when establishing how much
    // space will remain after the installation, for example).
    //
    // It is rather unlikely that a user's drive will have enough free
    // space for this to be a problem any time soon, though we could
    // conceivably get an unexpected value from the system.
    //
    if (!Number.isSafeInteger (n))
      throw new Error (`unexpected free space ${String (n)}`);

    return n;
  },

  writable: async (path) =>
  {
    // A read-write mount tells us that the kernel permits modifications
    // to the file system through this mount point. It doesn't tell us
    // whether the user running Xi has permission to modify the directory
    // at which it was mounted.
    //
    // For example, a drive mounted through fstab may have a root directory
    // owned by root, with the user only being able to write to some
    // directory further down.
    //
    // Since the proposed installation directory is immediately below
    // the mount point, check for write access there.
    //
    // Note that this is only a preliminary check for the purposes of
    // presenting a reasonable set of drives to the user. The permissions
    // could change between now and when we actually create the directory.
    // The drive itself could have gone away by then.
    //
    // @@ Write permission alone on a directory may be insufficient.
    //    We need search permission as well to create an entry in it.
    //
    try
    {
      await access (path, constants.W_OK);
      return true;
    }
    catch
    {
      // For the purposes of drive discovery, an inaccessible mount is
      // of little use regardless of what made it inaccessible.
      //
      return false;
    }
  },
};
