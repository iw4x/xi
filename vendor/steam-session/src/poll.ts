import {
  flag,
  long,
  text,
} from "./fields";

import {
  call,
} from "./service";

import type {
  auth_session,
} from "./session";

import type {
  transport,
} from "./transport";

export type poll_event =
  | {readonly kind: "scanned"}
  | {readonly kind: "challenge"; readonly url: string};

export interface authenticated
{
  readonly account:       string;
  readonly refresh_token: string;
  readonly guard_data:    string | null;
}

export interface poll_deps
{
  readonly sleep: (ms: number, sig: AbortSignal) => Promise<void>;
}

export async function
poll (t: transport,
      s: auth_session,
      d: poll_deps,
      on: (e: poll_event) => void,
      sig: AbortSignal): Promise<authenticated>
{
  // Once we have established an authentication session with Steam,
  // there is little we can do on our side to advance it any further.
  // Steam may be waiting for the user to approve the authentication
  // on another device, for example, in which case we have no way of
  // knowing when this will happen.
  //
  // What we can do is periodically ask Steam what has become of the
  // session until it has managed to produce a token for us.
  //
  // Note that some of the information pertaining to the authentication
  // session can change in the course of polling it. We keep track of
  // these changes here without modifying the original description of
  // the session supplied by the caller.
  //
  let client_id           = s.client_id;
  let scanned             = false;
  let guard: string | null = null;

  for (;;)
  {
    sig.throwIfAborted ();

    const r = await call (t,
                          "PollAuthSessionStatus",
                          {client_id, request_id: s.request_id},
                          sig);

    // The caller may have decided to abandon the authentication in
    // the meantime. Check for this before doing anything with the
    // response, in particular before giving the caller another
    // indication of progress or returning a newly obtained token.
    //
    sig.throwIfAborted ();

    // Somewhat curiously, Steam may assign us another client ID in
    // the process of polling the authentication session.
    //
    // If this happens, we are expected to use the new ID for our
    // subsequent requests. The request ID we obtained when beginning
    // the authentication session remains the same.
    //
    // A zero here means that Steam hasn't supplied a replacement for
    // the client ID we are currently using.
    //
    const id = long (r, "new_client_id");

    if (id !== "0")
      client_id = id;

    // In the case of QR authentication, Steam may give us a replacement
    // challenge URL before the authentication has completed.
    //
    // There isn't much for us to do with the URL itself. Presumably
    // the caller has presented the original challenge to the user and
    // will want to replace it with this one. Let it know that there is
    // something new for it to present.
    //
    const url = text (r, "new_challenge_url");

    if (url !== "")
      on ({kind: "challenge", url});

    // Steam can give us some indication that there has been interaction
    // with the authentication session on the remote device. In the QR
    // case we use this to tell the caller that the user has presumably
    // scanned the challenge.
    //
    // This is particularly useful since there may be a fair amount of
    // time between scanning the challenge and actually approving the
    // authentication. Without this indication, the caller would have
    // no way of telling the two situations apart.
    //
    // Note that Steam may continue to report this state in subsequent
    // poll responses. We are only interested in reporting the transition
    // to it once during the authentication.
    //
    // In particular, this does not yet tell us that the authentication
    // has been approved.
    //
    if (flag (r, "had_remote_interaction") && !scanned)
    {
      scanned = true;
      on ({kind: "scanned"});
    }

    // Another piece of information Steam may give us as a result of
    // the authentication is the machine authentication data that we
    // can supply when signing in again on the same machine.
    //
    // There is nothing requiring this information to arrive in the
    // very same response as the refresh token. So remember it when
    // we receive it and retain it across subsequent poll responses.
    //
    // In particular, an empty value in a subsequent response doesn't
    // give us a reason to forget something Steam supplied earlier.
    //
    const g = text (r, "new_guard_data");

    if (g !== "")
      guard = g;

    // What we are ultimately waiting for is the refresh token. Up
    // until this point all the information we have obtained from Steam
    // pertains to the progress of the authentication session itself.
    //
    // Once we have the token, we have something with which the caller
    // can go on to establish the actual Steam client session.
    //
    // Note that we take the account name from the response that gives
    // us the token. In the QR case we may not have known which account
    // was being authenticated in the first place.
    //
    const token = text (r, "refresh_token");

    if (token !== "")
    {
      return {
        account:       text (r, "account_name"),
        refresh_token: token,
        guard_data:    guard,
      };
    }

    // There is nothing new we can ask Steam at this point. We have
    // just obtained the current state of the authentication session
    // and have to give it some time to progress before asking again.
    //
    // Steam supplies the interval at which it would like us to poll
    // when we begin the authentication session. Use this interval
    // instead of making up one of our own here.
    //
    // Note that there is no limit imposed by this function on how
    // long the authentication may take. The caller decides how long
    // it is prepared to wait and can abort the operation, including
    // this particular wait, through the supplied signal.
    //
    await d.sleep (s.interval_ms, sig);
  }
}
