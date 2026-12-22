import {
  describe,
  expect,
  test,
} from "vitest";

import {
  object,
} from "../../../../vendor/steam-session/src/fields";

import {
  begin_qr,
} from "../../../../vendor/steam-session/src/qr";

import {
  make_service,
} from "./fake";

describe ("qr", () =>
{
  test ("begins a session on the Steam client platform", async () =>
  {
    const t = make_service ();
    const r = begin_qr (t.transport, "DESKTOP-ABCDEFG",
                        new AbortController ().signal);

    const p = await t.next ();
    expect (p.method).toBe ("Authentication.BeginAuthSessionViaQR#1");

    const d = object (p.request, "device_details");
    expect (d).toMatchObject ({device_friendly_name: "DESKTOP-ABCDEFG",
                               platform_type:        1});
    expect (d?.["machine_id"]).toEqual (Buffer.alloc (0));

    p.answer ({client_id:             "111",
               challenge_url:         "https://s.team/q/1/111",
               request_id:            Buffer.from ("request"),
               interval:              5,
               allowed_confirmations: [{confirmation_type: 4}],
               version:               1});

    const s = await r;
    expect (s.challenge_url).toBe ("https://s.team/q/1/111");
    expect (s.interval_ms).toBe (5000);
    expect (s.steam_id).toBe ("0");
    expect (s.guards).toEqual ([{kind: "device_confirmation"}]);
  });
});
