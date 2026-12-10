import {
  classify_cdn,
} from "./classify";

import {
  client,
} from "./resolve";

import type {
  history,
} from "../../shared/content";

import type {
  channel,
} from "../../shared/intent";

import type {
  failure,
} from "../../shared/view";

import type {
  cdn,
  operation,
} from "../core/contract";

// Fetch the history of the specified channel for the client component.
// This is what the ready view uses to offer the user a choice of releases
// to install (including an earlier release of the current channel).
//
export interface fetch_history_deps
{
  readonly cdn: cdn;
}

export function
make_fetch_history (
  deps: fetch_history_deps
): operation<channel, history, never, failure>
{
  return async (ch, sig) =>
  {
    // Note that we only need the history of the client component here.
    // The choice the user makes is that of a client release and what
    // constitutes an installation of that release is dealt with when
    // resolving it (see resolve).
    //
    // We fetch the history for the channel we were asked about, which
    // need not be the channel of the currently installed release.
    //
    const r = await deps.cdn.history (client, ch, sig);

    // There is nothing further to do with the history at this level.
    // In particular, which of its entries to offer to the user is up
    // to the machine, which knows what is currently installed.
    //
    if (r.kind === "done")
      return r;

    // The user may have changed their mind about what they want to see
    // by the time we get here. Since fetching the history doesn't
    // change anything in the installation, we can treat an aborted
    // request as a cancellation of the operation. There is no work
    // that needs to be undone or carried over to the next invocation.
    //
    // For any other error we want the machine to know why we couldn't
    // obtain the history. Note that returning an empty history in this
    // case would effectively tell the machine that the channel has no
    // releases in its history, something we haven't established.
    //
    return r.error.kind === "aborted"
      ? {kind: "cancelled"}
      : {kind: "failed", failure: classify_cdn (r.error)};
  };
}
