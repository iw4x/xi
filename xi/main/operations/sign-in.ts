import {
  classify_error,
} from "./classify";

import type {
  sign_in_failure,
} from "../../shared/view";

import type {
  credential_store,
  operation,
  session_id,
  sign_in_input,
  sign_in_value,
  steam,
  steam_sign_in,
} from "../core/contract";

// Sign in to Steam using the operation's id as the session's id. A
// successful sign-in leaves the session around for the operations that
// need to talk to Steam subsequently (establishing ownership of the game,
// downloading its depots, etc).
//
// Note that there may be quite a bit going on between starting the
// operation and getting its result. For example, Steam may ask for a
// Steam Guard code, potentially more than once. It may also give us a
// new token for the account. All of this is communicated to the runtime
// by means of the Steam adapter's events. As far as this operation is
// concerned, we are still waiting for the sign-in to complete.
//
export interface sign_in_deps
{
  readonly steam:       steam;
  readonly credentials: credential_store;
}

type sign_in = operation<sign_in_input, sign_in_value, never, sign_in_failure>;

export function
make_sign_in (deps: sign_in_deps): (ss: session_id) => sign_in
{
  // We already know the id of the session by the time we make the
  // operation. In particular, the runtime knows which session the
  // adapter's events belong to before we even start talking to Steam.
  //
  return (ss) => async (x, sig) =>
  {
    // Figure out what we are going to sign in with. In the password case
    // we have everything we need in the operation's input. In the token
    // case all the runtime knows at this point is that there was a saved
    // credential for some account when we loaded the application's state.
    // The token itself is still in the credential store.
    //
    // So we go back to the store for the actual credential here. This way
    // there is no need for the runtime to keep a copy of the token around
    // from the time we load the state until we get around to signing in
    // (which could be quite a bit later).
    //
    let w: steam_sign_in;

    if (x.kind === "password" || x.kind === "qr")
      w = x;
    else
    {
      const c = await deps.credentials.load ();

      // Note that having seen a saved credential when loading the state
      // doesn't necessarily mean we will be able to get at it now. For
      // example, the user could have removed it from the system's
      // credential store in the meantime. And, of course, reading the
      // store itself could fail.
      //
      // In either case there is little point in talking to Steam since
      // we haven't got anything to authenticate with. As far as the
      // sign-in view is concerned, this is a failure to sign in for some
      // reason other than those normally reported by Steam.
      //
      switch (c.kind)
      {
        case "saved":
        {
          // Use the account that came with the token. The credential we
          // just read is the one we will actually be signing in with.
          //
          w = {kind: "token", account: c.account, token: c.token};
          break;
        }
        case "none":
        {
          // There is no underlying error to classify in this case: the
          // store was read successfully and there was nothing in it.
          //
          // @@ Perhaps this case deserves a more specific failure code,
          //    especially if removing credentials outside of Xi turns
          //    out to be something users commonly do.
          //
          return {kind:    "failed",
                  failure: {reason:  "other",
                            failure: {code: "XI-0000", class: "other"}}};
        }
        case "failed":
        {
          // Here we do have an error and may be able to say something
          // more useful about why we couldn't get the saved credential.
          // We still classify it as an "other" sign-in failure since
          // Steam hasn't had a chance to authenticate the account yet.
          //
          return {kind:    "failed",
                  failure: {reason:  "other",
                            failure: classify_error (c.error)}};
        }
      }
    }

    // At this point we have everything the Steam adapter needs to start
    // signing in. From here on the adapter deals with the exchange with
    // Steam, including the possibility of the user cancelling it in the
    // middle of a Steam Guard challenge.
    //
    // Note that the session may already be in use by the time this call
    // returns (for example, for submitting the Steam Guard code). This
    // is why we supplied the session's id when making the operation.
    //
    // The adapter takes care of ending the session if the sign-in doesn't
    // go through. In other words, by the time we get a failed or cancelled
    // result there is no session left here for us to clean up. On success
    // the session stays around under ss for the runtime to use.
    //
    const r = await deps.steam.sign_in (ss, w, sig);

    // There is surprisingly little to return from a successful sign-in.
    // We already know the session's id and any token Steam may have given
    // us has been communicated to the runtime separately. What we need
    // here is the account we actually ended up signing in as.
    //
    // Note that we don't save the token here. That is taken care of when
    // committing the authorization, at which point we will have established
    // that this is an account we can proceed with.
    //
    // In the failure case the adapter has already figured out what kind
    // of sign-in failure this is, so pass it through as is. Similarly, we
    // leave it to the adapter to tell us whether the sign-in was cancelled
    // (it is in a better position to decide this than we are looking at
    // the state of the signal after the fact).
    //
    switch (r.kind)
    {
      case "done":      return {kind: "done", value: {account: r.account}};
      case "failed":    return {kind: "failed", failure: r.failure};
      case "cancelled": return {kind: "cancelled"};
    }
  };
}
