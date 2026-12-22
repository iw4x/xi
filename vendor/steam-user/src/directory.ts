import {
  entry,
  number,
  plain,
  steam_error,
  text,
} from "steam-session";

import type {
  fields,
} from "steam-session";

export type fetcher = (url: string, sig: AbortSignal) => Promise<Response>;

export interface cm
{
  readonly endpoint: string;
  readonly load:     number;
}

export interface content_server
{
  readonly host:  string;
  readonly https: boolean;
  readonly load:  number;
  readonly apps:  readonly number[] | null;
}

const api = "https://api.steampowered.com";

async function
get_json (f: fetcher, url: string, sig: AbortSignal): Promise<fields>
{
  const r = await f (url, sig);

  // Note that a successful fetch doesn't necessarily imply that the
  // request was successful as far as Steam is concerned. We may, for
  // example, have received a perfectly usable HTTP response containing
  // an indication that the request was refused.
  //
  // There is little point in trying to make sense of its contents as a
  // directory response in this case.
  //
  if (!r.ok)
    throw new steam_error (`HTTP status ${String (r.status)}`);

  const v: unknown = await r.json ();

  // The directory APIs we use below return the information we are
  // interested in wrapped in an object under the "response" member.
  //
  // Since we have to go through this bit of the response in much the
  // same way for both directories, we may as well do it here and let
  // the callers concern themselves with the contents of the response
  // proper.
  //
  if (!plain (v))
    throw new steam_error ("malformed response");

  const p = v["response"];

  if (!plain (p))
    throw new steam_error ("malformed response");

  return p;
}

function
array (o: fields, k: string): readonly unknown[]
{
  const v = o[k];

  // There is a meaningful distinction in our case between Steam giving
  // us an empty list of servers and us being unable to find the list
  // in the response at all.
  //
  // The former could presumably happen under circumstances in which
  // Steam has no suitable servers to offer us. In the latter case it
  // looks like we are dealing with a response that we don't know how
  // to interpret.
  //
  if (!Array.isArray (v))
    throw new steam_error (`malformed field '${k}'`);

  return v;
}

export async function
find_cms (f: fetcher, sig: AbortSignal): Promise<cm[]>
{
  // We need to find a CM before we can do much of anything with Steam
  // (including authenticating the user).
  //
  // At this point we don't know anything about the Steam cell to which
  // the client would normally belong. So ask the directory service for
  // a list using cell zero and let Steam decide which servers it would
  // like to direct us to.
  //
  // Since our CM transport is implemented in terms of WebSockets, ask
  // for the corresponding endpoints specifically.
  //
  const p = await get_json (
    f,
    `${api}/ISteamDirectory/GetCMListForConnect/v1/` +
    "?format=json&cellid=0&cmtype=websockets",
    sig);

  const r: cm[] = [];

  for (const v of array (p, "serverlist"))
  {
    const s = entry (v);

    // We only have the means of connecting to a CM exposing a WebSocket
    // endpoint. In particular, we wouldn't know what to do with a TCP
    // endpoint if one made its way into this response.
    //
    // Note that Steam tells us which service realm the CM belongs to.
    // We intend to establish a session with the global Steam service,
    // so leave out servers belonging to other realms.
    //
    // We retain the weighted load since we are going to use it to decide
    // which of the remaining CMs we should attempt to connect to first.
    //
    if (text (s, "type") === "websockets" &&
        text (s, "realm") === "steamglobal")
      r.push ({endpoint: text (s, "endpoint"), load: number (s, "wtd_load")});
  }

  // It is quite possible that Steam gave us a list of servers without
  // any of them being suitable for the sort of connection we intend to
  // establish.
  //
  // From the caller's point of view there is nothing it can do with
  // such a list, so deal with this case here.
  //
  if (r.length === 0)
    throw new steam_error ("no Steam servers available");

  // Put the less heavily loaded servers at the beginning of the list.
  //
  // Note that we leave the actual choice of a CM to the caller since
  // it may have to make this choice several times in the process of
  // establishing a session.
  //
  // @@ We don't currently take the latency to a particular CM into
  //    account. Perhaps we should eventually measure it for some of
  //    the more suitable entries in the directory response.
  //
  return r.toSorted ((x, y) => x.load - y.load);
}

export async function
find_content_servers (f: fetcher,
                      sig: AbortSignal): Promise<content_server[]>
{
  // The servers from which we obtain the actual depot contents are
  // independent of the CMs we use for the Steam client session.
  //
  // In particular, there is no need to have established a session with
  // a CM before we can find out which content servers are available.
  // We will, of course, need the session to obtain some of the information
  // necessary to make use of the content subsequently downloaded from
  // these servers.
  //
  const p = await get_json (
    f,
    `${api}/IContentServerDirectoryService/GetServersForSteamPipe/v1/` +
    "?format=json&cell_id=0",
    sig);

  const r: content_server[] = [];

  for (const v of array (p, "servers"))
  {
    const s = entry (v);
    const t = text (s, "type");

    // Steam may give us several kinds of content servers in the same
    // directory response. We currently deal with the ones identified
    // as CDN or SteamCache since these are the ones we expect to serve
    // the SteamPipe resources we are interested in.
    //
    if (t !== "CDN" && t !== "SteamCache")
      continue;

    // Some content servers may only have content available for a
    // particular set of apps. We have no way of accounting for this
    // here since the directory response may be reused for downloads
    // pertaining to several apps.
    //
    // Keep the restriction with the server so that whoever is about to
    // download a particular resource can decide if the server is of any
    // use to them.
    //
    const a = s["allowed_app_ids"];

    // Use HTTPS if the server hasn't indicated that it is unavailable.
    // The distinction we need to retain for our purposes is whether we
    // can construct an HTTPS URL for a resource on this server.
    //
    // For the app restriction, use null to indicate the absence of a
    // usable list. Note that this is distinct from an explicitly supplied
    // empty list, which, with our current interpretation, would make the
    // server unsuitable for any app.
    //
    // @@ Does Steam distinguish an absent allowed_app_ids member from
    //    an empty array in this fashion? We should check this before
    //    relying on the distinction.
    //
    // @@ Perhaps we should explicitly account for the known values of
    //    https_support. Currently anything other than "unavailable"
    //    is taken to mean that HTTPS can be used.
    //
    r.push ({
      host:  text (s, "host"),
      https: text (s, "https_support") !== "unavailable",
      load:  number (s, "weighted_load"),
      apps:  Array.isArray (a)
        ? a.filter ((x): x is number => typeof x === "number")
        : null,
    });
  }

  // There should be at least one server that we know how to use. Whether
  // any of these servers can actually serve a particular app is for the
  // caller to establish once it knows what it intends to download.
  //
  if (r.length === 0)
    throw new steam_error ("no content servers available");

  // As with the CM directory, arrange the servers by their weighted
  // load. This leaves the caller free to pick from the first few suitable
  // servers, something we may want to do for each individual download
  // without having to go back to the directory service.
  //
  return r.toSorted ((x, y) => x.load - y.load);
}
