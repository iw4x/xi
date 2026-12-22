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
  make_sign_in,
} from "../../../../xi/main/operations/sign-in";

import {
  no_steam,
} from "./no-steam";

import type {
  credentials_load,
  outcome,
  session_id,
  sign_in_input,
  sign_in_value,
  steam_sign_in,
  steam_sign_in_result,
} from "../../../../xi/main/core/contract";

import type {
  sign_in_failure,
} from "../../../../xi/shared/view";

interface fake
{
  readonly asked: [session_id, string][];
  run (x: sign_in_input): Promise<outcome<sign_in_value, sign_in_failure>>;
}

const ss: session_id = make_op_id<"disposable"> (3);

function
make_fake (result: steam_sign_in_result,
           saved: credentials_load = {kind: "none"}): fake
{
  const asked: [session_id, string][] = [];

  const describe = (w: steam_sign_in): string =>
  {
    switch (w.kind)
    {
      case "password": return `${w.account}:${w.password.reveal ()}`;
      case "token":    return `${w.account}+${w.token.reveal ()}`;
      case "qr":       return "qr";
    }
  };

  const op = make_sign_in ({
    credentials: {
      load:   () => Promise.resolve (saved),
      save:   () => Promise.reject (new Error ("no save")),
      remove: () => Promise.reject (new Error ("no remove")),
    },
    steam: {
      ...no_steam,
      sign_in: (s, w): Promise<steam_sign_in_result> =>
      {
        asked.push ([s, describe (w)]);
        return Promise.resolve (result);
      },
    },
  }) (ss);

  return {
    asked,
    run: (x) => op (x, new AbortController ().signal, () => {}),
  };
}

test ("a password signs in under the operation's id", async () =>
{
  const f = make_fake ({kind: "done", account: "user"});

  expect (await f.run ({kind:     "password",
                        account:  "user",
                        password: new secret ("pw")}))
    .toEqual ({kind: "done", value: {account: "user"}});
  expect (f.asked).toEqual ([[ss, "user:pw"]]);
});

test ("a QR code signs in without the store, as Steam's account", async () =>
{
  const saved: credentials_load = {kind:    "saved",
                                   account: "saved",
                                   token:   new secret ("tk")};
  const f = make_fake ({kind: "done", account: "soap"}, saved);

  expect (await f.run ({kind: "qr"}))
    .toEqual ({kind: "done", value: {account: "soap"}});
  expect (f.asked).toEqual ([[ss, "qr"]]);
});

test ("the saved token signs in with its account", async () =>
{
  const saved: credentials_load = {kind:    "saved",
                                   account: "saved",
                                   token:   new secret ("tk")};
  const f = make_fake ({kind: "done", account: "saved"}, saved);

  expect (await f.run ({kind: "token"}))
    .toEqual ({kind: "done", value: {account: "saved"}});
  expect (f.asked).toEqual ([[ss, "saved+tk"]]);
});

test ("a token gone since the load is XI-0000", async () =>
{
  const f = make_fake ({kind: "done", account: "x"});

  expect (await f.run ({kind: "token"})).toEqual ({
    kind:    "failed",
    failure: {reason: "other", failure: {code: "XI-0000", class: "other"}},
  });
  expect (f.asked).toEqual ([]);
});

test ("a store that fails is classified", async () =>
{
  const e = Object.assign (new Error ("x"), {code: "EACCES"});
  const f = make_fake ({kind: "done", account: "x"}, {kind:  "failed",
                                                      error: e});

  expect (await f.run ({kind: "token"})).toEqual ({
    kind:    "failed",
    failure: {reason: "other", failure: {code: "XI-3001", class: "other"}},
  });
});

test.each ([
  {kind: "failed", failure: {reason: "credentials"}},
  {kind: "cancelled"},
] as const) ("Steam's $kind passes through", async (r) =>
{
  const f = make_fake (r);

  expect (await f.run ({kind:     "password",
                        account:  "user",
                        password: new secret ("pw")})).toEqual (r);
});
