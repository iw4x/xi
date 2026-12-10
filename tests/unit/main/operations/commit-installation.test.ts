import {
  expect,
  test,
} from "vitest";

import {
  secret,
} from "../../../../xi/shared/secret";

import {
  make_commit_installation,
} from "../../../../xi/main/operations/commit-installation";

import {
  installation,
  ss,
} from "../core/fixtures";

import type {
  commit_result,
  steam_credentials,
} from "../../../../xi/main/core/contract";

import type {
  commit_installation_deps,
} from "../../../../xi/main/operations/commit-installation";

interface fake
{
  readonly deps:  commit_installation_deps;
  readonly calls: string[];
}

function
make_fake (saved: commit_result = {kind: "done"},
           committed: commit_result = {kind: "done"},
           current: steam_credentials | null = {account: "user",
                                                token:   new secret ("tk")})
  : fake
{
  const calls: string[] = [];

  return {
    calls,
    deps: {
      steam: {
        sign_in:     () => Promise.reject (new Error ("no sign_in")),
        submit_code: (): void => {},
        current:     () => current,
        disconnect:  (): void => {},
      },
      credentials: {
        load:   () => Promise.reject (new Error ("no load")),
        remove: () => Promise.reject (new Error ("no remove")),
        save:   (a, t): Promise<commit_result> =>
        {
          calls.push (`save ${a} ${t.reveal ()}`);
          return Promise.resolve (saved);
        },
      },
      store: {
        load:   () => Promise.reject (new Error ("no load")),
        commit: (): Promise<commit_result> =>
        {
          calls.push ("commit");
          return Promise.resolve (committed);
        },
      },
    },
  };
}

const x = {record: {version: 2, installation}, session: ss} as const;
const sig: AbortSignal = new AbortController ().signal;
const denied = Object.assign (new Error ("x"), {code: "EACCES"});

test ("the token is saved, then the record committed", async () =>
{
  const f = make_fake ();

  expect (await make_commit_installation (f.deps) (x, sig, () => {}))
    .toEqual ({kind: "done", value: null});
  expect (f.calls).toEqual (["save user tk", "commit"]);
});

test ("a token that isn't saved commits nothing", async () =>
{
  const f = make_fake ({kind: "failed", error: denied});

  expect (await make_commit_installation (f.deps) (x, sig, () => {}))
    .toEqual ({kind:    "failed",
               failure: {code: "XI-3001", class: "other"}});
  expect (f.calls).toEqual (["save user tk"]);
});

test ("a record that isn't committed is classified", async () =>
{
  const f = make_fake ({kind: "done"}, {kind: "failed", error: denied});

  expect (await make_commit_installation (f.deps) (x, sig, () => {}))
    .toEqual ({kind:    "failed",
               failure: {code: "XI-3001", class: "other"}});
});

test ("a session without a token is a contract violation", async () =>
{
  const f = make_fake ({kind: "done"}, {kind: "done"}, null);

  await expect (make_commit_installation (f.deps) (x, sig, () => {}))
    .rejects.toThrow ("has no token");
});
