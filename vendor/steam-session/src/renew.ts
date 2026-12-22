import {
  text,
} from "./fields";

import {
  jwt_subject,
} from "./jwt";

import {
  call,
} from "./service";

import type {
  transport,
} from "./transport";

export async function
renew (t: transport,
       token: string,
       sig: AbortSignal): Promise<string | null>
{
  // Since we already have a refresh token with which we can establish
  // a Steam session, we may be able to obtain a replacement for it
  // before it expires. This could save the user from having to go
  // through authentication again on some subsequent invocation of
  // the client.
  //
  // Somewhat curiously, we do this by asking Steam to generate an
  // access token. By specifying the renewal type we can ask it to
  // consider renewing the refresh token in the process.
  //
  // Note that Steam expects us to identify the account in this
  // request, even though the refresh token already contains this
  // information. Use the SteamID from the subject of the token so
  // that we don't have to obtain it separately from the caller.
  //
  const r = await call (t, "AccessToken_GenerateForApp", {
    refresh_token: token,
    steamid:       jwt_subject (token),
    renewal_type:  1,
  }, sig);

  // Steam may have successfully generated the access token without
  // deciding that the refresh token needed renewal.
  //
  // We have no particular use for the access token here. What the
  // caller is interested in is whether there is a replacement for
  // the refresh token it has been keeping around.
  //
  // Return null if Steam hasn't supplied one, in which case the caller
  // should retain its existing token.
  //
  const n = text (r, "refresh_token");

  return n === "" ? null : n;
}
