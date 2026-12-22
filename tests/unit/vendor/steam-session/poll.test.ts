import {
  describe,
  expect,
  test,
} from "vitest";

import {
  steam_error,
} from "../../../../vendor/steam-session/src/error";

import {
  bytes,
} from "../../../../vendor/steam-session/src/fields";

import {
  poll,
} from "../../../../vendor/steam-session/src/poll";

import {
  make_service,
  make_sleeper,
} from "./fake";

import type {
  authenticated,
  poll_event,
} from "../../../../vendor/steam-session/src/poll";

import type {
  auth_session,
} from "../../../../vendor/steam-session/src/session";

const session: auth_session = {
  client_id:   "111",
  request_id:  Buffer.from ("request"),
  interval_ms: 5000,
  steam_id:    "0",
  guards:      [],
};

interface run
{
  readonly result: Promise<authenticated>;
  readonly events: poll_event[];
  readonly abort:  AbortController;
}

function
start (t: ReturnType<typeof make_service>,
       s: ReturnType<typeof make_sleeper>): run
{
  const events: poll_event[] = [];
  const abort                = new AbortController ();
  const result               = poll (t.transport,
                                     session,
                                     {sleep: s.sleep},
                                     (e) => {events.push (e);},
                                     abort.signal);

  return {result, events, abort};
}

describe ("poll", () =>
{
  test ("polls at the interval Steam asks for", async () =>
  {
    const t = make_service ();
    const s = make_sleeper ();
    const r = start (t, s);

    const p1 = await t.next ();
    expect (p1.method).toBe ("Authentication.PollAuthSessionStatus#1");
    expect (p1.request["client_id"]).toBe ("111");
    expect (Buffer.from (bytes (p1.request, "request_id")))
      .toEqual (Buffer.from ("request"));
    p1.answer ({});

    const w1 = await s.next ();
    expect (w1.ms).toBe (5000);
    w1.wake ();

    const p2 = await t.next ();
    p2.answer ({refresh_token: "token", account_name: "soap"});

    await expect (r.result).resolves.toEqual ({account:       "soap",
                                               refresh_token: "token",
                                               guard_data:    null});
  });

  test ("polls with the new client id of a new challenge", async () =>
  {
    const t = make_service ();
    const s = make_sleeper ();
    const r = start (t, s);

    (await t.next ()).answer ({new_client_id:     "222",
                               new_challenge_url: "https://s.team/q/1/2"});
    (await s.next ()).wake ();

    const p = await t.next ();
    expect (p.request["client_id"]).toBe ("222");
    expect (r.events).toEqual ([{kind: "challenge",
                                 url:  "https://s.team/q/1/2"}]);

    p.answer ({refresh_token: "token", account_name: "soap"});
    await r.result;
  });

  test ("reports a scan once", async () =>
  {
    const t = make_service ();
    const s = make_sleeper ();
    const r = start (t, s);

    (await t.next ()).answer ({had_remote_interaction: true});
    (await s.next ()).wake ();
    (await t.next ()).answer ({had_remote_interaction: true});
    (await s.next ()).wake ();
    (await t.next ()).answer ({had_remote_interaction: true,
                               refresh_token:          "token",
                               account_name:           "soap",
                               new_guard_data:         "guard"});

    await expect (r.result).resolves.toEqual ({account:       "soap",
                                               refresh_token: "token",
                                               guard_data:    "guard"});
    expect (r.events).toEqual ([{kind: "scanned"}]);
  });

  test ("ends with Steam's refusal", async () =>
  {
    const t = make_service ();
    const s = make_sleeper ();
    const r = start (t, s);

    (await t.next ()).refuse (27);

    await expect (r.result).rejects.toEqual (expect.objectContaining ({
      eresult: 27,
    }));
    await expect (r.result).rejects.toBeInstanceOf (steam_error);
  });

  test ("ignores the answer of a poll outstanding when cancelled", async () =>
  {
    const t = make_service ();
    const s = make_sleeper ();
    const r = start (t, s);

    const p = await t.next ();
    r.abort.abort ();
    p.answer ({new_challenge_url:      "https://s.team/q/1/3",
               had_remote_interaction: true,
               refresh_token:          "token"});

    await expect (r.result).rejects.toThrow ();
    expect (r.events).toEqual ([]);
  });

  test ("cancelled while waiting for the next poll", async () =>
  {
    const t = make_service ();
    const s = make_sleeper ();
    const r = start (t, s);

    (await t.next ()).answer ({});
    await s.next ();
    r.abort.abort ();

    await expect (r.result).rejects.toThrow ();
  });

  test ("passes the cancellation to the outstanding call", async () =>
  {
    const t = make_service ();
    const s = make_sleeper ();
    const r = start (t, s);

    const p = await t.next ();
    r.abort.abort ();

    expect (p.sig.aborted).toBe (true);
    p.fail (new Error ("aborted"));

    await expect (r.result).rejects.toThrow ();
  });
});
