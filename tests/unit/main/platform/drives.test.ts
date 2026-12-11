import {
  describe,
  expect,
  test,
} from "vitest";

import {
  cim_query,
  list_drives,
  parse_logical_disks,
  parse_mountinfo,
} from "../../../../xi/main/platform/drives";

import type {
  drives_io,
} from "../../../../xi/main/platform/drives";

describe ("Windows", () =>
{
  const disks = JSON.stringify ([
    {DeviceID: "C:", VolumeName: "",      DriveType: 3},
    {DeviceID: "D:", VolumeName: "Games", DriveType: 3},
    {DeviceID: "E:", VolumeName: "USB",   DriveType: 2},
    {DeviceID: "F:", VolumeName: "Share", DriveType: 4},
    {DeviceID: "G:", VolumeName: "DVD",   DriveType: 5},
  ]);

  test ("local and removable disks, the system drive first", () =>
  {
    expect (parse_logical_disks (disks, "c:", "C:\\Users\\u")).toEqual ([
      {label: "C:",    mount: "C:\\", root: "C:\\Users\\u\\Games\\IW4x"},
      {label: "Games", mount: "D:\\", root: "D:\\Games\\IW4x"},
      {label: "USB",   mount: "E:\\", root: "E:\\Games\\IW4x"},
    ]);
  });

  test ("the system drive comes first wherever it is listed", () =>
  {
    expect (parse_logical_disks (disks, "D:", null).map ((v) => v.mount))
      .toEqual (["D:\\", "C:\\", "E:\\"]);
  });

  test ("one disk comes without the array, and none as nothing", () =>
  {
    const one = JSON.stringify ({DeviceID: "D:", VolumeName: "X",
                                 DriveType: 3});

    expect (parse_logical_disks (one, "C:", null).map ((v) => v.mount))
      .toEqual (["D:\\"]);
    expect (parse_logical_disks ("\r\n", "C:", null)).toEqual ([]);
  });

  test ("a drive without free space isn't offered", async () =>
  {
    const io: drives_io = {
      platform:   "win32",
      home:       "C:\\Users\\u",
      env:        {SystemDrive: "C:", USERPROFILE: "C:\\Users\\u"},
      powershell: (c) => c === cim_query
        ? Promise.resolve (disks)
        : Promise.reject (new Error ("unexpected")),
      read_text:  () => Promise.reject (new Error ("no files on Windows")),
      labels:     () => Promise.resolve (new Map ()),
      free_size:  (p) => p === "E:\\"
        ? Promise.reject (new Error ("no card"))
        : Promise.resolve (100),
      writable:   () => Promise.resolve (true),
    };

    expect ((await list_drives (io)).map ((d) => [d.root, d.free_size]))
      .toEqual ([["C:\\Users\\u\\Games\\IW4x", 100],
                 ["D:\\Games\\IW4x", 100]]);
  });
});

describe ("Linux", () =>
{
  const line = (id: number, dev: string, point: string, opts: string,
                fstype: string, source: string): string =>
    `${String (id)} 1 ${dev} / ${point} ${opts} shared:1 - ${fstype} ` +
    `${source} rw`;

  const mountinfo = [
    line (20, "0:30", "/", "rw,relatime", "btrfs", "/dev/nvme0n1p3"),
    line (21, "0:30", "/home", "rw,relatime", "btrfs", "/dev/nvme0n1p3"),
    line (22, "0:5", "/proc", "rw", "proc", "proc"),
    line (23, "8:1", "/run/media/u/Big\\040Disk", "rw", "ext4", "/dev/sda1"),
    line (24, "8:2", "/run/media/u/Old", "ro", "ext4", "/dev/sda2"),
    line (25, "8:3", "/mnt/theirs", "rw", "ntfs3", "/dev/sda3"),
    line (26, "8:4", "/srv/data", "rw", "xfs", "/dev/sda4"),
    line (27, "7:0", "/var/lib/snapd/snap/x/1", "ro", "squashfs",
          "/dev/loop0"),
    line (28, "8:1", "/run/media/u/bind", "rw", "ext4", "/dev/sda1"),
    line (29, "0:40", "/media/u/ram", "rw", "tmpfs", "tmpfs"),
    "",
  ].join ("\n");

  test ("mountinfo is parsed, escapes and optional fields included", () =>
  {
    const ms = parse_mountinfo (
      "36 35 98:0 /mnt1 /mnt\\0402 rw,noatime master:1 propagate_from:2 " +
      "- ext3 /dev/root rw,errors=continue\n");

    expect (ms).toEqual ([{device: "98:0", point: "/mnt 2", fstype: "ext3",
                           source: "/dev/root", ro: false}]);
  });

  test ("home's drive first, then the user's drives, once", async () =>
  {
    const io: drives_io = {
      platform:   "linux",
      home:       "/home/u",
      env:        {},
      powershell: () => Promise.reject (new Error ("no PowerShell")),
      read_text:  (p) => p === "/proc/self/mountinfo"
        ? Promise.resolve (mountinfo)
        : Promise.reject (new Error ("unexpected")),
      labels:     () => Promise.resolve (
        new Map ([["/dev/sda1", "Big Disk Label"]])),
      free_size:  () => Promise.resolve (5),
      writable:   (p) => Promise.resolve (p !== "/mnt/theirs"),
    };

    expect (await list_drives (io)).toEqual ([
      {label: "Home", mount: "/home", root: "/home/u/Games/IW4x",
       free_size: 5},
      {label: "Big Disk Label", mount: "/run/media/u/Big Disk",
       root: "/run/media/u/Big Disk/IW4x", free_size: 5},
    ]);
  });
});
