import {
  bytes,
  entry,
  list,
  long,
  number,
  text,
} from "./fields";

import type {
  fields,
} from "./fields";

export type guard =
  | {readonly kind: "none"}
  | {readonly kind: "email_code"; readonly domain: string}
  | {readonly kind: "device_code"}
  | {readonly kind: "device_confirmation"}
  | {readonly kind: "email_confirmation"}
  | {readonly kind: "machine_token"}
  | {readonly kind: "other"; readonly type: number};

export interface auth_session
{
  readonly client_id:   string;
  readonly request_id:  Uint8Array;
  readonly interval_ms: number;
  readonly steam_id:    string;
  readonly guards:      readonly guard[];
}

export const platform_steam_client = 1;

export function
device_details (name: string, machine: Uint8Array | null): fields
{
  // When beginning an authentication session, Steam expects some
  // information describing the device for which we are attempting to
  // authenticate.
  //
  // Of particular interest here is the platform type. We intend to
  // obtain a token suitable for establishing a Steam client session,
  // so indicate that we are authenticating as a Steam client.
  //
  // The friendly name is something the user may have occasion to see
  // when approving the authentication. We leave the choice of this
  // name to the caller.
  //
  // Note that in the case of QR authentication we don't necessarily
  // have a machine ID to supply. In particular, if the machine identity
  // is derived from the account name, there is little we can do about
  // constructing it before we know which account the user intends to
  // authenticate as.
  //
  // @@ The OS and gaming device types are currently fixed. Perhaps we
  //    should make these properties of the client performing the
  //    authentication, much like the friendly name.
  //
  return {
    device_friendly_name: name,
    platform_type:        platform_steam_client,
    os_type:              20,
    gaming_device_type:   1,
    ...(machine === null ? {} : {machine_id: machine}),
  };
}

function
to_guard (v: unknown): guard
{
  const o = entry (v);
  const t = number (o, "confirmation_type");

  // When we begin the authentication session, Steam gives us some
  // indication of what has to happen before it is prepared to complete
  // the authentication.
  //
  // There may be several ways in which the user can confirm the same
  // authentication attempt. Some of these require us to obtain a code
  // from the user which we will subsequently submit to Steam. Others
  // involve some interaction that takes place entirely outside of the
  // client (approving the sign-in from the mobile application, for
  // example).
  //
  // Make this distinction available to the caller in a form that doesn't
  // require it to know the numeric values used by the Steam protocol.
  //
  // Note that for email codes Steam may supply some additional text
  // alongside the confirmation type. Pass it on so the caller has
  // something with which to indicate to the user where they should
  // expect to receive the code.
  //
  // We may eventually encounter a confirmation type which has been
  // introduced since we obtained our copy of the protocol definitions.
  // There may still be other confirmation methods available for the
  // same session that we know how to deal with, so there is little
  // reason to fail the entire conversion on account of this one.
  //
  // Retain its original numeric value so we can at least give some
  // indication of what Steam was asking for if we end up having to
  // diagnose such a case.
  //
  switch (t)
  {
    case 1: return {kind: "none"};
    case 2: return {kind: "email_code", domain: text (o, "associated_message")};
    case 3: return {kind: "device_code"};
    case 4: return {kind: "device_confirmation"};
    case 5: return {kind: "email_confirmation"};
    case 6: return {kind: "machine_token"};
    default: return {kind: "other", type: t};
  }
}

export function
to_session (r: fields, steam_id: string): auth_session
{
  // There is quite a bit in common between the response to beginning
  // an authentication session using credentials and the corresponding
  // response for QR authentication.
  //
  // In particular, once the session has been established, the code
  // responsible for polling its status will need the same information
  // irrespective of how we arrived at the session.
  //
  // Convert this common portion of the response here so that the
  // individual authentication methods only have to deal with the parts
  // of their responses that are particular to them.
  //
  // Steam tells us at what interval it would like us to poll the session
  // status. This interval is expressed in seconds and may contain a
  // fractional part. Since our notion of a polling interval is expressed
  // in milliseconds, do the conversion once at this point.
  //
  const interval_s = number (r, "interval");

  // Note that we don't necessarily know the SteamID of the account
  // being authenticated at this point. In the QR case, for example,
  // we will only find out who is authenticating once the session has
  // progressed sufficiently.
  //
  // Leave it to the caller to supply what it currently knows about
  // the account identity.
  //
  // The request ID is another piece of information identifying the
  // authentication session. We have no particular use for its contents
  // other than giving them back to Steam when polling the session, so
  // retain the original byte sequence.
  //
  // Put a lower bound on the polling interval since we wouldn't want
  // an omitted or zero interval in the response to result in us issuing
  // requests continuously.
  //
  // @@ We currently assume the interval supplied by Steam is finite.
  //    A check for this might be in order since a non-finite value
  //    would make it through our numeric field handling code.
  //
  return {
    client_id:   long (r, "client_id"),
    request_id:  bytes (r, "request_id"),
    interval_ms: Math.max (Math.round (interval_s * 1000), 100),
    steam_id,
    guards:      list (r, "allowed_confirmations", to_guard),
  };
}
