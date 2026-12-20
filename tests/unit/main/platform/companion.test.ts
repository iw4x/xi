import {
  expect,
  test,
} from "vitest";

import {
  device_numbers,
  holds_flock,
  make_companion_active,
} from "../../../../xi/main/platform/companion";

import type {
  file_identity,
} from "../../../../xi/main/platform/companion";

const status = "/dev/shm/companion.1000";

const ours: file_identity = {file: true, uid: 1000, dev: 0x1an, ino: 6789n};

const locked = "1: POSIX  ADVISORY  WRITE 4242 00:1a:6789 0 EOF\n" +
               "2: FLOCK  ADVISORY  WRITE 5151 00:1a:6789 0 EOF\n";

function
make_active (f: file_identity | null,
             locks: string | null): () => Promise<boolean>
{
  return make_companion_active ({
    uid:       1000,
    identity:  (p): Promise<file_identity | null> =>
      Promise.resolve (p === status ? f : null),
    read_text: (p): Promise<string | null> =>
      Promise.resolve (p === "/proc/locks" ? locks : null),
  });
}

test ("the device splits as glibc's major() and minor() do", () =>
{
  expect (device_numbers (0x1an)).toEqual ({major: 0n, minor: 0x1an});
  expect (device_numbers (0x803n)).toEqual ({major: 8n, minor: 3n});
  expect (device_numbers (0x100345n)).toEqual ({major: 3n, minor: 0x145n});
});

test ("only an exclusive flock on the file counts", () =>
{
  expect (holds_flock (locked, 0x1an, 6789n)).toBe (true);
  expect (holds_flock (locked, 0x1an, 6790n)).toBe (false);
  expect (holds_flock (locked, 0x1bn, 6789n)).toBe (false);

  expect (holds_flock ("1: FLOCK  ADVISORY  READ 5151 00:1a:6789 0 EOF\n",
                       0x1an, 6789n)).toBe (false);
  expect (holds_flock ("1: -> FLOCK  ADVISORY  WRITE 5151 00:1a:6789 0 EOF\n",
                       0x1an, 6789n)).toBe (false);
});

test ("Companion is active while its module holds the lock", async () =>
{
  expect (await make_active (ours, locked) ()).toBe (true);
});

test.each ([
  {what: "no status file",       f: null},
  {what: "a link",               f: {...ours, file: false}},
  {what: "another user's file",  f: {...ours, uid: 0}},
]) ("$what isn't Companion", async ({f}) =>
{
  expect (await make_active (f, locked) ()).toBe (false);
});

test ("a file nobody locks isn't Companion", async () =>
{
  expect (await make_active (ours, "") ()).toBe (false);
  expect (await make_active (ours, null) ()).toBe (false);
});
