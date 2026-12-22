import {
  number,
  text,
} from "./fields";

import {
  call,
} from "./service";

import {
  device_details,
  to_session,
} from "./session";

import type {
  auth_session,
} from "./session";

import type {
  transport,
} from "./transport";

export interface qr_session extends auth_session
{
  readonly challenge_url: string;
  readonly version:       number;
}

export async function
begin_qr (t: transport,
          name: string,
          sig: AbortSignal): Promise<qr_session>
{
  // The interesting difference between beginning a QR authentication
  // session and one based on credentials is that we don't know anything
  // about the account at this point.
  //
  // In particular, it is the user who will eventually associate an
  // account with the authentication session by interacting with the
  // challenge from an already authenticated Steam device.
  //
  // All we can reasonably tell Steam about ourselves when establishing
  // the session is what sort of client we are and the name by which
  // the user should recognize us. We don't have the account-specific
  // input with which we would normally construct the machine identity,
  // hence null.
  //
  const r = await call (t,
                        "BeginAuthSessionViaQR",
                        {device_details: device_details (name, null)},
                        sig);

  // Most of the information Steam gives us for this kind of
  // authentication session is the same as what we get when submitting
  // credentials. In particular, we can use the same polling mechanism
  // to find out when the authentication has completed.
  //
  // Since there is no account associated with the session as far as
  // we know, use zero as the SteamID for now. We will find out which
  // account was used once Steam produces the result of authentication.
  //
  // The bit specific to QR authentication is the challenge URL that
  // the caller will have to present to the user in the form of a QR
  // code. There is no reason for the authentication code itself to
  // know how the caller goes about presenting it.
  //
  // @@ We retain the challenge version supplied by Steam, though at
  //    present we don't make any use of it ourselves. Check if there
  //    is anything we should be doing differently for various versions
  //    of the challenge.
  //
  return {
    ...to_session (r, "0"),
    challenge_url: text (r, "challenge_url"),
    version:       number (r, "version"),
  };
}
