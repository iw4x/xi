import {
  classify_steam,
} from "./classify";

import {
  multiplayer_app,
  select_depots,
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

// Establish whether we can install the game using the signed-in account
// and, if so, what exactly we need to get from Steam. The resulting depot
// plan is what we will use later to download the game.
//
// Note that at this stage we are only gathering information from Steam.
// In particular, there is nothing we need to undo if the operation is
// cancelled. We simply stop waiting for the outstanding request and let
// the Steam implementation discard its eventual answer.
//
export interface plan_deps
{
  readonly steam: steam;
}

// Steam's EResult::RateLimitExceeded. For now we only recognize an
// explicit indication from Steam that we are being rate-limited (see
// fail() below).
//
const rate_limit_exceeded = 84;

type plan = operation<session_id, plan_value, never, failure>;

function
fail (e: steam_error): Awaited<ReturnType<plan>>
{
  // There is one Steam error that we want to handle specially here.
  // If Steam tells us that we have made too many requests, we want the
  // machine to know that it can try establishing the plan again later
  // using the same session. This is why we return it as one of the
  // possible results of the operation.
  //
  // Unfortunately, the EResult itself doesn't tell us how long we need
  // to wait, so leave the retry time unspecified.
  //
  // @@ I wonder if there is a way to get a more useful indication of
  //    when Steam will start accepting these requests again. For now
  //    there is little point in guessing a time that we cannot promise
  //    to the user.
  //
  return e.kind === "eresult" && e.eresult === rate_limit_exceeded
    ? {kind: "done", value: {kind: "rate_limited", retry_at_ms: null}}
    : {kind: "failed", failure: classify_steam (e)};
}

export function
make_plan (deps: plan_deps): plan
{
  return async (ss, sig) =>
  {
    // Start by getting the account's ownership information. We need it
    // twice: here to establish whether the account has the game, and
    // below to see which of the pinned depots it has.
    //
    const o = await deps.steam.ownership (ss, sig);

    // If we were asked to stop waiting for Steam, then we are done here.
    // Note that in this case we may never have received the ownership
    // information and so cannot say anything about whether the account
    // has the game.
    //
    if (o.kind === "cancelled")
      return o;

    if (o.kind === "failed")
      return fail (o.error);

    // Recall that what we are installing is the multiplayer game. Steam
    // knows about the single player and multiplayer parts of MW2 as two
    // separate applications, with a good portion of the content needed
    // by multiplayer coming from the single player application.
    //
    // As far as establishing ownership of the game goes, all we care
    // about here is whether the account has the multiplayer application.
    // We will deal with the relationship between the two applications
    // when figuring out where the actual content comes from.
    //
    // Note that getting this far means Steam has successfully answered
    // our ownership query. We can now tell the machine that the account
    // doesn't have the game, which it can present to the user as such.
    //
    if (!o.value.owns_app (multiplayer_app))
      return {kind: "done", value: {kind: "not_owned"}};

    // We already know which depots (and which versions thereof) we need
    // in order to put together an installation of MW2 (see depots.ts).
    // What remains to be established is whether the account we are
    // signed in with has access to them.
    //
    // Note that for the purposes of installing IW4x, we consider the
    // account to own the game if it has access to all the depots that
    // make up the base game. If even one of these is missing, there is
    // little we can do with the remaining depots since we cannot put
    // together an installation that IW4x can run against.
    //
    // The DLC depots are optional and we include whichever of them
    // the account is entitled to.
    //
    //
    const d = select_depots (o.value);

    return d === null
      ? {kind: "done", value: {kind: "not_owned"}}
      : {kind: "done", value: {kind: "owned", ...d}};
  };
}
