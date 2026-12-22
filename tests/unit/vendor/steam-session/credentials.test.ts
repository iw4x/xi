import {
  constants,
  generateKeyPairSync,
  privateDecrypt,
} from "node:crypto";

import {
  describe,
  expect,
  test,
} from "vitest";

import {
  begin_credentials,
  encrypt_password,
  submit_code,
} from "../../../../vendor/steam-session/src/credentials";

import {
  bytes,
  object,
} from "../../../../vendor/steam-session/src/fields";

import {
  make_service,
} from "./fake";

import type {
  auth_session,
} from "../../../../vendor/steam-session/src/session";

interface key
{
  readonly modulus:  string;
  readonly exponent: string;

  decrypt (s: string): string;
}

function
make_key (): key
{
  const k = generateKeyPairSync ("rsa", {modulusLength: 2048});
  const j = k.publicKey.export ({format: "jwk"});

  return {
    modulus:  Buffer.from (j.n ?? "", "base64url").toString ("hex"),
    exponent: Buffer.from (j.e ?? "", "base64url").toString ("hex"),
    decrypt:  (s): string =>
      privateDecrypt ({key: k.privateKey,
                       padding: constants.RSA_PKCS1_PADDING},
                      Buffer.from (s, "base64")).toString ("utf8"),
  };
}

const session: auth_session = {
  client_id:   "111",
  request_id:  Buffer.from ("request"),
  interval_ms: 5000,
  steam_id:    "76561197960287930",
  guards:      [],
};

describe ("credentials", () =>
{
  test ("encrypts the password with Steam's key", () =>
  {
    const k = make_key ();

    expect (k.decrypt (encrypt_password ("hunter2", k.modulus, k.exponent)))
      .toBe ("hunter2");
  });

  test ("begins a session for the Steam client", async () =>
  {
    const k = make_key ();
    const t = make_service ();
    const a = new AbortController ();
    const r = begin_credentials (t.transport, {
      account:    "soap",
      password:   "hunter2",
      name:       "DESKTOP-ABCDEFG",
      machine:    Buffer.from ("machine"),
      guard_data: "guard",
    }, a.signal);

    const p1 = await t.next ();
    expect (p1.method).toBe ("Authentication.GetPasswordRSAPublicKey#1");
    expect (p1.request["account_name"]).toBe ("soap");
    p1.answer ({publickey_mod: k.modulus,
                publickey_exp: k.exponent,
                timestamp:     "12345"});

    const p2 = await t.next ();
    expect (p2.method).toBe ("Authentication.BeginAuthSessionViaCredentials#1");
    expect (p2.request).toMatchObject ({account_name:         "soap",
                                        encryption_timestamp: "12345",
                                        remember_login:       true,
                                        persistence:          1,
                                        website_id:           "Unknown",
                                        guard_data:           "guard"});
    expect (k.decrypt (String (p2.request["encrypted_password"])))
      .toBe ("hunter2");

    const d = object (p2.request, "device_details");
    expect (d).toMatchObject ({device_friendly_name: "DESKTOP-ABCDEFG",
                               platform_type:        1,
                               os_type:              20,
                               gaming_device_type:   1});
    expect (d === null ? null : Buffer.from (bytes (d, "machine_id")))
      .toEqual (Buffer.from ("machine"));

    p2.answer ({client_id:             "111",
                request_id:            Buffer.from ("request"),
                interval:              0.1,
                steamid:               "76561197960287930",
                allowed_confirmations: [
                  {confirmation_type: 2, associated_message: "example.com"},
                  {confirmation_type: 3},
                  {confirmation_type: 9},
                ]});

    const s = await r;
    expect (s.client_id).toBe ("111");
    expect (s.steam_id).toBe ("76561197960287930");
    expect (s.interval_ms).toBe (100);
    expect (s.guards).toEqual ([{kind: "email_code", domain: "example.com"},
                                {kind: "device_code"},
                                {kind: "other", type: 9}]);
  });

  test ("leaves out the guard data without a machine token", async () =>
  {
    const k = make_key ();
    const t = make_service ();
    const r = begin_credentials (t.transport, {
      account:    "soap",
      password:   "hunter2",
      name:       "DESKTOP-ABCDEFG",
      machine:    Buffer.from ("machine"),
      guard_data: null,
    }, new AbortController ().signal);

    (await t.next ()).answer ({publickey_mod: k.modulus,
                               publickey_exp: k.exponent,
                               timestamp:     "1"});

    const p = await t.next ();
    expect (p.request["guard_data"]).toBe ("");
    p.refuse (5, "InvalidPassword");

    await expect (r).rejects.toMatchObject ({eresult: 5,
                                             message: "InvalidPassword"});
  });

  test ("submits a code", async () =>
  {
    const t = make_service ();
    const r = submit_code (t.transport, session, "email", "ABCDE",
                           new AbortController ().signal);

    const p = await t.next ();
    expect (p.method)
      .toBe ("Authentication.UpdateAuthSessionWithSteamGuardCode#1");
    expect (p.request).toMatchObject ({client_id: "111",
                                       steamid:   "76561197960287930",
                                       code:      "ABCDE",
                                       code_type: 2});
    p.answer ({});

    await expect (r).resolves.toBe ("accepted");
  });

  test ("reports a wrong code of either kind", async () =>
  {
    for (const [kind, eresult] of [["email", 65], ["device", 88]] as const)
    {
      const t = make_service ();
      const r = submit_code (t.transport, session, kind, "ABCDE",
                             new AbortController ().signal);

      const p = await t.next ();
      expect (p.request["code_type"]).toBe (kind === "email" ? 2 : 3);
      p.refuse (eresult);

      await expect (r).resolves.toBe ("wrong");
    }
  });

  test ("throws any other refusal of a code", async () =>
  {
    const t = make_service ();
    const r = submit_code (t.transport, session, "device", "ABCDE",
                           new AbortController ().signal);

    (await t.next ()).refuse (84);

    await expect (r).rejects.toMatchObject ({eresult: 84});
  });
});
