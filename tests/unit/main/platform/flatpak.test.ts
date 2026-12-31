import {
  expect,
  test,
} from "vitest";

import {
  make_flatpak_access,
  parse_filesystems,
} from "../../../../xi/main/platform/flatpak";

import type {
  flatpak_io,
  flatpak_result,
} from "../../../../xi/main/platform/flatpak";

interface fake
{
  readonly io:   flatpak_io;
  readonly runs: string[];
}

function
make_io (shown: flatpak_result,
         changed: flatpak_result = {status: 0, stdout: ""}): fake
{
  const runs: string[] = [];

  return {
    runs,
    io: {
      run: (args): Promise<flatpak_result> =>
      {
        runs.push (args.join (" "));
        return Promise.resolve (args.includes ("--show") ? shown : changed);
      },
    },
  };
}

const show = "override --user --show com.valvesoftware.Steam";

const overrides = "[Context]\n" +
                  "filesystems=/a;!/b;/c:ro;xdg-music:ro;\n" +
                  "\n" +
                  "[Environment]\n" +
                  "filesystems=/d\n";

test ("the Context group's filesystems, granted ones only", () =>
{
  expect (parse_filesystems (overrides)).toEqual (["/a", "/c", "xdg-music"]);
  expect (parse_filesystems ("")).toEqual ([]);
  expect (parse_filesystems ("[Context]\nshared=network;\n")).toEqual ([]);
});

test ("granting asks only for what isn't granted", async () =>
{
  const f = make_io ({status: 0, stdout: overrides});

  expect (await make_flatpak_access (f.io).grant (["/a", "/x", "/y z"]))
    .toBe ("changed");
  expect (f.runs).toEqual ([
    show,
    "override --user --filesystem=/x --filesystem=/y z " +
    "com.valvesoftware.Steam",
  ]);
});

test ("granting what is granted changes nothing", async () =>
{
  const f = make_io ({status: 0, stdout: overrides});

  expect (await make_flatpak_access (f.io).grant (["/a", "/c"]))
    .toBe ("unchanged");
  expect (f.runs).toEqual ([show]);
});

test ("revoking takes only what is granted", async () =>
{
  const f = make_io ({status: 0, stdout: overrides});

  expect (await make_flatpak_access (f.io).revoke (["/a", "/b", "/x"]))
    .toBe ("changed");
  expect (f.runs).toEqual ([
    show,
    "override --user --nofilesystem=/a com.valvesoftware.Steam",
  ]);
});

test ("a flatpak that fails is a failure", async () =>
{
  expect (await make_flatpak_access (
    make_io ({status: 1, stdout: ""}).io).grant (["/x"])).toBe ("failed");
  expect (await make_flatpak_access (
    make_io ({status: -1, stdout: ""}).io).revoke (["/a"])).toBe ("failed");
  expect (await make_flatpak_access (
    make_io ({status: 0, stdout: ""}, {status: 1, stdout: ""}).io)
    .grant (["/x"])).toBe ("failed");
});
