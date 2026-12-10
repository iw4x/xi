import {
  classify_steam,
} from "./classify";

import {
  multiplayer_app,
  select_depots,
  single_player_app,
} from "./depots";

import type {
  failure,
} from "../../shared/view";

import type {
  operation,
  plan_value,
  session_id,
  steam,
  steam_error,
} from "../core/contract";

// Establish through the session whether the account owns the game, and
// which depots to install. Cancelling abandons the wait for Steam, whose
// answer is then dropped.
//

export interface plan_deps
{
  readonly steam: steam;
}

// Steam's EResult for an explicit rate limit, the only failure we take for
// one.
//
const rate_limit_exceeded = 84;

type plan = operation<session_id, plan_value, never, failure>;

function
fail (e: steam_error): Awaited<ReturnType<plan>>
{
  return e.kind === "eresult" && e.eresult === rate_limit_exceeded
    ? {kind: "done", value: {kind: "rate_limited", retry_at_ms: null}}
    : {kind: "failed", failure: classify_steam (e)};
}

export function
make_plan (deps: plan_deps): plan
{
  return async (ss, sig) =>
  {
    // See what the account has. The game is the multiplayer app.
    //
    const o = await deps.steam.ownership (ss, sig);

    if (o.kind === "cancelled")
      return o;

    if (o.kind === "failed")
      return fail (o.error);

    if (!o.value.owns_app (multiplayer_app))
      return {kind: "done", value: {kind: "not_owned"}};

    // Select the depots from both apps' appinfo.
    //
    const i = await deps.steam.app_info (
      ss, [single_player_app, multiplayer_app], sig);

    if (i.kind === "cancelled")
      return i;

    if (i.kind === "failed")
      return fail (i.error);

    const d = select_depots (i.value, o.value);

    return d === null
      ? {kind: "failed", failure: {code: "XI-2001", class: "other"}}
      : {kind: "done", value: {kind: "owned", ...d}};
  };
}
