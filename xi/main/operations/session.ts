import {
  classify_error,
} from "./classify";

import type {
  failure,
} from "../../shared/view";

import type {
  credential_store,
  operation,
  session_id,
  steam,
} from "../core/contract";

// End a Steam session, keeping the saved token (disconnect) and removing
// it (abandon_session). Ending the session can't fail and doesn't wait for
// Steam, so neither is cancellable, and both ignore their signal.
//

export interface session_deps
{
  readonly steam:       steam;
  readonly credentials: credential_store;
}

type end_session = operation<session_id, null, never, failure>;

export function
make_disconnect (deps: session_deps): end_session
{
  return (ss) =>
  {
    deps.steam.disconnect (ss);
    return Promise.resolve ({kind: "done", value: null});
  };
}

export function
make_abandon_session (deps: session_deps): end_session
{
  return async (ss) =>
  {
    deps.steam.disconnect (ss);

    const r = await deps.credentials.remove ();

    return r.kind === "done"
      ? {kind: "done", value: null}
      : {kind: "failed", failure: classify_error (r.error)};
  };
}
