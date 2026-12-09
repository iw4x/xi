import {
  classify_error,
  classify_tree,
} from "./classify";

import type {
  failure,
} from "../../shared/view";

import type {
  credential_store,
  load_status,
  load_value,
  operation,
  store,
  tree,
} from "../core/contract";

// Load what the machine starts from: the record, the saved token's account
// (the token itself stays in the credential store, and the sign-in with
// it loads it again), and whether the installation has a commit to finish.
//
// The signal is ignored: this is short, and only abandoned by a close,
// which drops the outcome anyway.
//

export interface load_deps
{
  readonly store:       store;
  readonly credentials: credential_store;
  readonly make_tree:   (root: string) => tree;
}

export function
make_load (deps: load_deps): operation<null, load_value, never, failure>
{
  return async () =>
  {
    // Load the record. Without it there is nothing to start from.
    //
    const l = await deps.store.load ();

    if (l.kind === "failed")
      return {kind: "failed", failure: classify_error (l.error)};

    const record: load_status = l;

    // A token that we can't read costs a sign-in and nothing else, and the
    // credential store has logged why.
    //
    const c     = await deps.credentials.load ();
    const token = c.kind === "saved" ? {account: c.account} : null;

    // See if the installation has a commit to finish.
    //
    const i = record.kind === "loaded" ? record.record.installation : null;
    let journal = false;

    if (i !== null)
    {
      const r = await deps.make_tree (i.root).read_state ("commit.json");

      if (r.kind === "failed")
        return {kind: "failed", failure: classify_tree (r.error)};

      journal = r.value !== null;
    }

    return {kind: "done", value: {record, token, journal}};
  };
}
