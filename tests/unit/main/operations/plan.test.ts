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
  log_fields,
  logger,
  steam_license,
  steam_ownership,
  steam_result,
} from "../../../../xi/main/core/contract";

interface entry
{
  readonly what:   string;
  readonly fields: log_fields | undefined;
}

function
make_log (es: entry[]): logger
{
  return {
    debug: (): void => {},
    info:  (what, fields): void => {es.push ({what, fields});},
    warn:  (): void => {},
    error: (): void => {},
  };
}

function
run (ownership: steam_result<steam_ownership>,
     es: entry[] = []): ReturnType<ReturnType<typeof make_plan>>
{
  const plan = make_plan ({
    steam: {
      ...no_steam,
      ownership: () => Promise.resolve (ownership),
    },
    log: make_log (es),
  });

  return plan (ss, new AbortController ().signal, () => {});
}

function
owning (apps: readonly number[],
        depots: readonly number[],
        licenses: readonly steam_license[] = []): steam_ownership
{
  return {
    owns_app:   (id) => apps.includes (id),
    owns_depot: (id) => depots.includes (id),
    licenses:   () => licenses,
  };
}

const owner = owning ([10190], [10182, 10183, 10184]);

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
  const none = owning ([], [10182, 10183, 10184]);

  expect (await run ({kind: "done", value: none})).toEqual (
    {kind: "done", value: {kind: "not_owned"}});
});

test ("an account without a needed depot doesn't own it", async () =>
{
  const part = owning ([10190], [10184]);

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

const russian: steam_license = {
  package:   2432,
  flags:     0,
  territory: 0,
  country:   "RU",
  apps:      [10180, 10190],
  depots:    [10181, 10182, 10184, 10189],
};

test ("a regional copy is logged and gets its language", async () =>
{
  const other: steam_license = {...russian, package: 2244, apps: [8980],
                                depots: [8981]};
  const unread: steam_license = {...russian, package: 2433, apps: null,
                                 depots: null};
  const es: entry[] = [];

  const r = await run ({kind:  "done",
                        value: owning ([10180, 10190],
                                       [10181, 10182, 10184, 10189],
                                       [russian, other, unread])},
                       es);

  expect (r.kind === "done" && r.value.kind === "owned"
    ? r.value.depots.map ((d) => d.depot)
    : r).toEqual ([10182, 10189, 10184]);

  expect (es).toEqual ([
    {what:   "steam license",
     fields: {package: 2432, flags: 0, territory: 0, country: "RU",
              apps: "10180,10190", depots: "10181,10182,10184,10189"}},
    {what:   "steam license",
     fields: {package: 2433, flags: 0, territory: 0, country: "RU",
              apps: null, depots: null}},
    {what:   "steam ownership",
     fields: {app_10180:   true,
              app_10190:   true,
              app_10195:   false,
              app_10196:   false,
              depot_10182: true,
              depot_10183: false,
              depot_10189: true,
              depot_10193: false,
              depot_10192: false,
              depot_10184: true,
              depot_10195: false,
              depot_10196: false}},
    {what:   "depot plan",
     fields: {value: "owned", depots: "10182,10189,10184"}},
  ]);
});

test ("a copy turned away is logged as not owned", async () =>
{
  const es: entry[] = [];

  await run ({kind: "done", value: owning ([10190], [10184])}, es);
  expect (es.at (-1)).toEqual ({what:   "depot plan",
                                fields: {value: "not_owned"}});

  es.length = 0;

  await run ({kind: "done", value: owning ([], [])}, es);
  expect (es.at (-1)).toEqual ({what:   "depot plan",
                                fields: {value: "not_owned"}});
});
