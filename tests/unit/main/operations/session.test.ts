import {
  expect,
  test,
} from "vitest";

import {
  make_op_id,
} from "../../../../xi/main/core/contract";

import {
  make_abandon_session,
  make_disconnect,
} from "../../../../xi/main/operations/session";

import type {
  commit_result,
  session_id,
} from "../../../../xi/main/core/contract";

import type {
  session_deps,
} from "../../../../xi/main/operations/session";

interface fake
{
  readonly deps:  session_deps;
  readonly calls: string[];
}

function
make_fake (removed: commit_result = {kind: "done"}): fake
{
  const calls: string[] = [];

  return {
    calls,
    deps: {
      steam: {
        sign_in:     () => Promise.reject (new Error ("no sign_in")),
        submit_code: (): void => {},
        current:     () => null,
        disconnect:  (s): void => {calls.push (`disconnect ${String (s)}`);},
      },
      credentials: {
        load:   () => Promise.reject (new Error ("no load")),
        save:   () => Promise.reject (new Error ("no save")),
        remove: (): Promise<commit_result> =>
        {
          calls.push ("remove token");
          return Promise.resolve (removed);
        },
      },
    },
  };
}

const ss: session_id  = make_op_id<"disposable"> (5);
const sig: AbortSignal = new AbortController ().signal;

test ("disconnecting keeps the token", async () =>
{
  const f = make_fake ();

  expect (await make_disconnect (f.deps) (ss, sig, () => {}))
    .toEqual ({kind: "done", value: null});
  expect (f.calls).toEqual (["disconnect 5"]);
});

test ("abandoning removes the token", async () =>
{
  const f = make_fake ();

  expect (await make_abandon_session (f.deps) (ss, sig, () => {}))
    .toEqual ({kind: "done", value: null});
  expect (f.calls).toEqual (["disconnect 5", "remove token"]);
});

test ("a token that can't be removed is classified", async () =>
{
  const e = Object.assign (new Error ("x"), {code: "EACCES"});
  const f = make_fake ({kind: "failed", error: e});

  expect (await make_abandon_session (f.deps) (ss, sig, () => {})).toEqual (
    {kind: "failed", failure: {code: "XI-3001", class: "other"}});
});
