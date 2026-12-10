import {
  expect,
  test,
} from "vitest";

import {
  make_plan,
} from "../../../../xi/main/operations/plan";

import {
  ss,
} from "../core/fixtures";

import {
  no_steam,
} from "./no-steam";

import type {
  steam_ownership,
  steam_result,
} from "../../../../xi/main/core/contract";

// A Steam whose ownership and app info answer with the results given.
//
function
run (ownership: steam_result<steam_ownership>,
     info: steam_result<ReadonlyMap<number, unknown>> = {kind: "cancelled"})
  : ReturnType<ReturnType<typeof make_plan>>
{
  const plan = make_plan ({steam: {
    ...no_steam,
    ownership: () => Promise.resolve (ownership),
    app_info:  () => Promise.resolve (info),
  }});

  return plan (ss, new AbortController ().signal, () => {});
}

const owner: steam_ownership = {
  owns_app:   (id) => id === 10190,
  owns_depot: (id) => id === 10184,
};

const apps = new Map<number, unknown> ([
  [10180, {depots: {}}],
  [10190, {depots: {10184: {
    config:    {oslist: "windows"},
    manifests: {public: {gid: "84", size: "6"}},
  }}}],
]);

test ("an owner gets the depots", async () =>
{
  expect (await run ({kind: "done", value: owner},
                     {kind: "done", value: apps})).toEqual ({
    kind:  "done",
    value: {kind:   "owned",
            depots: [{depot: 10184, manifest: "84", size: 6}],
            size:   6},
  });
});

test ("an account without the multiplayer app doesn't own it", async () =>
{
  const none: steam_ownership = {owns_app: () => false,
                                 owns_depot: () => true};

  expect (await run ({kind: "done", value: none})).toEqual (
    {kind: "done", value: {kind: "not_owned"}});
});

test ("an appinfo that isn't MW2's is XI-2001", async () =>
{
  expect (await run ({kind: "done", value: owner},
                     {kind: "done", value: new Map ()})).toEqual (
    {kind: "failed", failure: {code: "XI-2001", class: "other"}});
});

test.each ([
  {what: "ownership", o: {kind: "failed", error: {kind: "timeout"}},
   i: {kind: "cancelled"}},
  {what: "app info", o: {kind: "done", value: owner},
   i: {kind: "failed", error: {kind: "timeout"}}},
] as const) ("a $what timeout is XI-2000", async ({o, i}) =>
{
  expect (await run (o, i)).toEqual (
    {kind: "failed", failure: {code: "XI-2000", class: "network"}});
});

test ("an explicit rate limit has no deadline", async () =>
{
  expect (await run ({kind: "done", value: owner},
                     {kind: "failed", error: {kind: "eresult", eresult: 84}}))
    .toEqual ({kind:  "done",
               value: {kind: "rate_limited", retry_at_ms: null}});
});

test ("another EResult is Steam's refusal", async () =>
{
  expect (await run ({kind: "failed", error: {kind: "eresult", eresult: 2}}))
    .toEqual ({kind: "failed", failure: {code: "XI-1002", class: "other"}});
});

test.each ([
  {what: "ownership", o: {kind: "cancelled"}, i: {kind: "cancelled"}},
  {what: "app info", o: {kind: "done", value: owner}, i: {kind: "cancelled"}},
] as const) ("cancelled during $what", async ({o, i}) =>
{
  expect (await run (o, i)).toEqual ({kind: "cancelled"});
});
