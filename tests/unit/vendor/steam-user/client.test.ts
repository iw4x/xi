import {
  generateKeyPairSync,
} from "node:crypto";

import {
  gzipSync,
} from "node:zlib";

import {
  describe,
  expect,
  test,
} from "vitest";

import {
  bytes,
} from "../../../../vendor/steam-session/src/fields";

import {
  machine_id,
} from "../../../../vendor/steam-session/src/machine";

import {
  codec,
  emsg,
} from "../../../../vendor/steam-user/src/message";

import {
  answer_auth,
  decode_auth,
  make_token,
  make_world,
  server_message,
} from "./fake";

import type {
  cm_socket,
  world,
} from "./fake";

import type {
  packet,
} from "../../../../vendor/steam-user/src/message";

const steam_id = "76561197960287930";
const token    = make_token (steam_id);

async function
expect_sent (s: cm_socket, e: number): Promise<packet>
{
  const p = await s.next ();
  expect (p.header.emsg).toBe (e);
  return p;
}

async function
accept_log_on (s: cm_socket, heartbeat_s = 9): Promise<packet>
{
  const p = await expect_sent (s, emsg.log_on);

  s.deliver (server_message ({emsg:       emsg.log_on_response,
                              steam_id,
                              session_id: 1234},
                             "CMsgClientLogonResponse",
                             {eresult:           1,
                              heartbeat_seconds: heartbeat_s}));
  return p;
}

async function
sign_in_with_token (w: world): Promise<cm_socket>
{
  const r = w.client.sign_in ({kind: "token", token},
                              new AbortController ().signal);
  const s = await w.socket ();
  s.open ();
  await accept_log_on (s);
  await r;
  return s;
}

function
send_licenses (s: cm_socket,
               ls: readonly {package: number; flags: number}[]): void
{
  s.deliver (server_message (
    {emsg: emsg.license_list, steam_id, session_id: 1234},
    "CMsgClientLicenseList",
    {eresult:  1,
     licenses: ls.map ((l) => ({package_id:            l.package,
                                flags:                 l.flags,
                                territory_code:        0,
                                purchase_country_code: "US",
                                access_token:          "77"}))}));
}

function
package_kv (id: number,
            apps: readonly number[],
            depots: readonly number[]): Uint8Array
{
  const cstr = (s: string): Buffer =>
    Buffer.concat ([Buffer.from (s), Buffer.of (0)]);

  const int = (k: string, v: number): Buffer =>
  {
    const b = Buffer.alloc (4);
    b.writeInt32LE (v);
    return Buffer.concat ([Buffer.of (2), cstr (k), b]);
  };

  const list = (k: string, vs: readonly number[]): Buffer =>
    Buffer.concat ([Buffer.of (0),
                    cstr (k),
                    ...vs.map ((v, i) => int (String (i), v)),
                    Buffer.of (8)]);

  return Buffer.concat ([Buffer.of (1, 0, 0, 0),
                         Buffer.of (0),
                         cstr (String (id)),
                         int ("packageid", id),
                         list ("appids", apps),
                         list ("depotids", depots),
                         Buffer.of (8),
                         Buffer.of (8)]);
}

describe ("token sign-in", () =>
{
  test ("logs on with the token and its account's machine id", async () =>
  {
    const w = make_world ();
    const r = w.client.sign_in ({kind: "token", token},
                                new AbortController ().signal);

    const s = await w.socket ();
    expect (s.url).toBe ("wss://cm1.example:443/cmsocket/");
    s.open ();

    const p = await accept_log_on (s, 9);
    expect (p.header.steam_id).toBe (steam_id);
    expect (p.header.session_id).toBe (0);

    const b = codec.decode ("CMsgClientLogon", p.body);
    expect (b).toMatchObject ({access_token:             token,
                               protocol_version:         65580,
                               should_remember_password: true,
                               client_os_type:           -203 >>> 0});
    expect (Buffer.from (bytes (b, "machine_id")))
      .toEqual (Buffer.from (machine_id (steam_id)));

    await expect (r).resolves.toEqual ({steam_id, account: null});

    expect (w.timers.map ((t) => t.ms)).toEqual ([9000]);
    w.timers[0]?.f ();
    await expect_sent (s, emsg.heartbeat);
  });

  test ("refuses a token not made for the Steam client", async () =>
  {
    const w = make_world ();
    const r = w.client.sign_in ({kind: "token",
                                 token: make_token (steam_id, ["web"])},
                                new AbortController ().signal);

    (await w.socket ()).open ();

    await expect (r).rejects.toThrow ();
    expect (w.sockets.every ((s) => s.closed)).toBe (true);
  });

  test ("fails with Steam's refusal and leaves nothing running", async () =>
  {
    const w = make_world ();
    const r = w.client.sign_in ({kind: "token", token},
                                new AbortController ().signal);

    const s = await w.socket ();
    s.open ();
    await expect_sent (s, emsg.log_on);
    s.deliver (server_message ({emsg: emsg.log_on_response},
                               "CMsgClientLogonResponse",
                               {eresult: 5}));

    await expect (r).rejects.toMatchObject ({eresult: 5});
    expect (s.closed).toBe (true);
    expect (w.timers).toEqual ([]);
  });

  test ("tries another CM when Steam asks for one", async () =>
  {
    const w = make_world ();
    const r = w.client.sign_in ({kind: "token", token},
                                new AbortController ().signal);

    const s1 = await w.socket ();
    s1.open ();
    await expect_sent (s1, emsg.log_on);
    s1.deliver (server_message ({emsg: emsg.log_on_response},
                                "CMsgClientLogonResponse",
                                {eresult: 48}));

    const s2 = await w.socket ();
    expect (s1.closed).toBe (true);
    s2.open ();
    await accept_log_on (s2);

    await expect (r).resolves.toEqual ({steam_id, account: null});
  });

  test ("tries another CM when one refuses the connection", async () =>
  {
    const w = make_world ();
    const r = w.client.sign_in ({kind: "token", token},
                                new AbortController ().signal);

    (await w.socket ()).drop ();

    const s = await w.socket ();
    s.open ();
    await accept_log_on (s);

    await expect (r).resolves.toEqual ({steam_id, account: null});
  });

  test ("renews the token once signed in", async () =>
  {
    const w = make_world ({renew: true});
    const r = w.client.sign_in ({kind: "token", token},
                                new AbortController ().signal);

    const s = await w.socket ();
    s.open ();
    await accept_log_on (s);

    const p = await expect_sent (s, emsg.service_method_call);
    expect (p.header.job_name)
      .toBe ("Authentication.GenerateAccessTokenForApp#1");
    expect (p.header.steam_id).toBe (steam_id);
    expect (p.header.session_id).toBe (1234);
    answer_auth (s, p, "CAuthentication_AccessToken_GenerateForApp_Response",
                 {refresh_token: "renewed"});

    await r;
    expect (w.tokens).toEqual (["renewed"]);
  });

  test ("closes the connection when cancelled during logon", async () =>
  {
    const w = make_world ();
    const a = new AbortController ();
    const r = w.client.sign_in ({kind: "token", token}, a.signal);

    const s = await w.socket ();
    s.open ();
    await expect_sent (s, emsg.log_on);
    a.abort ();

    await expect (r).rejects.toThrow ();
    expect (s.closed).toBe (true);
  });
});

describe ("password sign-in", () =>
{
  async function
  start_password (w: world,
                  sig = new AbortController ().signal):
  Promise<{s: cm_socket; r: Promise<unknown>; begin: packet}>
  {
    const r = w.client.sign_in ({kind:     "password",
                                 account:  "Soap",
                                 password: "hunter2"},
                                sig);

    const s = await w.socket ();
    s.open ();

    await expect_sent (s, emsg.hello);

    const k = await expect_sent (s, emsg.service_method_call_non_authed);
    expect (k.header.job_name)
      .toBe ("Authentication.GetPasswordRSAPublicKey#1");
    expect (k.header.steam_id).toBe ("0");

    const j = generateKeyPairSync ("rsa", {modulusLength: 1024})
      .publicKey.export ({format: "jwk"});

    answer_auth (s, k, "CAuthentication_GetPasswordRSAPublicKey_Response",
                 {publickey_mod: Buffer.from (j.n ?? "", "base64url")
                   .toString ("hex"),
                  publickey_exp: Buffer.from (j.e ?? "", "base64url")
                    .toString ("hex"),
                  timestamp:     "1"});

    const begin = await expect_sent (s, emsg.service_method_call_non_authed);
    expect (begin.header.job_name)
      .toBe ("Authentication.BeginAuthSessionViaCredentials#1");

    return {s, r, begin};
  }

  test ("asks for an email code again after a wrong one", async () =>
  {
    const w = make_world ();
    const {s, r, begin} = await start_password (w);

    answer_auth (s, begin,
                 "CAuthentication_BeginAuthSessionViaCredentials_Response",
                 {client_id:             "1",
                  request_id:            Buffer.from ("rq"),
                  interval:              0.1,
                  steamid:               steam_id,
                  allowed_confirmations: [{confirmation_type:  2,
                                           associated_message: "x.com"}]});

    const g1 = await w.guard ();
    expect (g1.g).toEqual ({kind: "email", domain: "x.com"});
    expect (g1.wrong).toBe (false);
    g1.answer ("AAAAA");

    const c1 = await expect_sent (s, emsg.service_method_call_non_authed);
    expect (decode_auth (
      c1, "CAuthentication_UpdateAuthSessionWithSteamGuardCode_Request"))
      .toMatchObject ({code: "AAAAA", code_type: 2});
    answer_auth (s, c1,
                 "CAuthentication_UpdateAuthSessionWithSteamGuardCode_Response",
                 {}, 65);

    const g2 = await w.guard ();
    expect (g2.wrong).toBe (true);
    g2.answer ("BBBBB");

    const c2 = await expect_sent (s, emsg.service_method_call_non_authed);
    answer_auth (s, c2,
                 "CAuthentication_UpdateAuthSessionWithSteamGuardCode_Response",
                 {});

    const p = await expect_sent (s, emsg.service_method_call_non_authed);
    expect (p.header.job_name).toBe ("Authentication.PollAuthSessionStatus#1");
    answer_auth (s, p, "CAuthentication_PollAuthSessionStatus_Response",
                 {refresh_token:  token,
                  account_name:   "soap",
                  new_guard_data: "machine-token"});

    const l = await accept_log_on (s);
    expect (Buffer.from (bytes (codec.decode ("CMsgClientLogon", l.body),
                                "machine_id")))
      .toEqual (Buffer.from (machine_id ("Soap")));

    await expect (r).resolves.toEqual ({steam_id, account: "Soap"});
    expect (w.tokens).toEqual ([token]);
    expect (Buffer.from (w.files.get ("machineAuthToken.soap.txt") ??
                         new Uint8Array ()).toString ())
      .toBe ("machine-token");
  });

  test ("sends the saved machine token and needs no code", async () =>
  {
    const w = make_world ();
    w.files.set ("machineAuthToken.soap.txt", Buffer.from ("saved\n"));

    const {s, r, begin} = await start_password (w);

    expect (decode_auth (
      begin, "CAuthentication_BeginAuthSessionViaCredentials_Request"))
      .toMatchObject ({account_name: "Soap", guard_data: "saved"});

    answer_auth (s, begin,
                 "CAuthentication_BeginAuthSessionViaCredentials_Response",
                 {client_id:             "1",
                  request_id:            Buffer.from ("rq"),
                  interval:              0.1,
                  steamid:               steam_id,
                  allowed_confirmations: [{confirmation_type: 1}]});

    const p = await expect_sent (s, emsg.service_method_call_non_authed);
    answer_auth (s, p, "CAuthentication_PollAuthSessionStatus_Response",
                 {refresh_token: token, account_name: "soap"});

    await accept_log_on (s);
    await r;
    expect (w.guards).toEqual ([]);
  });

  test ("fails with a wrong password", async () =>
  {
    const w = make_world ();
    const {s, r, begin} = await start_password (w);

    answer_auth (s, begin,
                 "CAuthentication_BeginAuthSessionViaCredentials_Response",
                 {}, 5);

    await expect (r).rejects.toMatchObject ({eresult: 5});
    expect (s.closed).toBe (true);
  });

  test ("cancelled while waiting for a code", async () =>
  {
    const w = make_world ();
    const a = new AbortController ();
    const {s, r, begin} = await start_password (w, a.signal);

    answer_auth (s, begin,
                 "CAuthentication_BeginAuthSessionViaCredentials_Response",
                 {client_id:             "1",
                  request_id:            Buffer.from ("rq"),
                  interval:              0.1,
                  steamid:               steam_id,
                  allowed_confirmations: [{confirmation_type: 3}]});

    const g = await w.guard ();
    expect (g.g).toEqual ({kind: "device"});
    a.abort ();

    await expect (r).rejects.toThrow ();
    expect (s.closed).toBe (true);
  });
});

describe ("QR sign-in", () =>
{
  test ("reports each challenge and the scan, then logs on", async () =>
  {
    const w = make_world ();
    const r = w.client.sign_in ({kind: "qr"}, new AbortController ().signal);

    const s = await w.socket ();
    s.open ();
    await expect_sent (s, emsg.hello);

    const b = await expect_sent (s, emsg.service_method_call_non_authed);
    expect (b.header.job_name).toBe ("Authentication.BeginAuthSessionViaQR#1");
    answer_auth (s, b, "CAuthentication_BeginAuthSessionViaQR_Response",
                 {client_id:             "1",
                  challenge_url:         "https://s.team/q/1/1",
                  request_id:            Buffer.from ("rq"),
                  interval:              5,
                  allowed_confirmations: [{confirmation_type: 4}],
                  version:               1});

    const p1 = await expect_sent (s, emsg.service_method_call_non_authed);
    answer_auth (s, p1, "CAuthentication_PollAuthSessionStatus_Response",
                 {new_client_id:     "2",
                  new_challenge_url: "https://s.team/q/1/2"});

    const p2 = await expect_sent (s, emsg.service_method_call_non_authed);
    const r2 = decode_auth (p2,
                            "CAuthentication_PollAuthSessionStatus_Request");
    expect (r2["client_id"]).toBe ("2");
    answer_auth (s, p2, "CAuthentication_PollAuthSessionStatus_Response",
                 {had_remote_interaction: true});

    const p3 = await expect_sent (s, emsg.service_method_call_non_authed);
    answer_auth (s, p3, "CAuthentication_PollAuthSessionStatus_Response",
                 {refresh_token: token, account_name: "soap"});

    const l = await accept_log_on (s);
    expect (Buffer.from (bytes (codec.decode ("CMsgClientLogon", l.body),
                                "machine_id")))
      .toEqual (Buffer.from (machine_id ("soap")));

    await expect (r).resolves.toEqual ({steam_id, account: "soap"});
    expect (w.qr).toEqual ([
      {kind: "challenge", url: "https://s.team/q/1/1"},
      {kind: "challenge", url: "https://s.team/q/1/2"},
      {kind: "scanned"},
    ]);
    expect (w.tokens).toEqual ([token]);
  });

  test ("polls through another CM when the connection drops", async () =>
  {
    const w = make_world ();
    const r = w.client.sign_in ({kind: "qr"}, new AbortController ().signal);

    const s = await w.socket ();
    s.open ();
    await expect_sent (s, emsg.hello);

    const b = await expect_sent (s, emsg.service_method_call_non_authed);
    answer_auth (s, b, "CAuthentication_BeginAuthSessionViaQR_Response",
                 {client_id:     "1",
                  challenge_url: "https://s.team/q/1/1",
                  request_id:    Buffer.from ("rq"),
                  interval:      5});

    await expect_sent (s, emsg.service_method_call_non_authed);
    s.drop ();

    const s2 = await w.socket ();
    s2.open ();
    await expect_sent (s2, emsg.hello);

    const p = await expect_sent (s2, emsg.service_method_call_non_authed);
    expect (p.header.job_name)
      .toBe ("Authentication.PollAuthSessionStatus#1");
    answer_auth (s2, p, "CAuthentication_PollAuthSessionStatus_Response",
                 {refresh_token: token, account_name: "soap"});

    await accept_log_on (s2);

    await expect (r).resolves.toEqual ({steam_id, account: "soap"});
    expect (w.closed).toEqual ([]);
  });

  test ("fails when every CM drops the connection", async () =>
  {
    const w = make_world ();
    const r = w.client.sign_in ({kind: "qr"}, new AbortController ().signal);

    const s = await w.socket ();
    s.open ();
    await expect_sent (s, emsg.hello);

    const b = await expect_sent (s, emsg.service_method_call_non_authed);
    answer_auth (s, b, "CAuthentication_BeginAuthSessionViaQR_Response",
                 {client_id:     "1",
                  challenge_url: "https://s.team/q/1/1",
                  request_id:    Buffer.from ("rq"),
                  interval:      5});

    await expect_sent (s, emsg.service_method_call_non_authed);
    s.drop ();

    for (let i = 0; i < 2; i++)
    {
      const x = await w.socket ();
      x.open ();
      await expect_sent (x, emsg.hello);
      await expect_sent (x, emsg.service_method_call_non_authed);
      x.drop ();
    }

    await expect (r).rejects.toMatchObject ({eresult: 3});
  });

  test ("fails when the challenge expires", async () =>
  {
    const w = make_world ();
    const r = w.client.sign_in ({kind: "qr"}, new AbortController ().signal);

    const s = await w.socket ();
    s.open ();
    await expect_sent (s, emsg.hello);

    const b = await expect_sent (s, emsg.service_method_call_non_authed);
    answer_auth (s, b, "CAuthentication_BeginAuthSessionViaQR_Response",
                 {client_id:     "1",
                  challenge_url: "https://s.team/q/1/1",
                  request_id:    Buffer.from ("rq"),
                  interval:      5});

    const p = await expect_sent (s, emsg.service_method_call_non_authed);
    answer_auth (s, p, "CAuthentication_PollAuthSessionStatus_Response",
                 {}, 9);

    await expect (r).rejects.toMatchObject ({eresult: 9});
    expect (s.closed).toBe (true);
  });
});

describe ("ownership", () =>
{
  test ("comes from the licenses and their packages", async () =>
  {
    const w = make_world ();
    const s = await sign_in_with_token (w);

    send_licenses (s, [{package: 1, flags: 0}, {package: 2, flags: 8}]);

    const q = await expect_sent (s, emsg.product_info);
    const rq = codec.decode ("CMsgClientPICSProductInfoRequest", q.body);
    expect (rq["packages"]).toEqual ([{packageid: 1, access_token: "77"},
                                      {packageid: 2, access_token: "77"}]);

    s.deliver (server_message (
      {emsg: emsg.product_info_response, job_target: q.header.job_source},
      "CMsgClientPICSProductInfoResponse",
      {packages:         [{packageid: 1,
                           buffer:    package_kv (1, [10190], [10182])}],
       response_pending: true}));

    s.deliver (server_message (
      {emsg: emsg.product_info_response, job_target: q.header.job_source},
      "CMsgClientPICSProductInfoResponse",
      {packages: [{packageid: 2, buffer: package_kv (2, [440], [441])}]}));

    const ls = await w.client.ownership (new AbortController ().signal);

    expect (ls.map ((l) => [l.package, l.apps, l.depots]))
      .toEqual ([[1, [10190], [10182]], [2, [440], [441]]]);
    expect (w.client.owns_app (10190)).toBe (true);
    expect (w.client.owns_depot (10182)).toBe (true);
    expect (w.client.owns_app (440)).toBe (false);
    expect (w.client.licenses ().map ((l) => l.country)).toEqual (["US",
                                                                   "US"]);
  });
});

describe ("content servers", () =>
{
  const key = (w: ReturnType<typeof make_world>): void =>
  {
    const b = Buffer.alloc (36);
    b.writeUInt32LE (w.now_ms / 1000);
    w.files.set ("depot_key_10190_10182.bin", b);
  };

  test ("downloads only over HTTPS", async () =>
  {
    const w = make_world ();
    await sign_in_with_token (w);
    key (w);
    w.servers = [{host: "plain.example", https_support: "unavailable"},
                 {host: "cache.example", https_support: "optional"}];

    await expect (w.client.chunk (10190, 10182, "AB",
                                  new AbortController ().signal))
      .rejects.toThrow ();

    expect (w.fetched.filter ((u) => u.includes ("/depot/")))
      .toEqual (["https://cache.example/depot/10182/chunk/ab"]);
  });

  test ("a server without HTTPS is never used", async () =>
  {
    const w = make_world ();
    await sign_in_with_token (w);
    key (w);
    w.servers = [{host: "plain.example", https_support: "unavailable"}];

    await expect (w.client.chunk (10190, 10182, "AB",
                                  new AbortController ().signal))
      .rejects.toThrow ("no content servers available");

    expect (w.fetched.filter ((u) => u.includes ("/depot/"))).toEqual ([]);
  });
});

describe ("session", () =>
{
  test ("signing off sends the logoff and stops everything", async () =>
  {
    const w = make_world ();
    const s = await sign_in_with_token (w);

    w.client.sign_off ();

    const p = s.sent.at (-1);
    expect (p?.header.emsg).toBe (emsg.log_off);
    expect (s.closed).toBe (true);
    expect (w.timers.every ((t) => t.stopped)).toBe (true);
    expect (w.closed).toEqual ([]);
    await expect (w.client.ownership (new AbortController ().signal))
      .rejects.toThrow ();
  });

  test ("a lost connection is reported and fails what waits", async () =>
  {
    const w = make_world ();
    const s = await sign_in_with_token (w);

    const k = w.client.depot_key (10190, 10182,
                                  new AbortController ().signal);
    await expect_sent (s, emsg.depot_key);

    s.drop ();

    await expect (k).rejects.toMatchObject ({eresult: 3});
    expect (w.closed.length).toBe (1);
    expect (w.timers.every ((t) => t.stopped)).toBe (true);
  });

  test ("being logged off is reported with Steam's reason", async () =>
  {
    const w = make_world ();
    const s = await sign_in_with_token (w);

    s.deliver (server_message ({emsg: emsg.logged_off},
                               "CMsgClientLoggedOff",
                               {eresult: 34}));

    await expect.poll (() => w.closed.length).toBe (1);
    expect (w.closed[0]).toMatchObject ({eresult: 34});
    expect (s.closed).toBe (true);
  });

  test ("the messages of a multi arrive in order", async () =>
  {
    const w = make_world ();
    const s = await sign_in_with_token (w);

    const inner = (m: Uint8Array): Buffer =>
    {
      const n = Buffer.alloc (4);
      n.writeUInt32LE (m.length);
      return Buffer.concat ([n, m]);
    };

    const body = Buffer.concat ([
      inner (server_message ({emsg: emsg.logged_off},
                             "CMsgClientLoggedOff",
                             {eresult: 6})),
      inner (server_message ({emsg: emsg.logged_off},
                             "CMsgClientLoggedOff",
                             {eresult: 7})),
    ]);

    s.deliver (server_message ({emsg: emsg.multi},
                               "CMsgMulti",
                               {size_unzipped: body.length,
                                message_body:  gzipSync (body)}));

    await expect.poll (() => w.closed.length).toBe (1);
    expect (w.closed[0]).toMatchObject ({eresult: 6});
  });
});
