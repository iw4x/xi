import {
  describe,
  expect,
  test,
} from "vitest";

import {
  secret,
} from "../../../../xi/shared/secret";

import {
  make_op_id,
} from "../../../../xi/main/core/contract";

import {
  sign_in_failure_of,
  steam_sessions,
} from "../../../../xi/main/services/steam";

import type {
  clock,
  log_fields,
  logger,
  qr_report,
  session_id,
  steam_sign_in,
  steam_sign_in_result,
} from "../../../../xi/main/core/contract";

import type {
  steam_client,
  steam_client_events,
  steam_client_options,
  steam_log_on,
} from "../../../../xi/main/services/steam";

import type {
  steam_guard_challenge,
} from "../../../../xi/shared/view";

interface client_record
{
  readonly options:   steam_client_options;
  readonly on:        steam_client_events;
  readonly log_ons:   steam_log_on[];
  logged_off:         boolean;
}

interface fake
{
  readonly sessions: steam_sessions;
  readonly clients:  client_record[];
  readonly guards:   [session_id, steam_guard_challenge, boolean][];
  readonly tokens:   [session_id, string][];
  readonly qr:       [session_id, qr_report][];
  readonly owned:    {apps: number[]; depots: number[]};
  readonly held:     PromiseWithResolvers<unknown>;
  readonly logs:     [string, string, log_fields | undefined][];

  advance (ms: number): void;
}

function
make_fake (): fake
{
  const clients: client_record[] = [];
  const guards: fake["guards"]   = [];
  const tokens: fake["tokens"]   = [];
  const qr: fake["qr"]           = [];
  const timers: {at_ms: number; f: () => void; live: boolean}[] = [];
  const owned: fake["owned"]     = {apps: [10190], depots: [10182]};
  const held = Promise.withResolvers<unknown> ();
  const logs: fake["logs"] = [];
  let now = 0;

  const log: logger = {
    debug: (what, fields): void => {logs.push (["debug", what, fields]);},
    info:  (what, fields): void => {logs.push (["info", what, fields]);},
    warn:  (what, fields): void => {logs.push (["warn", what, fields]);},
    error: (what, _e, fields): void => {logs.push (["error", what, fields]);},
  };

  const c: clock = {
    now_ms: () => now,
    at:     (at_ms, f) =>
    {
      const t = {at_ms, f, live: true};
      timers.push (t);
      return () => {t.live = false;};
    },
  };

  return {
    clients,
    guards,
    tokens,
    qr,
    owned,
    held,
    advance: (ms): void =>
    {
      now += ms;

      for (const t of timers.filter ((x) => x.live && x.at_ms <= now))
      {
        t.live = false;
        t.f ();
      }
    },
    logs,
    sessions: new steam_sessions ({
      directory:   "/data/steam",
      clock:       c,
      log,
      events:      {
        guard: (ss, ch, wrong): void => {guards.push ([ss, ch, wrong]);},
        token: (ss, t): void => {tokens.push ([ss, t.reveal ()]);},
        qr:    (ss, r): void => {qr.push ([ss, r]);},
      },
      make_client: (options, on): steam_client =>
      {
        const r: client_record = {options,
                                  on,
                                  log_ons:    [],
                                  logged_off: false};
        clients.push (r);

        return {
          log_on:     (d): void => {r.log_ons.push (d);},
          log_off:    (): void => {r.logged_off = true;},
          owns_app:   (id) => owned.apps.includes (id),
          owns_depot: (id) => owned.depots.includes (id),
          licenses:   () => [],
          manifest: (app, depot, gid): Promise<unknown> =>
            gid === "held"
              ? held.promise
              : Promise.resolve ({app, depot, gid}),
          chunk: (_app, depot, sha): Promise<Uint8Array> =>
            sha === "bad"
              ? Promise.reject (new Error ("Checksum mismatch"))
              : Promise.resolve (Buffer.from (`${String (depot)}:${sha}`)),
        };
      },
    }),
  };
}

const ss: session_id = make_op_id<"disposable"> (7);

const password: steam_sign_in = {kind:     "password",
                                 account:  "user",
                                 password: new secret ("hunter2")};

function
client_of (f: fake): client_record
{
  const c = f.clients[0];

  if (c === undefined)
    throw new Error ("no client");

  return c;
}

function
start (f: fake,
       x: steam_sign_in = password,
       sig = new AbortController ().signal)
  : {readonly result: Promise<steam_sign_in_result>;
     readonly state: {settled: steam_sign_in_result | null}}
{
  const state: {settled: steam_sign_in_result | null} = {settled: null};
  const result = f.sessions.sign_in (ss, x, sig);

  void result.then ((r) => {state.settled = r;});
  return {result, state};
}

describe ("signing in", () =>
{
  test ("a password sign-in, with steam-user's options", async () =>
  {
    const f = make_fake ();
    const s = start (f);
    const c = client_of (f);

    expect (c.options).toEqual ({data_directory:       "/data/steam",
                                 enable_pics_cache:    true,
                                 auto_relogin:         false,
                                 renew_refresh_tokens: false});
    expect (c.log_ons).toEqual ([{kind:     "password",
                                  account:  "user",
                                  password: "hunter2"}]);

    c.on.refresh_token ("t1");
    c.on.logged_on (null);

    expect (await s.result).toEqual ({kind: "done", account: "user"});
    expect (f.tokens).toEqual ([[ss, "t1"]]);
    expect (c.logged_off).toBe (false);
  });

  test ("a token sign-in renews its token", async () =>
  {
    const f = make_fake ();
    const s = start (f, {kind:    "token",
                         account: "user",
                         token:   new secret ("t0")});
    const c = client_of (f);

    expect (c.options.renew_refresh_tokens).toBe (true);
    expect (c.log_ons).toEqual ([{kind: "token", token: "t0"}]);

    c.on.logged_on (null);
    expect ((await s.result).kind).toBe ("done");
  });

  test ("an error ends the session", async () =>
  {
    const f = make_fake ();
    const s = start (f);

    client_of (f).on.error (Object.assign (new Error ("InvalidPassword"),
                                           {eresult: 5}));

    expect (await s.result).toEqual (
      {kind: "failed", failure: {reason: "credentials"}});
    expect (client_of (f).logged_off).toBe (true);
  });

  test ("Steam that doesn't answer times out as the network", async () =>
  {
    const f = make_fake ();
    const s = start (f);

    f.advance (44_999);
    await Promise.resolve ();
    expect (s.state.settled).toBeNull ();

    f.advance (1);
    expect (await s.result).toEqual (
      {kind: "failed", failure: {reason: "network"}});
  });

  test ("an abort cancels, and ends the session", async () =>
  {
    const f = make_fake ();
    const a = new AbortController ();
    const s = start (f, password, a.signal);

    a.abort ();

    expect (await s.result).toEqual ({kind: "cancelled"});
    expect (client_of (f).logged_off).toBe (true);
  });
});

describe ("QR code", () =>
{
  const qr: steam_sign_in = {kind: "qr"};

  test ("the challenges and the scan reach the runtime", async () =>
  {
    const f = make_fake ();
    const s = start (f, qr);
    const c = client_of (f);

    expect (c.log_ons).toEqual ([{kind: "qr"}]);

    c.on.qr ({kind: "challenge", url: "https://s.team/q/1/1"});
    c.on.qr ({kind: "scanned"});
    c.on.refresh_token ("t1");
    c.on.logged_on ("soap");

    expect (await s.result).toEqual ({kind: "done", account: "soap"});
    expect (f.qr).toEqual ([
      [ss, {kind: "challenge", url: "https://s.team/q/1/1"}],
      [ss, {kind: "scanned"}],
    ]);
    expect (f.sessions.current (ss)?.account).toBe ("soap");
  });

  test ("the token waits for the account Steam names", async () =>
  {
    const f = make_fake ();
    const s = start (f, qr);
    const c = client_of (f);

    c.on.refresh_token ("t1");
    expect (f.tokens).toEqual ([]);

    c.on.logged_on ("soap");
    expect (f.tokens).toEqual ([[ss, "t1"]]);
    expect (f.sessions.current (ss)?.account).toBe ("soap");
    expect (f.sessions.current (ss)?.token.reveal ()).toBe ("t1");
    expect (await s.result).toEqual ({kind: "done", account: "soap"});

    c.on.refresh_token ("t2");
    expect (f.tokens).toEqual ([[ss, "t1"], [ss, "t2"]]);
  });

  test ("each challenge gives Steam another timeout", async () =>
  {
    const f = make_fake ();
    const s = start (f, qr);
    const c = client_of (f);

    for (let i = 0; i < 5; i++)
    {
      f.advance (20_000);
      c.on.qr ({kind: "challenge", url: `https://s.team/q/1/${String (i)}`});
    }

    await Promise.resolve ();
    expect (s.state.settled).toBeNull ();

    f.advance (45_000);
    expect (await s.result).toEqual (
      {kind: "failed", failure: {reason: "network"}});
  });

  test ("the scan stops the timeout while the user decides", async () =>
  {
    const f = make_fake ();
    const s = start (f, qr);
    const c = client_of (f);

    c.on.qr ({kind: "scanned"});
    f.advance (60 * 60_000);
    await Promise.resolve ();
    expect (s.state.settled).toBeNull ();

    c.on.logged_on ("soap");
    expect (await s.result).toEqual ({kind: "done", account: "soap"});
  });

  test ("nothing is reported once the sign-in has settled", async () =>
  {
    const f = make_fake ();
    const a = new AbortController ();
    const s = start (f, qr, a.signal);
    const c = client_of (f);

    a.abort ();
    expect (await s.result).toEqual ({kind: "cancelled"});

    c.on.qr ({kind: "challenge", url: "https://s.team/q/1/2"});
    expect (f.qr).toEqual ([]);
  });

  test ("a sign-in without an account fails", async () =>
  {
    const f = make_fake ();
    const s = start (f, qr);

    client_of (f).on.refresh_token ("t1");
    expect (f.sessions.current (ss)).toBeNull ();

    client_of (f).on.logged_on (null);
    expect (f.tokens).toEqual ([]);
    expect (await s.result).toEqual ({
      kind:    "failed",
      failure: {reason: "other", failure: {code: "XI-2000", class: "other"}},
    });
  });
});

describe ("Steam Guard", () =>
{
  test ("a code is asked for, with no timeout meanwhile", async () =>
  {
    const f = make_fake ();
    const s = start (f);
    const c = client_of (f);
    const codes: string[] = [];

    c.on.steam_guard ("example.com", (code) => {codes.push (code);}, false);

    expect (f.guards).toEqual (
      [[ss, {method: "email", domain: "example.com"}, false]]);

    f.advance (60 * 60_000);
    await Promise.resolve ();
    expect (s.state.settled).toBeNull ();

    f.sessions.submit_code (ss, new secret ("ABCDE"));
    expect (codes).toEqual (["ABCDE"]);

    f.advance (45_000);
    expect (await s.result).toEqual (
      {kind: "failed", failure: {reason: "network"}});
  });

  test ("a mobile code's prompt, and its wrong code", () =>
  {
    const f = make_fake ();
    start (f);

    client_of (f).on.steam_guard (null, () => {}, false);
    f.sessions.submit_code (ss, new secret ("12345"));
    client_of (f).on.steam_guard (null, () => {}, true);

    expect (f.guards.map (([, c, w]) => [c.method, w])).toEqual (
      [["device", false], ["device", true]]);
  });

  test ("an email prompt after an email code means it was wrong", () =>
  {
    const f = make_fake ();
    start (f);

    client_of (f).on.steam_guard ("x.org", () => {}, false);
    f.sessions.submit_code (ss, new secret ("AAAAA"));
    client_of (f).on.steam_guard ("x.org", () => {}, false);

    expect (f.guards.map (([, , w]) => w)).toEqual ([false, true]);
  });

  test ("an email prompt after a mobile code isn't a wrong code", () =>
  {
    const f = make_fake ();
    start (f);

    client_of (f).on.steam_guard (null, () => {}, false);
    f.sessions.submit_code (ss, new secret ("12345"));
    client_of (f).on.steam_guard ("x.org", () => {}, false);

    expect (f.guards.map (([, , w]) => w)).toEqual ([false, false]);
  });

  test ("a code without a prompt goes nowhere", () =>
  {
    const f = make_fake ();
    start (f);

    f.sessions.submit_code (ss, new secret ("ABCDE"));
    f.sessions.submit_code (make_op_id<"disposable"> (99),
                            new secret ("ABCDE"));

    expect (f.guards).toEqual ([]);
    expect (client_of (f).logged_off).toBe (false);
  });
});

describe ("the session's credentials", () =>
{
  test ("a password sign-in has none until Steam gives one", () =>
  {
    const f = make_fake ();
    start (f);

    expect (f.sessions.current (ss)).toBeNull ();

    client_of (f).on.refresh_token ("t1");
    client_of (f).on.refresh_token ("t2");

    expect (f.sessions.current (ss)?.account).toBe ("user");
    expect (f.sessions.current (ss)?.token.reveal ()).toBe ("t2");
  });

  test ("a token sign-in starts with its own", () =>
  {
    const f = make_fake ();
    start (f, {kind: "token", account: "user", token: new secret ("t0")});

    expect (f.sessions.current (ss)?.token.reveal ()).toBe ("t0");

    f.sessions.disconnect (ss);
    expect (f.sessions.current (ss)).toBeNull ();
  });
});

async function
signed_in (f: fake): Promise<void>
{
  const s = start (f);

  client_of (f).on.logged_on (null);
  expect ((await s.result).kind).toBe ("done");
}

describe ("calls through a session", () =>
{
  const sig = new AbortController ().signal;

  test ("ownership waits for steam-user's licenses", async () =>
  {
    const f = make_fake ();
    await signed_in (f);

    const r = f.sessions.ownership (ss, sig);
    let settled = false;
    void r.then (() => {settled = true;});

    await Promise.resolve ();
    expect (settled).toBe (false);

    client_of (f).on.ownership_cached ();

    const o = await r;

    if (o.kind !== "done")
      throw new Error ("not done");

    expect ([o.value.owns_app (10190), o.value.owns_app (10180)])
      .toEqual ([true, false]);
    expect ([o.value.owns_depot (10182), o.value.owns_depot (10183)])
      .toEqual ([true, false]);
  });

  test ("ownership cached before the call is there at once", async () =>
  {
    const f = make_fake ();
    await signed_in (f);

    client_of (f).on.ownership_cached ();

    expect ((await f.sessions.ownership (ss, sig)).kind).toBe ("done");
  });

  test ("an EResult is Steam's error", async () =>
  {
    const f = make_fake ();
    await signed_in (f);

    const r = f.sessions.manifest (ss, 10190, 10183, "held", sig);
    f.held.reject (Object.assign (new Error ("x"), {eresult: 84}));

    expect (await r).toEqual (
      {kind: "failed", error: {kind: "eresult", eresult: 84}});
    expect (f.logs).toEqual ([]);
  });

  test ("an error without an EResult is logged with its request", async () =>
  {
    const f = make_fake ();
    await signed_in (f);

    const r = f.sessions.manifest (ss, 10190, 10183, "held", sig);
    f.held.reject (new Error ("socket hang up"));

    expect ((await r).kind).toBe ("failed");
    expect (f.logs).toEqual (
      [["error", "steam request failed", {request: "manifest"}]]);
  });

  test ("Steam that doesn't answer times out", async () =>
  {
    const f = make_fake ();
    await signed_in (f);

    const r = f.sessions.ownership (ss, sig);

    f.advance (45_000);
    expect (await r).toEqual ({kind: "failed", error: {kind: "timeout"}});
    expect (f.logs).toEqual (
      [["warn", "steam request timed out", {request: "ownership"}]]);
  });

  test ("a failure after the timeout isn't logged again", async () =>
  {
    const f = make_fake ();
    await signed_in (f);

    const r = f.sessions.manifest (ss, 10190, 10183, "held", sig);

    f.advance (45_000);
    await r;
    f.held.reject (new Error ("late"));
    await f.held.promise.catch (() => {});

    expect (f.logs.map ((l) => l[1])).toEqual (["steam request timed out"]);
  });

  test ("an abort cancels the wait, and leaves the session", async () =>
  {
    const f = make_fake ();
    await signed_in (f);

    const a = new AbortController ();
    const r = f.sessions.manifest (ss, 10190, 10183, "held", a.signal);

    a.abort ();

    expect (await r).toEqual ({kind: "cancelled"});
    expect (await f.sessions.ownership (ss, a.signal))
      .toEqual ({kind: "cancelled"});
    expect (client_of (f).logged_off).toBe (false);
  });

  test ("a manifest and a chunk through the session", async () =>
  {
    const f = make_fake ();
    await signed_in (f);

    expect (await f.sessions.manifest (ss, 10190, 10183, "83", sig)).toEqual (
      {kind: "done", value: {app: 10190, depot: 10183, gid: "83"}});

    const c = await f.sessions.chunk (ss, 10190, 10183, "ab", sig);
    expect (c.kind === "done" ? Buffer.from (c.value).toString () : "")
      .toBe ("10183:ab");
  });

  test ("a chunk that fails its check is corrupt", async () =>
  {
    const f = make_fake ();
    await signed_in (f);

    expect (await f.sessions.chunk (ss, 10190, 10183, "bad", sig)).toEqual (
      {kind: "failed", error: {kind: "corrupt"}});
  });

  test ("a session that isn't there is a contract violation", () =>
  {
    const f = make_fake ();

    expect (() => f.sessions.ownership (ss, sig)).toThrow ("no session");
  });
});

test ("disconnecting logs off once", async () =>
{
  const f = make_fake ();
  const s = start (f);

  client_of (f).on.logged_on (null);
  await s.result;

  f.sessions.disconnect (ss);
  expect (client_of (f).logged_off).toBe (true);

  client_of (f).logged_off = false;
  f.sessions.disconnect (ss);
  expect (client_of (f).logged_off).toBe (false);
});

test.each ([
  {e: {eresult: 5},  failure: {reason: "credentials"}},
  {e: {eresult: 84}, failure: {reason: "attempts"}},
  {e: {eresult: 87}, failure: {reason: "attempts"}},
  {e: {eresult: 3},  failure: {reason: "network"}},
  {e: {eresult: 43}, failure: {reason:  "other",
                               failure: {code: "XI-1043", class: "other"}}},
  {e: new Error ("x"), failure: {reason:  "other",
                                 failure: {code: "XI-2000",
                                           class: "network"}}},
]) ("$e is $failure.reason", ({e, failure}) =>
{
  expect (sign_in_failure_of (e)).toEqual (failure);
});
