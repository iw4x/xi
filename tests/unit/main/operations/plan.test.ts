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

function
run (ownership: steam_result<steam_ownership>)
  : ReturnType<ReturnType<typeof make_plan>>
{
  const plan = make_plan ({steam: {
    ...no_steam,
    ownership: () => Promise.resolve (ownership),
  }});

  return plan (ss, new AbortController ().signal, () => {});
}

const owner: steam_ownership = {
  owns_app:   (id) => id === 10190,
  owns_depot: (id) => [10182, 10183, 10184].includes (id),
};

test ("an owner gets the pinned depots", async () =>
{
  const r = await run ({kind: "done", value: owner});

  expect (r.kind === "done" && r.value.kind === "owned"
    ? r.value.depots.map ((d) => [d.depot, d.manifest])
    : r).toEqual ([[10182, "4763212243329962648"],
                   [10183, "7912706349157053103"],
                   [10184, "5097141936470808264"]]);
});

test ("an account without the multiplayer app doesn't own it", async () =>
{
  const none: steam_ownership = {owns_app: () => false,
                                 owns_depot: () => true};

  expect (await run ({kind: "done", value: none})).toEqual (
    {kind: "done", value: {kind: "not_owned"}});
});

test ("an account without a needed depot doesn't own it", async () =>
{
  const part: steam_ownership = {owns_app:   (id) => id === 10190,
                                 owns_depot: (id) => id === 10184};

  expect (await run ({kind: "done", value: part})).toEqual (
    {kind: "done", value: {kind: "not_owned"}});
});

test ("an ownership timeout is XI-2000", async () =>
{
  expect (await run ({kind: "failed", error: {kind: "timeout"}})).toEqual (
    {kind: "failed", failure: {code: "XI-2000", class: "network"}});
});

test ("an explicit rate limit has no deadline", async () =>
{
  expect (await run ({kind: "failed", error: {kind: "eresult", eresult: 84}}))
    .toEqual ({kind:  "done",
               value: {kind: "rate_limited", retry_at_ms: null}});
});

test ("another EResult is Steam's refusal", async () =>
{
  expect (await run ({kind: "failed", error: {kind: "eresult", eresult: 2}}))
    .toEqual ({kind: "failed", failure: {code: "XI-1002", class: "other"}});
});

test ("cancelled during ownership", async () =>
{
  expect (await run ({kind: "cancelled"})).toEqual ({kind: "cancelled"});
});
