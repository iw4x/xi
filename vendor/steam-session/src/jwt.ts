import {
  steam_error,
} from "./error";

import {
  entry,
  text,
} from "./fields";

import type {
  fields,
} from "./fields";

export function
jwt_claims (token: string): fields
{
  // The tokens we get from Steam contain some information which is
  // useful to us before we actually attempt to use the token. For
  // example, we may be able to determine which account it pertains to
  // without having to establish a Steam session first.
  //
  // JWT represents this information as a JSON object in the second
  // of three dot-separated components (the other two contain the
  // header and signature).
  //
  // We are only interested in examining the contents of the token
  // here. Note that being able to interpret these contents does not
  // establish that the token was actually issued by Steam, that it
  // hasn't expired, or that Steam will accept it for the purpose for
  // which we intend to use it.
  //
  // We leave this determination to Steam when we present the token.
  //
  const p = token.split (".");

  if (p.length !== 3 || p[1] === undefined)
    throw new steam_error ("malformed token");

  try
  {
    // The claims are represented using base64url-encoded UTF-8 JSON.
    // Once we have decoded this part of the token, we can treat it in
    // much the same way as the other pieces of structured information
    // we obtain from Steam.
    //
    // Note that successfully parsing some JSON doesn't necessarily
    // mean we have decoded a collection of claims. We still expect
    // to find an object whose individual fields we can examine.
    //
    const s          = Buffer.from (p[1], "base64url").toString ("utf8");
    const v: unknown = JSON.parse (s);
    return entry (v);
  }
  catch (e)
  {
    // There are a few things that could have gone wrong in the process
    // of interpreting the claims. For the purposes of the caller,
    // they all amount to us having been given a token whose contents
    // we couldn't make sense of.
    //
    // Preserve exceptions from our own field handling code since they
    // may provide some more useful indication of what we found wrong
    // with the representation.
    //
    if (e instanceof steam_error)
      throw e;

    throw new steam_error ("malformed token");
  }
}

export function
jwt_subject (token: string): string
{
  // Steam uses the subject claim to identify the account to which the
  // token pertains.
  //
  // We are likely to end up using this value as the SteamID, which
  // is something we want to retain in its entirety without going
  // through a JavaScript number.
  //
  // Note that at this point we have only obtained the account identity
  // claimed by the token. Steam still has to establish that the token
  // actually belongs to that account.
  //
  return text (jwt_claims (token), "sub");
}

export function
jwt_audiences (token: string): readonly string[]
{
  // Steam issues tokens for different purposes and we may have obtained
  // a token that is perfectly usable for one of its services without
  // being suitable for establishing a Steam client session.
  //
  // The audience claim gives us an opportunity to recognize such a case
  // before going through the trouble of attempting to log on.
  //
  // If there is nothing resembling an audience list in the token, then
  // we simply have no audience information to make this determination
  // with.
  //
  const a = jwt_claims (token)["aud"];

  // The tokens we currently deal with describe their audiences as an
  // array of strings.
  //
  // @@ JWT permits a single audience to be represented as a string.
  //    We haven't had to account for this representation in the
  //    tokens we get from Steam so far.
  //
  return Array.isArray (a)
    ? a.filter ((x): x is string => typeof x === "string")
    : [];
}
