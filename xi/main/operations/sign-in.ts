import {
  classify_error,
} from "./classify";

import type {
  sign_in_failure,
} from "../../shared/view";

import type {
  credential_store,
  operation,
  session_id,
  sign_in_input,
  sign_in_value,
  steam,
  steam_sign_in,
} from "../core/contract";

// Sign in to Steam under the operation's id, which becomes the session's.
// What Steam asks along the way (a Steam Guard code) and gives (a renewed
// token) reaches the runtime as the adapter's events, not through here.
//

export interface sign_in_deps
{
  readonly steam:       steam;
  readonly credentials: credential_store;
}

type sign_in = operation<sign_in_input, sign_in_value, never, sign_in_failure>;

export function
make_sign_in (deps: sign_in_deps): (ss: session_id) => sign_in
{
  return (ss) => async (x, sig) =>
  {
    // Get what to sign in with: the password as given, and otherwise the
    // saved token, which load only reported the account of.
    //
    let w: steam_sign_in;

    if (x.kind === "password")
      w = x;
    else
    {
      const c = await deps.credentials.load ();

      switch (c.kind)
      {
        case "saved":
          w = {kind: "token", account: c.account, token: c.token};
          break;
        case "none":
          return {kind:    "failed",
                  failure: {reason:  "other",
                            failure: {code: "XI-0000", class: "other"}}};
        case "failed":
          return {kind:    "failed",
                  failure: {reason:  "other",
                            failure: classify_error (c.error)}};
      }
    }

    // Sign in. A sign-in that doesn't get through has ended its session.
    //
    const r = await deps.steam.sign_in (ss, w, sig);

    switch (r.kind)
    {
      case "done":      return {kind: "done", value: {account: r.account}};
      case "failed":    return {kind: "failed", failure: r.failure};
      case "cancelled": return {kind: "cancelled"};
    }
  };
}
