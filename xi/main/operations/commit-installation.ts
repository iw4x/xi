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

// Commit the installation that the user has authorized. Up until this
// point the Steam session lives in memory and we can still abandon the
// installation without having committed anything that we would have to
// recover on the next run.
//
// The complication here is that the record of the installation and the
// credentials necessary to carry it out are kept in separate stores.
// We arrange for the credentials to be saved first and treat the commit
// of the record as the point from which we have an installation to
// resume.
//
export interface commit_installation_deps
{
  readonly steam:       steam;
  readonly credentials: credential_store;
  readonly store:       store;
}

export interface commit_installation_input
{
  // The record as prepared by the machine. By the time we get here the
  // machine has settled on what is to be installed and where, so there
  // should be nothing left for us to fill in.
  //
  readonly record: record;

  // The session with which the user authorized this installation. We
  // expect it to remain signed in for the duration of this operation.
  //
  readonly session: session_id;
}

// Note that we don't make this operation cancellable. Once we start
// saving the installation we want to find out whether we have managed
// to commit it. In particular, cancelling between the two writes would
// leave us with some of the installation's persistent state written
// out and would serve little purpose since we are already prepared to
// deal with a failure at that point.
//
export function
make_commit_installation (
  deps: commit_installation_deps
): operation<commit_installation_input, null, never, failure>
{
  return async (x) =>
  {
    // Get the credentials as they are known to the Steam adapter at
    // this point. Note that some time may have passed since the user
    // signed in and what we want to save is the token the adapter
    // currently has for this session.
    //
    // The machine need only keep track of the session. In particular,
    // there is no reason for it to have a copy of the token just so
    // that it can hand it back to us here.
    //
    const c = deps.steam.current (x.session);

    // If we got as far as committing the installation then the machine
    // must have a signed-in session and must have kept it alive for us.
    // The absence of credentials here would suggest that something
    // went wrong with the way we manage the lifetime of the session.
    // There isn't much the user can do about that.
    //
    if (c === null)
      throw new contract_error (
        `session ${String (x.session)} has no token to save`);

    // Save the credentials under the account to which they belong.
    // This has to succeed before we can commit the record since the
    // presence of the latter on the next run is what tells us that
    // there is an installation which we can resume.
    //
    // Consider what would happen if we committed the record first and
    // the process went away before we got around to saving the token.
    // On the next run we would have a perfectly valid installation
    // record for which we may have no means of signing back into
    // Steam.
    //
    const t = await deps.credentials.save (c.account, c.token);

    // Bail out if we couldn't save the credentials. The record hasn't
    // been committed yet so there is nothing further for us to do.
    // If the user retries the operation we will get the credentials
    // from the session again and have another go at saving them.
    //
    if (t.kind === "failed")
      return {kind: "failed", failure: classify_error (t.error)};

    // At this point the credentials have been saved and we can commit
    // the record.
    //
    // Note that if we fail here (or the process goes away before we
    // get to the commit), we may end up with credentials saved for an
    // installation that was never committed. This is fine as far as
    // resuming the installation is concerned since it is the record
    // that we look for on startup.
    //
    // There is little point in trying to undo the saving of the
    // credentials on failure. For one, we may have replaced a token
    // that we already had for this account. And if we retry the
    // operation we will save the current token again anyway.
    //
    // @@ Perhaps at some point we should arrange to get rid of saved
    //    credentials for accounts for which we no longer have any
    //    use. That probably belongs somewhere in the management of
    //    saved credentials though.
    //
    const r = await deps.store.commit (x.record);

    // Once the store reports that the record has been committed we
    // can tell the machine that the installation has been committed.
    // There should be nothing left for this operation to persist.
    //
    // Note that this says nothing about whether Steam will accept
    // the saved token by the time we need it again. That is something
    // we will have to deal with when restoring the session.
    //
    return r.kind === "done"
      ? {kind: "done", value: null}
      : {kind: "failed", failure: classify_error (r.error)};
  };
}
