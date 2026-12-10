import {
  expect,
  test,
} from "vitest";

import {
  select_depots,
} from "../../../../xi/main/operations/depots";

import type {
  steam_ownership,
} from "../../../../xi/main/core/contract";

// MW2's appinfo, trimmed to the kinds of depot it has.
//
function
manifest (gid: string, size: string): unknown
{
  return {public: {gid, size, download: "1"}};
}

function
make_apps (): Map<number, unknown>
{
  return new Map<number, unknown> ([
    [10180, {depots: {
      10182:  {config: {oslist: "windows"}, manifests: manifest ("82", "400")},
      10183:  {config:    {oslist: "windows", language: "english"},
               manifests: manifest ("83", "700")},
      10185:  {config:    {oslist: "windows", language: "french"},
               manifests: manifest ("85", "700")},
      278280: {config: {oslist: "macos"}, manifests: manifest ("80", "400")},
    }}],
    [10190, {depots: {
      10182:          {config: {oslist: "windows"}, depotfromapp: "10180"},
      10183:          {config:       {oslist: "windows", language: "english"},
                       depotfromapp: "10180"},
      10184:          {config:    {oslist: "windows"},
                       manifests: manifest ("84", "6")},
      10185:          {config:       {oslist: "windows", language: "french"},
                       depotfromapp: "10180"},
      10195:          {config:    {oslist: "windows"},
                       manifests: manifest ("95", "350"),
                       dlcappid:  "10195"},
      228989:         {config:       {oslist: "windows"},
                       depotfromapp: "228980"},
      278280:         {config: {oslist: "macos"}, depotfromapp: "10180"},
      baselanguages:  "english,german",
      branches:       {},
      markdlcdepots:  "1",
    }}],
  ]);
}

function
owning (apps: readonly number[],
        depots: readonly number[]): steam_ownership
{
  return {
    owns_app:   (id) => apps.includes (id),
    owns_depot: (id) => depots.includes (id),
  };
}

const all = owning ([10180, 10190, 10195],
                    [10182, 10183, 10184, 10185, 10195, 228989, 278280]);

test ("the Windows depots in English, the borrowed ones from 10180", () =>
{
  expect (select_depots (make_apps (), all)).toEqual ({
    depots: [{depot: 10182, manifest: "82", size: 400},
             {depot: 10183, manifest: "83", size: 700},
             {depot: 10184, manifest: "84", size: 6},
             {depot: 10195, manifest: "95", size: 350}],
    size:   1456,
  });
});

test ("a depot the account doesn't have is left out", () =>
{
  const r = select_depots (make_apps (),
                           owning ([10190], [10182, 10183, 10184]));

  expect (r?.depots.map ((d) => d.depot)).toEqual ([10182, 10183, 10184]);
});

test ("a DLC's depot comes with the DLC's app", () =>
{
  const r = select_depots (make_apps (),
                           owning ([10190, 10195], [10182, 10183, 10184]));

  expect (r?.depots.map ((d) => d.depot)).toContain (10195);
});

test ("a manifest without its size is unexpected", () =>
{
  const apps = make_apps ();
  apps.set (10180, {depots: {10182: {config:    {oslist: "windows"},
                                     manifests: {public: "82"}},
                             10183: {config:    {oslist: "windows",
                                                 language: "english"},
                                     manifests: manifest ("83", "700")}}});

  expect (select_depots (apps, all)).toBeNull ();
});

test.each ([
  {what: "no multiplayer app", apps: [10180]},
  {what: "no single player app", apps: [10190]},
]) ("$what is unexpected", ({apps}) =>
{
  const a = make_apps ();

  for (const k of [10180, 10190])
  {
    if (!apps.includes (k))
      a.delete (k);
  }

  expect (select_depots (a, all)).toBeNull ();
});

test ("nothing to install is unexpected", () =>
{
  expect (select_depots (make_apps (), owning ([10190], []))).toBeNull ();
});

test ("a size beyond exact numbers is unexpected", () =>
{
  const apps = make_apps ();
  apps.set (10190, {depots: {10184: {
    config:    {oslist: "windows"},
    manifests: manifest ("84", "9007199254740993"),
  }}});

  expect (select_depots (apps, all)).toBeNull ();
});

// Real gids are 64-bit, most too large for a number: 10182's, for one.
//
test ("a gid beyond exact numbers is kept as it is", () =>
{
  const apps = make_apps ();
  apps.set (10190, {depots: {10184: {
    config:    {oslist: "windows"},
    manifests: manifest ("4763212243329962648", "6"),
  }}});

  expect (select_depots (apps, all)).toEqual ({
    depots: [{depot: 10184, manifest: "4763212243329962648", size: 6}],
    size:   6,
  });
});

test ("a gid that isn't decimal is unexpected", () =>
{
  const apps = make_apps ();
  apps.set (10190, {depots: {10184: {
    config:    {oslist: "windows"},
    manifests: manifest ("84x", "6"),
  }}});

  expect (select_depots (apps, all)).toBeNull ();
});
