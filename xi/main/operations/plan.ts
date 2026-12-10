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
    // Start by getting the account's ownership information. We will
    // need this information twice: here to establish whether we can
    // install the game and later, when looking at the appinfo, to figure
    // out which of the available depots apply to this account.
    //
    // In particular, there is no point in asking Steam for the appinfo
    // until we know that the account actually has the game.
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

    // Now that we know the account has the game, get the information
    // necessary to figure out what to install.
    //
    // We need the appinfo of both applications since some of the depots
    // listed in the multiplayer appinfo refer us back to the single
    // player application for the actual depot information. So get both
    // in one go and let select_depots() sort this out.
    //
    // Note that we are still using the same session from which we got
    // the ownership information above. The resulting plan is for the
    // account associated with this session.
    //
    const i = await deps.steam.app_info (
      ss, [single_player_app, multiplayer_app], sig);

    // Much like with the ownership request above, there is nothing to
    // clean up if we are no longer interested in the answer.
    //
    // Note also that Steam may rate-limit us at this point having
    // successfully answered the ownership request. We handle this the
    // same way as if it had happened earlier.
    //
    if (i.kind === "cancelled")
      return i;

    if (i.kind === "failed")
      return fail (i.error);

    // We now have all the information from Steam that should be necessary
    // to establish what we need to download. The rest is a matter of
    // interpreting the appinfo in light of what the account owns (see
    // select_depots() for the details).
    //
    // Keeping this part separate from the Steam requests is quite handy
    // since we can exercise the depot selection logic with previously
    // obtained appinfo without having to talk to Steam every time.
    //
    const d = select_depots (i.value, o.value);

    // If we couldn't come up with a depot plan at this point, then
    // something about the information we got from Steam is presumably
    // different from what we expect. In particular, we have already
    // established that the account owns the game, so reporting that it
    // doesn't would be rather misleading.
    //
    // @@ We may want to distinguish the various reasons why depot
    //    selection can fail if we find ourselves having to diagnose
    //    changes to the game's appinfo. For now all we know here is
    //    that we couldn't establish a usable plan.
    //
    // Once we have the plan, there is nothing further for this operation
    // to do. The machine can proceed with the installation knowing what
    // it will eventually need to download from Steam.
    //
    return d === null
      ? {kind: "failed", failure: {code: "XI-2001", class: "other"}}
      : {kind: "done", value: {kind: "owned", ...d}};
  };
}
