import {
  classify_error,
} from "./classify";

import {
  contract_error,
} from "../../shared/contract-error";

import type {
  failure,
} from "../../shared/view";

import type {
  credential_store,
  operation,
  record,
  session_id,
  steam,
  store,
} from "../core/contract";

// The authorization commit: save the session's current token with its
// account, then commit the record. The record is the commit point, so once
// it is committed the token was saved, and a resumed installation can sign
// in with it. A retry does both again. It isn't cancellable, and ignores
// its signal.
//

export interface commit_installation_deps
{
  readonly steam:       steam;
  readonly credentials: credential_store;
  readonly store:       store;
}

export interface commit_installation_input
{
  readonly record:  record;
  readonly session: session_id;
}

export function
make_commit_installation (
  deps: commit_installation_deps
): operation<commit_installation_input, null, never, failure>
{
  return async (x) =>
  {
    // Save the token. The machine owns the session it commits, so the
    // adapter has it, signed in.
    //
    const c = deps.steam.current (x.session);

    if (c === null)
      throw new contract_error (
        `session ${String (x.session)} has no token to save`);

    const t = await deps.credentials.save (c.account, c.token);

    if (t.kind === "failed")
      return {kind: "failed", failure: classify_error (t.error)};

    // Commit the record.
    //
    const r = await deps.store.commit (x.record);

    return r.kind === "done"
      ? {kind: "done", value: null}
      : {kind: "failed", failure: classify_error (r.error)};
  };
}
