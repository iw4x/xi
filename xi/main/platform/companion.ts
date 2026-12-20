import {
  lstat,
  readFile,
} from "node:fs/promises";

export interface file_identity
{
  readonly file: boolean;
  readonly uid:  number;
  readonly dev:  bigint;
  readonly ino:  bigint;
}

export interface companion_io
{
  readonly uid:       number;
  readonly identity:  (path: string) => Promise<file_identity | null>;
  readonly read_text: (path: string) => Promise<string | null>;
}

const flock_line =
  /^\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+-?\d+\s+([0-9a-f]+):([0-9a-f]+):(\d+)\s/;

export function
device_numbers (dev: bigint): {readonly major: bigint; readonly minor: bigint}
{
  // There is a somewhat peculiar aspect of comparing the device number
  // obtained from stat() with the one we get from /proc/locks. The former
  // is represented as a single dev_t value whereas the kernel prints
  // the two constituent parts of this value separately in /proc/locks.
  //
  // In C we would normally use major() and minor() from sys/sysmacros.h
  // to decompose a dev_t value. Node only gives us the numerical value
  // of st_dev so we have to reproduce this logic here.
  //
  // The encoding is perhaps a little surprising in that neither of the
  // two numbers occupies a contiguous range of bits. Historically, the
  // major and minor numbers occupied bits 8 through 19 and 0 through 7,
  // respectively. The rest of each number is accommodated in the higher
  // bits of dev_t with the original positions preserved for compatibility.
  //
  // Note that we perform the arithmetic on bigint values throughout.
  // JavaScript's bitwise operations on ordinary numbers would truncate the
  // device number to 32 bits before we had a chance to extract the upper
  // part of either number.
  //
  return {
    major: ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & ~0xfffn),
    minor: (dev & 0xffn) | ((dev >> 12n) & ~0xffn),
  };
}

export function
holds_flock (locks: string, dev: bigint, ino: bigint): boolean
{
  // The kernel identifies the file associated with a lock by the device
  // number of the filesystem on which the file resides and its inode
  // number within that filesystem. There is no pathname in the lock
  // record that we could compare with the pathname of the Companion
  // file.
  //
  // Note that the inode number is only meaningful in the context of
  // its filesystem. For example, a file in /tmp could have the same
  // inode number as the file in /dev/shm with the two residing on
  // entirely unrelated filesystems.
  //
  const {major, minor} = device_numbers (dev);

  for (const l of locks.split ("\n"))
  {
    // We are interested in a fairly particular kind of lock here.
    // Companion uses an exclusive flock() lock which the kernel
    // represents in /proc/locks with a line along these lines:
    //
    //  12: FLOCK ADVISORY WRITE 1234 00:2a:123456 0 EOF
    //
    // The expression above captures just the part of the record that
    // identifies the file. We have no particular interest in the PID
    // recorded by the kernel since the lifetime of a flock() lock is
    // tied to the open file description through which it was acquired.
    //
    // A pending request for a lock appears with an additional "->"
    // field preceding the lock type. Such a line won't match our
    // expression, which is what we want here. We are interested in
    // whether the lock has actually been acquired.
    //
    const m = flock_line.exec (l);

    if (m === null)
      continue;

    // There is another little peculiarity of the /proc/locks format
    // in that the device numbers are printed in hexadecimal and the
    // inode number in decimal.
    //
    // Convert them to their numerical representations so that things
    // like the number of leading zeroes in the device numbers are
    // immaterial to the comparison.
    //
    const [, x, y, i] = m;

    if (x !== undefined && y !== undefined && i !== undefined &&
        BigInt (`0x${x}`) === major &&
        BigInt (`0x${y}`) === minor &&
        BigInt (i) === ino)
      return true;
  }

  return false;
}

export function
make_companion_active (io: companion_io = node_companion_io)
  : () => Promise<boolean>
{
  // A fair amount of the logic involved in determining whether Companion
  // is active can be exercised without actually having Companion loaded.
  // To this end, we arrange for the caller to supply the small bit of
  // interaction with the system that the check requires. In a test we
  // can, for example, supply the contents of /proc/locks corresponding
  // to a particular file without having to arrange for the kernel to
  // produce such a record.
  //
  return async (): Promise<boolean> =>
  {
    // The presence of Companion in the running Steam client is indicated
    // by an exclusive flock() lock on a file in /dev/shm whose name is
    // derived from the ID of the user running Steam.
    //
    // The file itself may well survive the termination of Steam. Consider,
    // for example, Steam crashing without giving Companion an opportunity
    // to remove the file. The kernel will release the lock once the last
    // reference to the corresponding open file description is closed.
    // The directory entry may remain there until the next invocation.
    //
    // This makes the lock particularly useful for our purposes since we
    // can establish whether the file is still in use without requiring
    // Companion to have shut down cleanly on the previous invocation.
    //
    const f = await io.identity (`/dev/shm/companion.${String (io.uid)}`);

    // Before going any further, make sure that what we found resembles
    // the file Companion would have created.
    //
    // In particular, /dev/shm is normally writable by other users of the
    // system. The fact that a file happens to have our user ID as part
    // of its name tells us very little about who actually created it.
    //
    // The identity operation used here is based on lstat() so that a
    // symbolic link in place of the Companion file will fail the regular
    // file check.
    //
    if (f === null || !f.file || f.uid !== io.uid)
      return false;

    // Having established the identity of the file, look for the
    // corresponding lock in the kernel's lock table.
    //
    // This allows us to perform the check without opening the Companion
    // file for locking ourselves. The check has no effect on the lock
    // currently held by Companion.
    //
    // Note that there is necessarily a window between obtaining the
    // identity of the file and examining the lock table during which
    // Steam could have exited. The result of this function should be
    // treated as an observation of the running system. It provides no
    // guarantee that Companion will still be active by the time the
    // caller gets around to acting on the result.
    //
    // @@ The contents of /proc/locks can be restricted by the PID
    //    namespace in which procfs was mounted. Is this something we
    //    will need to account for if Xi and Steam end up running in
    //    different namespaces?
    //
    const locks = await io.read_text ("/proc/locks");

    return locks !== null && holds_flock (locks, f.dev, f.ino);
  };
}

export const node_companion_io: companion_io = {
  uid: process.getuid === undefined ? -1 : process.getuid (),

  identity: async (path) =>
  {
    try
    {
      // We want information about the file referred to by this pathname
      // without following a symbolic link that may have been placed
      // there. In particular, following the link would give the caller
      // information about its target and the subsequent regular file
      // check would be of little use in detecting the substitution.
      //
      // Note that we request the bigint variant of the stat structure.
      // An inode number may exceed the range of integers that can be
      // represented exactly by a JavaScript number. It would be fairly
      // unfortunate if we were to lose some of the bits that distinguish
      // one file from another in the very operation that is supposed to
      // establish its identity.
      //
      const s = await lstat (path, {bigint: true});

      return {file: s.isFile (), uid: Number (s.uid), dev: s.dev, ino: s.ino};
    }
    catch
    {
      // Presumably the file does not exist. We treat the other cases
      // where we couldn't establish the identity of the file in much
      // the same way for now since the caller has no basis on which
      // to conclude that Companion is active.
      //
      return null;
    }
  },

  read_text: async (path) =>
  {
    try
    {
      return await readFile (path, "utf8");
    }
    catch
    {
      // We may be running in an environment where /proc/locks is not
      // available to us. For the purposes of the check we interpret
      // this as a failure to establish the presence of Companion.
      //
      // @@ If this turns out to be a common occurrence, we may want to
      //    distinguish this case at the call site.
      //
      return null;
    }
  },
};
