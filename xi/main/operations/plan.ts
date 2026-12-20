import {
  classify_steam,
} from "./classify";

import {
  multiplayer_app,
  pinned_depot_ids,
  select_depots,
} from "./depots";

import type {
  failure,
} from "../../shared/view";

import type {
  log_fields,
  logger,
  operation,
  plan_value,
  session_id,
  steam,
  steam_error,
  steam_ownership,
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
  readonly log:   logger;
}

const game_apps: readonly number[] = [10180, multiplayer_app, 10195, 10196];

function
log_ownership (log: logger, o: steam_ownership): void
{
  // For the purposes of logging, represent a list of IDs as a comma-
  // separated string. Note that we preserve the distinction between
  // an empty list and one that we couldn't obtain. This may be quite
  // significant when trying to figure out why a user who has bought
  // the game failed the ownership check.
  //
  const ids = (v: readonly number[] | null): string | null =>
    v === null ? null : v.join (",");

  // A Steam account may have accumulated a fair number of licenses over
  // the years, most of which are of little interest to us here. We can
  // cut down on the amount of information we log considerably by only
  // considering packages that include at least one of the MW2 app IDs.
  //
  // There is a slight complication in that we may have a license for
  // which we couldn't obtain the list of apps in the corresponding
  // package. In this case we have no way of establishing whether the
  // license is relevant to the game and so log it for good measure.
  //
  for (const l of o.licenses ())
  {
    if (l.apps !== null && !l.apps.some ((a) => game_apps.includes (a)))
      continue;

    // The idea here is to retain enough of the information about the
    // package to be able to reason about the ownership result after
    // the fact.
    //
    // For example, if the ownership check fails for a particular
    // regional edition of the game, we would quite like to be able to
    // see what Steam actually reported for that package without asking
    // the user to reproduce the problem with a special build of Xi.
    //
    log.info ("steam license", {
      package:   l.package,
      flags:     l.flags,
      territory: l.territory,
      country:   l.country,
      apps:      ids (l.apps),
      depots:    ids (l.depots),
    });
  }

  // Now log the ownership as established by steam_ownership itself.
  // Someone looking at the preceding license records may well come to
  // the conclusion that a particular app belongs to the account. It is
  // useful to know whether our implementation came to the same
  // conclusion.
  //
  // We do this for each app associated with the game, including those
  // that are immaterial to the immediate ownership check. This should
  // give us a better idea of what constitutes ownership of the game
  // across the various packages Steam has issued over the years.
  //
  const f: Record<string, boolean> = {};

  for (const a of game_apps)
    f[`app_${String (a)}`] = o.owns_app (a);

  // There is a further question of whether the account is entitled to
  // the depots from which we are going to obtain the game files. It is
  // conceivable that we will establish ownership of the game only to
  // subsequently discover that Steam won't let us download one of
  // these depots.
  //
  // For the time being, restrict this part of the log to the depots
  // pinned by Xi since these are the ones the installation will
  // actually need.
  //
  for (const d of pinned_depot_ids)
    f[`depot_${String (d)}`] = o.owns_depot (d);

  log.info ("steam ownership", f);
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

    // Recall that Steam treats the single player and multiplayer parts of
    // MW2 as separate applications. The multiplayer application makes use
    // of a fair amount of content that Steam distributes as part of the
    // single player application. This will be of some significance to us
    // when we get around to establishing which depots to download.
    //
    // For the purposes of establishing ownership of the game, though,
    // checking for the multiplayer application is sufficient. We should
    // resist the temptation to make this check dependent on the particular
    // arrangement of the depots we happen to be installing.
    //
    // Before making this determination, log what Steam reported about
    // the account's ownership of the game. Of particular interest to us
    // are the cases where a user has bought some edition of MW2 that we
    // haven't had an opportunity to test with Xi.
    //
    log_ownership (deps.log, o.value);

    // Note that at this point we have successfully obtained the ownership
    // information from Steam. We can interpret the absence of the
    // multiplayer application as a negative ownership result and have
    // the machine present it to the user as such.
    //
    // From the point of view of this operation, this is a successful
    // completion. We have established that there is no depot plan to
    // produce for the account and can leave it to the machine to decide
    // how the user proceeds from here.
    //
    if (!o.value.owns_app (multiplayer_app))
    {
      deps.log.info ("depot plan", {value: "not_owned"});
      return {kind: "done", value: {kind: "not_owned"}};
    }

    // We already know which depots (and which versions thereof) we need
    // to put together an installation of MW2 (see depots.ts). What we
    // have yet to establish is whether the account has access to the
    // content distributed in these depots.
    //
    // Recall that some of the content used by multiplayer is distributed
    // by Steam as part of the single player application. Having established
    // ownership of the multiplayer application above, we still need to
    // establish whether the account is entitled to this content.
    //
    // For the purposes of constructing the depot plan, we treat the depots
    // that make up the base game as an indivisible set. If the account
    // happens to be missing one of them, there is little point in producing
    // a plan involving the remaining depots since carrying out such a plan
    // would leave us with an incomplete installation.
    //
    // The DLC depots can be considered individually. An account that has
    // access to none of them can still be used to install the game and we
    // simply add to the plan whichever DLC depots the account is entitled
    // to.
    //
    const d = select_depots (o.value);

    // Note that we may still end up reporting the game as not owned at
    // this point despite having established ownership of the multiplayer
    // application. In this case, the ownership information supplied by
    // Steam didn't allow us to construct a complete depot plan.
    //
    // @@ Perhaps we should eventually distinguish these two cases in the
    //    machine so that we can give the user a more useful explanation
    //    of why we cannot proceed with the installation.
    //
    const f: log_fields = d === null
      ? {value: "not_owned"}
      : {value: "owned", depots: d.depots.map ((x) => x.depot).join (",")};

    deps.log.info ("depot plan", f);

    return d === null
      ? {kind: "done", value: {kind: "not_owned"}}
      : {kind: "done", value: {kind: "owned", ...d}};
  };
}
