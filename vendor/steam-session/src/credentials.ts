import {
  constants,
  createPublicKey,
  publicEncrypt,
} from "node:crypto";

import {
  steam_error,
} from "./error";

import {
  long,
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

export interface credentials
{
  readonly account:    string;
  readonly password:   string;
  readonly name:       string;
  readonly machine:    Uint8Array;
  readonly guard_data: string | null;
}

export type code_kind = "email" | "device";

export type code_status = "accepted" | "wrong";

const eresult_invalid_login_auth_code   = 65;
const eresult_two_factor_code_mismatch = 88;

export function
encrypt_password (password: string,
                  modulus_hex: string,
                  exponent_hex: string): string
{
  // Steam gives us the two public components of an RSA key (the modulus
  // and the public exponent) as hexadecimal strings. We have to turn
  // these into a public key in one of the representations understood
  // by the crypto implementation before we can encrypt anything with
  // them.
  //
  // The JSON Web Key representation is quite convenient for this since
  // it lets us specify the individual RSA components directly. All we
  // have to do is convert them from the hexadecimal representation used
  // by Steam to the base64url representation expected by JWK.
  //
  // Note that we are converting the bytes making up each integer here.
  // There is no need to interpret either of these as a numerical value
  // on our side.
  //
  const key = createPublicKey ({
    key:    {
      kty: "RSA",
      n:   Buffer.from (modulus_hex, "hex").toString ("base64url"),
      e:   Buffer.from (exponent_hex, "hex").toString ("base64url"),
    },
    format: "jwk",
  });

  // The password encryption scheme used by this part of the Steam
  // authentication protocol is RSA with PKCS#1 v1.5 padding. We have to
  // specify this explicitly since the crypto implementation would
  // otherwise use OAEP padding by default.
  //
  // Steam expects the resulting ciphertext as a base64-encoded string.
  // Note that this is ordinary base64 and has nothing to do with the
  // base64url representation we used above when constructing the key.
  //
  return publicEncrypt ({key, padding: constants.RSA_PKCS1_PADDING},
                        Buffer.from (password, "utf8")).toString ("base64");
}

export async function
begin_credentials (t: transport,
                   c: credentials,
                   sig: AbortSignal): Promise<auth_session>
{
  // There is some preparatory work we have to do before we can submit
  // the credentials to Steam. In particular, what Steam expects from
  // us in the authentication request is a password encrypted using
  // an RSA key it has supplied for this purpose.
  //
  // Ask for the key corresponding to the account we intend to
  // authenticate as.
  //
  const k = await call (t,
                        "GetPasswordRSAPublicKey",
                        {account_name: c.account},
                        sig);

  // Along with the public key Steam gives us a timestamp which we
  // have to reproduce in the request containing the encrypted
  // password. Presumably, Steam uses this to determine which key it
  // should use to decrypt the credentials we are submitting.
  //
  // Note that this is the timestamp supplied by Steam as part of the
  // key response. It has nothing to do with our notion of the current
  // time.
  //
  // Since we would like to be able to establish another client session
  // at some later point without having to ask the user for their
  // password again, request a persistent authentication.
  //
  // We may already have some machine authentication data from a
  // previous sign-in involving this account. If so, include it in
  // the request so Steam has some information with which to establish
  // whether it recognizes this machine.
  //
  // In the absence of such data, leave the corresponding field out of
  // the request altogether.
  //
  const r = await call (t, "BeginAuthSessionViaCredentials", {
    account_name:         c.account,
    encrypted_password:   encrypt_password (c.password,
                                            text (k, "publickey_mod"),
                                            text (k, "publickey_exp")),
    encryption_timestamp: long (k, "timestamp"),
    remember_login:       true,
    persistence:          1,
    website_id:           "Unknown",
    device_details:       device_details (c.name, c.machine),
    ...(c.guard_data === null ? {} : {guard_data: c.guard_data}),
  }, sig);

  // A successful response here means that Steam has established an
  // authentication session for us. There may still be something
  // required of the user before Steam can complete the authentication.
  //
  // Note that by this point Steam has identified the account to which
  // the credentials belong and has supplied us with its SteamID. We
  // will need this information, along with the identity of the
  // authentication session itself, when submitting a guard code.
  //
  // Convert the response into the common authentication session
  // representation so the code dealing with its subsequent progress
  // doesn't have to know how the session was established.
  //
  return to_session (r, long (r, "steamid"));
}

export async function
submit_code (t: transport,
             s: auth_session,
             kind: code_kind,
             code: string,
             sig: AbortSignal): Promise<code_status>
{
  try
  {
    // In the response to beginning an authentication session, Steam
    // may have indicated that it needs the user to supply a code
    // obtained by some other means before it can proceed.
    //
    // By the time we get here, our caller has obtained such a code
    // and determined which of the available confirmation methods it
    // pertains to.
    //
    // Steam distinguishes codes obtained by email from those generated
    // by the mobile authenticator. We have to indicate which sort of
    // code we are submitting since the code itself is insufficient
    // for Steam to make this distinction.
    //
    // Submit it against the existing authentication session. There
    // is no reason to go through the original credential exchange
    // again on account of having a code to supply.
    //
    await call (t, "UpdateAuthSessionWithSteamGuardCode", {
      client_id: s.client_id,
      steamid:   s.steam_id,
      code,
      code_type: kind === "email" ? 2 : 3,
    }, sig);

    // Note that this only tells us that Steam has accepted the guard
    // code. We still have to wait for the authentication session to
    // produce its result before we have anything with which to log on.
    //
    return "accepted";
  }
  catch (e)
  {
    // An incorrect guard code is a fairly ordinary occurrence during
    // authentication (the user may simply have mistyped it). There is
    // little sense in abandoning an otherwise usable authentication
    // session in this case.
    //
    // Steam has separate result codes for the rejection of the two
    // kinds of codes we submit here. Translate both into an indication
    // that our caller should give the user another opportunity to
    // supply a code.
    //
    if (e instanceof steam_error &&
        (e.eresult === eresult_invalid_login_auth_code ||
         e.eresult === eresult_two_factor_code_mismatch))
      return "wrong";

    // Anything else may indicate that there is something wrong with
    // the authentication session itself or with our ability to
    // communicate with Steam.
    //
    // In particular, we don't want a failure caused by the user
    // cancelling the authentication to be interpreted as a reason to
    // ask them for another guard code.
    //
    throw e;
  }
}
