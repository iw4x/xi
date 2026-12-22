import {
  describe,
  expect,
  test,
} from "vitest";

import {
  renew,
} from "../../../../vendor/steam-session/src/renew";

import {
  make_service,
} from "./fake";

function
make_token (claims: object): string
{
  const part = (v: object): string =>
    Buffer.from (JSON.stringify (v)).toString ("base64url");

  return `${part ({typ: "JWT"})}.${part (claims)}.signature`;
}

describe ("renew", () =>
{
  const token = make_token ({sub: "76561197960287930", aud: ["client"]});

  test ("asks for a renewed token", async () =>
  {
    const t = make_service ();
    const r = renew (t.transport, token, new AbortController ().signal);

    const p = await t.next ();
    expect (p.method).toBe ("Authentication.GenerateAccessTokenForApp#1");
    expect (p.request).toMatchObject ({refresh_token: token,
                                       steamid:       "76561197960287930",
                                       renewal_type:  1});
    p.answer ({access_token: "access", refresh_token: "renewed"});

    await expect (r).resolves.toBe ("renewed");
  });

  test ("gives null when Steam keeps the token", async () =>
  {
    const t = make_service ();
    const r = renew (t.transport, token, new AbortController ().signal);

    (await t.next ()).answer ({access_token: "access"});

    await expect (r).resolves.toBe (null);
  });

  test ("refuses a malformed token before calling Steam", async () =>
  {
    const t = make_service ();

    await expect (renew (t.transport, "not.a-token",
                         new AbortController ().signal)).rejects.toThrow ();
  });
});
