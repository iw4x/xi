import {
  expect,
  test,
} from "vitest";

import {
  secret,
} from "../../../../xi/shared/secret";

import {
  make_op_id,
} from "../../../../xi/main/core/contract";

import {
  make_run,
} from "../../../../xi/main/operations/run";

import {
  installed,
  ss,
} from "../core/fixtures";

import {
  no_steam,
} from "./no-steam";

import type {
  run_deps,
} from "../../../../xi/main/operations/run";

import type {
  session_id,
  steam_result,
  steam_ownership,
  steam_sign_in_result,
} from "../../../../xi/main/core/contract";

function
ignore (): void
{
}

function
refuse (what: string): () => never
{
  return () => {throw new Error (`no ${what}`);};
}

function
make_deps (o: Partial<run_deps> = {}): run_deps
{
  return {
    steam:           no_steam,
    cdn:             {index:    refuse ("index"),
                      history:  refuse ("history"),
                      manifest: refuse ("manifest"),
                      object:   refuse ("object")},
    store:           {load: refuse ("load"), commit: refuse ("commit")},
    credentials:     {load:   refuse ("load"),
                      save:   refuse ("save"),
                      remove: refuse ("remove")},
    log:             {debug: ignore, info: ignore,
                      warn:  ignore, error: ignore},
    make_tree:       refuse ("tree"),
    free_space:      refuse ("free_space"),
    platform:        "linux",
    shortcuts:       {make:    refuse ("make"),
                      remove:  refuse ("remove"),
                      missing: refuse ("missing")},
    library:         {add:     refuse ("add"),
                      remove:  refuse ("remove"),
                      missing: refuse ("missing")},
    find_steam_root: refuse ("find_steam_root"),
    list_drives:     refuse ("list_drives"),
    icons:           "/icons",
    installer:       null,
    launcher:        {platform:         "win32",
                      env:              {},
                      log:              {debug: ignore, info: ignore,
                                         warn:  ignore, error: ignore},
                      started_by_steam: false,
                      find_steam_root:  refuse ("find_steam_root"),
                      exists:           (): Promise<boolean> =>
                        Promise.resolve (true),
                      list:             refuse ("list"),
                      make_dir:         refuse ("make_dir"),
                      write_text:       refuse ("write_text"),
                      start:            (): Promise<void> => Promise.resolve (),
                      run:              refuse ("run"),
                      is_deck:          refuse ("is_deck"),
                      steam_running:    refuse ("steam_running"),
                      is_file:          refuse ("is_file"),
                      make_executable:  refuse ("make_executable"),
                      companion_active: refuse ("companion_active"),
                      which:            refuse ("which"),
                      wait:             refuse ("wait")},
    ...o,
  };
}

const sig = new AbortController ().signal;

test ("a sign-in's session is its operation's id", async () =>
{
  const used: session_id[] = [];
  const run = make_run (make_deps ({steam: {
    ...no_steam,
    sign_in: (s): Promise<steam_sign_in_result> =>
    {
      used.push (s);
      return Promise.resolve ({kind: "done", account: "user"});
    },
  }}));

  const r = await run (make_op_id<"disposable"> (9),
                       {operation: "sign_in",
                        input:     {kind:     "password",
                                    account:  "user",
                                    password: new secret ("pw")}},
                       sig,
                       () => {});

  expect (r).toEqual ({operation: "sign_in",
                       outcome:   {kind: "done", value: {account: "user"}}});
  expect (used).toEqual ([9]);
});

test ("a request reaches its operation with its fields", async () =>
{
  const run = make_run (make_deps ({steam: {
    ...no_steam,
    ownership: (s): Promise<steam_result<steam_ownership>> =>
      Promise.resolve (s === ss
        ? {kind: "done", value: {owns_app:   () => false,
                                 owns_depot: () => false,
                                 licenses:   () => []}}
        : {kind: "cancelled"}),
  }}));

  expect (await run (make_op_id<"disposable"> (1),
                     {operation: "plan", session: ss},
                     sig,
                     () => {}))
    .toEqual ({operation: "plan",
               outcome:   {kind: "done", value: {kind: "not_owned"}}});
});

const installing = ["install_xi", "hand_over"] as const;

test.each (installing) ("%s isn't available installed", async (n) =>
{
  const run = make_run (make_deps ());

  await expect (run (make_op_id<"mutating"> (1), {operation: n}, sig,
                     () => {}))
    .rejects.toThrow ("isn't available");
});

test ("hand_over starts the installed copy", async () =>
{
  let started = 0;
  const run = make_run (make_deps ({installer: {
    source:      "/a/Xi.AppImage",
    destination: "/b/Xi.AppImage",
    icon:        new Uint8Array (),
    icon_file:   "/b/xi.png",
    entry_file:  "/c/xi.desktop",
    copy:        refuse ("copy"),
    log:         {debug: ignore, info: ignore, warn: ignore, error: ignore},
    start:       (): Promise<void> => {started++; return Promise.resolve ();},
  }}));

  expect (await run (make_op_id<"mutating"> (1), {operation: "hand_over"},
                     sig, () => {}))
    .toEqual ({operation: "hand_over",
               outcome:   {kind: "done", value: null}});
  expect (started).toBe (1);
});

test ("a launch starts the client", async () =>
{
  const run = make_run (make_deps ());

  expect (await run (make_op_id<"mutating"> (1),
                     {operation:    "launch",
                      installation: installed,
                      client:       "iw4x"},
                     sig, () => {}))
    .toEqual ({operation: "launch",
               outcome:   {kind: "done", value: null}});
});
