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

// Fetch client's history of the channel, which the ready view offers the
// releases from. This changes nothing, so an abort is a cancellation.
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
    const r = await deps.cdn.history (client, ch, sig);

    if (r.kind === "done")
      return r;

    return r.error.kind === "aborted"
      ? {kind: "cancelled"}
      : {kind: "failed", failure: classify_cdn (r.error)};
  };
}
