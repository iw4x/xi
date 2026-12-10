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

// End a Steam session. There are two slightly different ways in which
// we can be done with a session, depending on whether we expect to sign
// in to the same account again.
//
// For example, when closing Xi, we are done with the session for the
// time being and would like to be able to establish another one the
// next time Xi starts without bothering the user with signing in again.
// In this case we disconnect and leave the saved token alone.
//
// When abandoning a session, we also forget the authorization that
// allowed us to establish it. The next sign-in will then have to obtain
// a new authorization from Steam.
//
export interface session_deps
{
  readonly steam:       steam;
  readonly credentials: credential_store;
}

// Note that the operation takes the identity of the session that we
// want to end. In particular, the session to disconnect is determined
// by the caller and need not be the session that happens to be current
// by the time we get here.
//
// There is nothing of interest to return to the caller upon completion
// and there is no intermediate progress to report. The failure type is
// here to account for the possibility of being unable to remove the
// saved authorization when abandoning the session.
//
type end_session = operation<session_id, null, never, failure>;

export function
make_disconnect (deps: session_deps): end_session
{
  return (ss) =>
  {
    // As far as the operation is concerned, we are done with the
    // session once we have told the Steam service to disconnect it.
    // There is no acknowledgement from Steam that we need to wait for
    // before allowing the caller to proceed.
    //
    // Note also that we ignore the cancellation signal. The caller
    // expects the session to have ended when the operation completes
    // and there is little sense in making this conditional on whether
    // the caller is still interested in its completion.
    //
    deps.steam.disconnect (ss);

    // The disconnect itself is synchronous and, per the contract of
    // the Steam service, cannot fail. So all that remains here is to
    // return the already completed operation in the usual form.
    //
    // In particular, we leave the credential store alone. The token
    // that we may have saved for this account remains available for
    // establishing another session later.
    //
    return Promise.resolve ({kind: "done", value: null});
  };
}

export function
make_abandon_session (deps: session_deps): end_session
{
  return async (ss) =>
  {
    // Start by disconnecting the session. At this point we know that
    // we no longer need it and can dispose of it regardless of whether
    // we will subsequently be able to remove the saved token.
    //
    // One implication of doing things in this order is that by the
    // time we report a credential store failure, the session has
    // already ended. The caller should keep this in mind when deciding
    // what state to go back to in case of such a failure.
    //
    deps.steam.disconnect (ss);

    // Now forget the authorization that we have persisted locally.
    // We have to wait for this part since otherwise we could report
    // that the session has been abandoned with the token still in the
    // credential store (and potentially use it to sign in again the
    // next time Xi starts).
    //
    // Here too we ignore the cancellation signal. Having disconnected
    // the session, we should see the removal of its saved authorization
    // through to completion, or at least establish why we couldn't do
    // so.
    //
    // Note that remove() is not qualified with the session identity.
    // We rely on the caller to arrange things such that another
    // authorization cannot be committed to the credential store in
    // the meantime.
    //
    // @@ Should we eventually qualify the removal with the identity
    //    of the account whose authorization we expect to find there?
    //
    const r = await deps.credentials.remove ();

    // We can only report successful abandonment once the credential
    // store confirms the removal. If this fails, then the session is
    // gone as far as the Steam service is concerned, but we cannot
    // make the same assertion about the saved authorization.
    //
    // Leave it to the caller to decide what to do about this partially
    // completed operation. At this level there is nothing we can do
    // to restore the session, nor would that necessarily be desirable.
    //
    return r.kind === "done"
      ? {kind: "done", value: null}
      : {kind: "failed", failure: classify_error (r.error)};
  };
}
