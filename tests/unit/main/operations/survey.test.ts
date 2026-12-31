import {
  expect,
  test,
} from "vitest";

import {
  make_survey,
} from "../../../../xi/main/operations/survey";

import type {
  found_drive,
  survey_value,
} from "../../../../xi/main/core/contract";

import type {
  steam_root,
} from "../../../../xi/main/platform/steam-root";

import type {
  failure,
} from "../../../../xi/shared/view";

const d: found_drive = {label: "Home", mount: "/home", root: "/home/u/G",
                        free_size: 1};

async function
survey (drives: Promise<readonly found_drive[]>,
        steam: Promise<steam_root | null>): Promise<survey_value | failure>
{
  const f = make_survey ({list_drives:     () => drives,
                          find_steam_root: () => steam});
  const o = await f (null, new AbortController ().signal, () => {});

  switch (o.kind)
  {
    case "done":      return o.value;
    case "failed":    return "kind" in o.failure
      ? {code: "XI-0002", class: "other"}
      : o.failure;
    case "cancelled": throw new Error ("a survey is never cancelled");
  }
}

test ("the drives, and Steam", async () =>
{
  expect (await survey (Promise.resolve ([d]),
                        Promise.resolve ({path: "/s", kind: "native"})))
    .toEqual ({drives: [d], steam: "native"});
});

test ("a Flatpak's Steam is told apart", async () =>
{
  expect (await survey (Promise.resolve ([d]),
                        Promise.resolve ({path: "/s", kind: "flatpak"})))
    .toMatchObject ({steam: "flatpak"});
});

test ("no Steam, and Steam that can't be found, are no Steam", async () =>
{
  expect (await survey (Promise.resolve ([d]), Promise.resolve (null)))
    .toMatchObject ({steam: "none"});
  expect (await survey (Promise.resolve ([d]),
                        Promise.reject (new Error ("x"))))
    .toMatchObject ({steam: "none"});
});

test ("drives that can't be listed fail the survey", async () =>
{
  const e = Object.assign (new Error ("x"), {code: "ENOENT"});

  expect (await survey (Promise.reject (e), Promise.resolve (null))).toEqual (
    {code: "XI-3002", class: "other"});
});
