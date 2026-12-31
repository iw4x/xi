import {
  describe,
  expect,
  test,
} from "vitest";

import {
  contract_error,
} from "../../../../xi/shared/contract-error";

import {
  make_drive_id,
} from "../../../../xi/shared/intent";

import {
  make_generation,
} from "../../../../xi/shared/message";

import {
  secret,
} from "../../../../xi/shared/secret";

import {
  make_op_id,
} from "../../../../xi/main/core/contract";

import {
  step,
} from "../../../../xi/main/core/step";

import {
  advanced,
  download,
  downloading,
  failure,
  installation,
  installed,
  intent,
  make_state,
  next,
  outcome,
  sign_in,
  ss,
} from "./fixtures";

import type {
  sign_in_failure,
  steam_installation,
} from "../../../../xi/shared/view";

import type {
  download_progress,
  found_drive,
  installation as core_installation,
  internal_failure,
  load_value,
  op_id,
  qr_report,
  record,
  session_id,
} from "../../../../xi/main/core/contract";

import type {
  result,
} from "../../../../xi/main/core/event";

import type {
  phase,
  state,
} from "../../../../xi/main/core/state";

import type {
  transition,
} from "../../../../xi/main/core/step";

function
loaded (v: load_value): result
{
  return {operation: "load", outcome: {kind: "done", value: v}};
}

function
load_of (r: record | null,
         token: string | null = null,
         journal = false): load_value
{
  return {
    record:  r === null ? {kind: "missing"} : {kind: "loaded", record: r},
    token:   token === null ? null : {account: token},
    journal,
  };
}

function
record_of (i: core_installation | null): record
{
  return {version: 2, installation: i};
}

const loading = make_op_id<"disposable"> (1);

const starting = make_state ({kind: "starting", op: loading});

const signing_in: phase = {
  kind:    "signing_in",
  op:      ss,
  account: "user",
  resume:  null,
};

const steam_guard: phase = {
  kind:       "steam_guard",
  op:         ss,
  account:    "user",
  challenge:  {method: "device"},
  wrong_code: false,
  resume:     null,
};

describe ("starting", () =>
{
  test ("refuses every intent", () =>
  {
    const tr = step (starting, intent (starting, {kind: "begin"}));

    expect (tr.state).toBe (starting);
    expect (tr.effects).toEqual ([]);
  });

  test ("a failed load is unreadable, with the failure", () =>
  {
    const tr = step (starting, outcome (loading, {
      operation: "load",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({kind: "unreadable", failure});
    expect (advanced (starting, tr)).toBe (true);
  });

  test ("an internal failure shows as XI-0002", () =>
  {
    const tr = step (starting, outcome (loading, {
      operation: "load",
      outcome:   {kind: "failed", failure: {kind: "internal"}},
    }));

    expect (tr.state.phase).toEqual ({
      kind:    "unreadable",
      failure: {code: "XI-0002", class: "other"},
    });
  });

  test.each ([
    {what: "no record",       v: load_of (null)},
    {what: "no installation", v: load_of (record_of (null))},
  ]) ("$what goes to welcome", ({v}) =>
  {
    const tr = step (starting, outcome (loading, loaded (v)));

    expect (tr.state.phase).toEqual ({kind: "welcome", saved: null});
    expect (tr.effects).toEqual ([]);
  });

  test ("welcome knows the saved token's account", () =>
  {
    const tr = step (starting, outcome (loading, loaded (
      load_of (record_of (null), "user"))));

    expect (tr.state.phase).toEqual ({kind: "welcome", saved: "user"});
  });

  test ("a newer record is unsupported", () =>
  {
    const tr = step (starting, outcome (loading, loaded ({
      record: {kind: "newer"}, token: null, journal: false,
    })));

    expect (tr.state.phase).toEqual ({kind: "unsupported"});
  });

  test ("a damaged record says where it was kept", () =>
  {
    const tr = step (starting, outcome (loading, loaded ({
      record:  {kind: "damaged", kept: "/x/state.json.damaged"},
      token:   {account: "user"},
      journal: false,
    })));

    expect (tr.state.phase).toEqual (
      {kind: "damaged", kept: "/x/state.json.damaged", saved: "user"});
  });

  test ("an installation with a token is restored with it", () =>
  {
    const tr = step (starting, outcome (loading, loaded (
      load_of (record_of (installation), "user"))));

    expect (tr.state.phase).toEqual ({
      kind:    "restoring",
      op:      next,
      account: "user",
      installation,
    });
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "sign_in", input: {kind: "token"}},
    }]);
    expect (tr.state.counters.next_op).toBe (next + 1);
  });

  test ("an installation without a token signs in again", () =>
  {
    const tr = step (starting, outcome (loading, loaded (
      load_of (record_of (installation)))));

    expect (tr.state.phase).toEqual ({...sign_in, resume: installation});
    expect (tr.effects).toEqual ([]);
  });

  test ("a throttled installation waits for Steam's time", () =>
  {
    const i = {...installation, retry_at_ms: 5000};

    const tr = step (starting, outcome (loading, loaded (
      load_of (record_of (i), "user"))));

    expect (tr.state.phase).toEqual ({
      kind:            "rate_limited",
      retry:           {kind:         "download",
                        installation: i,
                        access:       {kind: "token", account: "user"}},
      retry_at_ms:     5000,
      retry_available: false,
    });
    expect (tr.effects).toEqual ([{kind: "schedule", at_ms: 5000}]);
  });

  test.each ([
    {what:      "an interrupted commit is recovered",
     i:         installed,
     journal:   true,
     kind:      "recovering",
     operation: "recover"},
    {what:      "pending shortcuts are made",
     i:         {...installed, shortcuts: installation.shortcuts},
     journal:   false,
     kind:      "finishing",
     operation: "finish"},
    {what:      "a complete installation is verified",
     i:         installed,
     journal:   false,
     kind:      "verifying",
     operation: "verify"},
  ]) ("$what", ({i, journal, kind, operation}) =>
  {
    const tr = step (starting, outcome (loading, loaded (
      load_of (record_of (i), null, journal))));

    expect (tr.state.phase).toEqual ({kind, op: next, installation: i});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation, installation: i},
    }]);
  });

  test ("an outcome of another operation is dropped", () =>
  {
    const tr = step (starting, outcome (ss, loaded (load_of (null))));

    expect (tr.state).toBe (starting);
  });

  test ("an outcome of the wrong operation is a contract violation", () =>
  {
    expect (() => step (starting, outcome (loading, {
      operation: "plan",
      outcome:   {kind: "cancelled"},
    }))).toThrow (contract_error);
  });

  test ("a load that we didn't cancel can't be cancelled", () =>
  {
    expect (() => step (starting, outcome (loading, {
      operation: "load",
      outcome:   {kind: "cancelled"},
    }))).toThrow (contract_error);
  });
});

describe ("unreadable", () =>
{
  test ("retry loads again", () =>
  {
    const s = make_state ({kind: "unreadable", failure});
    const tr = step (s, intent (s, {kind: "retry"}));

    expect (tr.state.phase).toEqual ({kind: "starting", op: next});
    expect (tr.effects).toEqual (
      [{kind: "start", op: next, request: {operation: "load"}}]);
  });
});

describe ("intents", () =>
{
  test ("an intent from a stale view is refused", () =>
  {
    const s = make_state ({kind: "welcome", saved: null});
    const tr = step (s, {
      kind:       "intent",
      generation: make_generation (2),
      intent:     {kind: "begin"},
    });

    expect (tr.state).toBe (s);
  });

  test ("an intent the state doesn't accept is refused", () =>
  {
    const s = make_state ({kind: "welcome", saved: null});
    const tr = step (s, intent (s, {kind: "retry"}));

    expect (tr.state).toBe (s);
    expect (tr.effects).toEqual ([]);
  });
});

const signing_in_qr: Extract<phase, {kind: "signing_in_qr"}> = {
  kind:      "signing_in_qr",
  op:        ss,
  account:   "user",
  challenge: null,
  scanned:   false,
  resume:    null,
};

const qr_failed: Extract<phase, {kind: "qr_failed"}> = {
  kind:    "qr_failed",
  account: "user",
  failure: {reason: "expired"},
  resume:  null,
};

function
qr (p: phase, op: session_id, r: qr_report): transition
{
  return step (make_state (p), {kind: "qr", op, report: r});
}

describe ("signing in", () =>
{
  const password = "hunter2";

  test ("begin asks for the account", () =>
  {
    const s = make_state ({kind: "welcome", saved: null});
    const tr = step (s, intent (s, {kind: "begin"}));

    expect (tr.state.phase).toEqual (sign_in);
    expect (advanced (s, tr)).toBe (true);
  });

  test ("begin signs in with a saved token", () =>
  {
    const s = make_state ({kind: "welcome", saved: "user"});
    const tr = step (s, intent (s, {kind: "begin"}));

    expect (tr.state.phase).toEqual (
      {kind: "signing_in", op: next, account: "user", resume: null});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "sign_in", input: {kind: "token"}},
    }]);
  });

  test ("signing in starts the sign-in, and the state keeps no secret", () =>
  {
    const s = make_state (sign_in);
    const p = new secret (password);
    const tr = step (s, intent (s, {kind:     "sign_in",
                                    account:  "user",
                                    password: p}));

    expect (tr.state.phase).toEqual ({...signing_in, op: next});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "sign_in",
                input:     {kind: "password", account: "user", password: p}},
    }]);
    expect (JSON.stringify (tr.state)).not.toContain ("hunter2");
  });

  test ("a second sign-in is refused", () =>
  {
    const s = make_state (signing_in);
    const tr = step (s, intent (s, {
      kind:     "sign_in",
      account:  "user",
      password: new secret (password),
    }));

    expect (tr.state).toBe (s);
    expect (tr.effects).toEqual ([]);
  });

  test ("back goes to welcome", () =>
  {
    const s = make_state (sign_in);

    expect (step (s, intent (s, {kind: "go_back"})).state.phase).toEqual (
      {kind: "welcome", saved: null});
  });

  test ("back is refused for a resumed installation", () =>
  {
    const s = make_state ({...sign_in, resume: installation});

    expect (step (s, intent (s, {kind: "go_back"})).state).toBe (s);
  });

  test ("Steam asks for a code", () =>
  {
    const s = make_state (signing_in);
    const tr = step (s, {
      kind:       "guard",
      op:         ss,
      challenge:  {method: "email", domain: "example.com"},
      wrong_code: true,
    });

    expect (tr.state.phase).toEqual ({
      ...steam_guard,
      challenge:  {method: "email", domain: "example.com"},
      wrong_code: true,
    });
  });

  test ("a code request of another session is dropped", () =>
  {
    const s = make_state (signing_in);
    const tr = step (s, {
      kind:       "guard",
      op:         make_op_id<"disposable"> (99),
      challenge:  {method: "device"},
      wrong_code: false,
    });

    expect (tr.state).toBe (s);
  });

  test ("the code goes to the sign-in", () =>
  {
    const s = make_state (steam_guard);
    const c = new secret ("ABCDE");
    const tr = step (s, intent (s, {kind: "submit_code", code: c}));

    expect (tr.state.phase).toEqual (signing_in);
    expect (tr.effects).toEqual ([{kind: "submit_code", op: ss, code: c}]);
  });

  test ("back from the code abandons the sign-in", () =>
  {
    const s = make_state (steam_guard);
    const tr = step (s, intent (s, {kind: "go_back"}));

    expect (tr.state.phase).toEqual ({...sign_in, account: "user"});
    expect (tr.effects).toEqual ([{kind: "abandon", op: ss}]);
  });

  test ("a sign-in goes on to check ownership", () =>
  {
    const s = make_state (signing_in);
    const tr = step (s, outcome (ss, {
      operation: "sign_in",
      outcome:   {kind: "done", value: {account: "User"}},
    }));

    expect (tr.state.phase).toEqual ({
      kind:    "checking_ownership",
      op:      next,
      session: ss,
      account: "User",
    });
    expect (tr.effects).toEqual (
      [{kind: "start", op: next, request: {operation: "plan", session: ss}}]);
  });

  test ("a sign-in that resumes an installation downloads", () =>
  {
    const s = make_state ({kind:         "restoring",
                           op:           ss,
                           account:      "user",
                           installation});
    const tr = step (s, outcome (ss, {
      operation: "sign_in",
      outcome:   {kind: "done", value: {account: "user"}},
    }));

    expect (tr.state.phase).toEqual ({...downloading, op: next});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "download", input: {installation, session: ss}},
    }]);
  });

  test.each ([
    {what:  "a refusal",
     given: {reason: "credentials"} satisfies sign_in_failure,
     shown: {reason: "credentials"}},
    {what:  "an internal failure",
     given: {kind: "internal"} satisfies internal_failure,
     shown: {reason: "other", failure: {code: "XI-0002", class: "other"}}},
  ]) ("$what goes back to the form, with the account", ({given, shown}) =>
  {
    const s = make_state (steam_guard);
    const tr = step (s, outcome (ss, {
      operation: "sign_in",
      outcome:   {kind: "failed", failure: given},
    }));

    expect (tr.state.phase).toEqual (
      {...sign_in, account: "user", previous_failure: shown});
  });

  test ("a refused saved token goes to the form, with the account", () =>
  {
    const s = make_state (signing_in);
    const tr = step (s, outcome (ss, {
      operation: "sign_in",
      outcome:   {kind: "failed", failure: {reason: "credentials"}},
    }));

    expect (tr.state.phase).toEqual ({...sign_in,
                                      account:          "user",
                                      previous_failure: {reason:
                                        "credentials"}});
  });
});

describe ("signing in with a QR code", () =>
{
  const challenge: qr_report = {kind: "challenge", url: "https://s.team/q/1/1"};

  test ("the form's QR code starts a QR sign-in", () =>
  {
    const s  = make_state ({...sign_in, account: "user"});
    const tr = step (s, intent (s, {kind: "sign_in_qr"}));

    expect (tr.state.phase).toEqual ({...signing_in_qr, op: next});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "sign_in", input: {kind: "qr"}},
    }]);
    expect (advanced (s, tr)).toBe (true);
  });

  test ("a resumed installation keeps its installation", () =>
  {
    const s  = make_state ({...sign_in, resume: installation});
    const tr = step (s, intent (s, {kind: "sign_in_qr"}));

    expect (tr.state.phase).toEqual (
      {...signing_in_qr, op: next, account: null, resume: installation});
  });

  test ("a challenge is shown in place, and replaces the last", () =>
  {
    const s  = make_state (signing_in_qr);
    const tr = qr (signing_in_qr, ss, challenge);

    expect (tr.state.phase).toEqual (
      {...signing_in_qr, challenge: "https://s.team/q/1/1"});
    expect (tr.effects).toEqual ([]);
    expect (advanced (s, tr)).toBe (false);

    const tr2 = step (tr.state, {kind:   "qr",
                                 op:     ss,
                                 report: {kind: "challenge",
                                          url:  "https://s.team/q/1/2"}});

    expect (tr2.state.phase).toEqual (
      {...signing_in_qr, challenge: "https://s.team/q/1/2"});
  });

  test ("the scan is shown until Steam gives a new challenge", () =>
  {
    const tr = qr ({...signing_in_qr, challenge: "https://s.team/q/1/1"},
                   ss,
                   {kind: "scanned"});

    expect (tr.state.phase).toEqual (
      {...signing_in_qr, challenge: "https://s.team/q/1/1", scanned: true});

    const tr2 = step (tr.state, {kind:   "qr",
                                 op:     ss,
                                 report: {kind: "challenge",
                                          url:  "https://s.team/q/1/2"}});

    expect (tr2.state.phase).toEqual (
      {...signing_in_qr, challenge: "https://s.team/q/1/2", scanned: false});
  });

  test.each ([
    {what: "another session", p: signing_in_qr,
     op:   make_op_id<"disposable"> (99)},
    {what: "a password sign-in", p: signing_in, op: ss},
    {what: "the failure", p: qr_failed, op: ss},
  ]) ("a report to $what is dropped", ({p, op}) =>
  {
    const s = make_state (p);

    expect (step (s, {kind: "qr", op, report: challenge}).state).toBe (s);
  });

  test ("back abandons the QR sign-in and keeps the account", () =>
  {
    const s  = make_state (signing_in_qr);
    const tr = step (s, intent (s, {kind: "go_back"}));

    expect (tr.state.phase).toEqual ({...sign_in, account: "user"});
    expect (tr.effects).toEqual ([{kind: "abandon", op: ss}]);
  });

  test ("a QR sign-in refuses everything but back", () =>
  {
    const s = make_state (signing_in_qr);

    expect (step (s, intent (s, {kind: "sign_in_qr"})).state).toBe (s);
    expect (step (s, intent (s, {kind: "retry"})).state).toBe (s);
    expect (step (s, intent (s, {kind:     "sign_in",
                                 account:  "user",
                                 password: new secret ("pw")})).state)
      .toBe (s);
  });

  test ("a QR sign-in checks ownership for Steam's account", () =>
  {
    const s  = make_state (signing_in_qr);
    const tr = step (s, outcome (ss, {
      operation: "sign_in",
      outcome:   {kind: "done", value: {account: "soap"}},
    }));

    expect (tr.state.phase).toEqual ({
      kind:    "checking_ownership",
      op:      next,
      session: ss,
      account: "soap",
    });
    expect (tr.effects).toEqual (
      [{kind: "start", op: next, request: {operation: "plan", session: ss}}]);
  });

  test ("a QR sign-in that resumes an installation downloads", () =>
  {
    const s  = make_state ({...signing_in_qr, resume: installation});
    const tr = step (s, outcome (ss, {
      operation: "sign_in",
      outcome:   {kind: "done", value: {account: "soap"}},
    }));

    expect (tr.state.phase).toEqual ({...downloading, op: next});
  });

  test.each ([
    {what:  "an expired code",
     given: {reason: "expired"} satisfies sign_in_failure,
     shown: {reason: "expired"}},
    {what:  "a denial",
     given: {reason: "declined"} satisfies sign_in_failure,
     shown: {reason: "declined"}},
    {what:  "an internal failure",
     given: {kind: "internal"} satisfies internal_failure,
     shown: {reason: "other", failure: {code: "XI-0002", class: "other"}}},
  ]) ("$what goes to the QR failure", ({given, shown}) =>
  {
    const s  = make_state ({...signing_in_qr, resume: installation});
    const tr = step (s, outcome (ss, {
      operation: "sign_in",
      outcome:   {kind: "failed", failure: given},
    }));

    expect (tr.state.phase).toEqual (
      {...qr_failed, failure: shown, resume: installation});
    expect (tr.effects).toEqual ([]);
  });

  test ("a cancelled QR sign-in goes to the form", () =>
  {
    const s  = make_state (signing_in_qr);
    const tr = step (s, outcome (ss, {
      operation: "sign_in",
      outcome:   {kind: "cancelled"},
    }));

    expect (tr.state.phase).toEqual ({...sign_in, account: "user"});
  });

  test ("retry asks Steam for a new code", () =>
  {
    const s  = make_state ({...qr_failed, resume: installation});
    const tr = step (s, intent (s, {kind: "retry"}));

    expect (tr.state.phase).toEqual (
      {...signing_in_qr, op: next, resume: installation});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "sign_in", input: {kind: "qr"}},
    }]);
  });

  test ("back from the failure goes to the form", () =>
  {
    const s  = make_state (qr_failed);
    const tr = step (s, intent (s, {kind: "go_back"}));

    expect (tr.state.phase).toEqual ({...sign_in, account: "user"});
    expect (tr.effects).toEqual ([]);
  });

  test ("the failure refuses another QR sign-in", () =>
  {
    const s = make_state (qr_failed);

    expect (step (s, intent (s, {kind: "sign_in_qr"})).state).toBe (s);
  });

  test ("closing abandons the QR sign-in", () =>
  {
    const s  = make_state (signing_in_qr);
    const tr = step (s, {kind: "close"});

    expect (tr.effects).toEqual (
      [{kind: "abandon", op: ss}, {kind: "quit"}]);
  });
});

describe ("tokens", () =>
{
  const token = new secret ("a-token");

  function
  renew (p: phase): transition
  {
    return step (make_state (p), {kind: "token", op: ss, token});
  }

  test.each ([
    {what: "restoring",          p: {kind:         "restoring",
                                     op:           ss,
                                     account:      "user",
                                     installation} satisfies phase},
    {what: "a resumed sign-in",  p: {...signing_in,
                                     resume: installation} satisfies phase},
    {what: "a first sign-in",    p: signing_in},
    {what: "Steam Guard",        p: steam_guard},
    {what: "a QR sign-in",       p: signing_in_qr},
    {what: "checking ownership", p: {kind:    "checking_ownership",
                                     op:      make_op_id<"disposable"> (4),
                                     session: ss,
                                     account: "user"} satisfies phase},
    {what: "the channel form",   p: {kind:       "channel",
                                     selected:   null,
                                     session:    ss,
                                     account:    "user",
                                     depots:     [],
                                     depot_size: 1} satisfies phase},
    {what: "downloading",        p: downloading},
  ]) ("$what saves the token", ({p}) =>
  {
    expect (renew (p).effects).toEqual (
      [{kind: "save_token", session: ss, token}]);
  });

  test.each ([
    {what: "no game",          p: {kind:    "no_game",
                                   session: ss,
                                   account: "user",
                                   op:      null} satisfies phase},
    {what: "the QR failure",   p: qr_failed},
    {what: "another session",  p: {...downloading,
                                   session: make_op_id<"disposable"> (99)}},
  ]) ("$what drops the token", ({p}) =>
  {
    expect (renew (p).effects).toEqual ([]);
  });
});

describe ("onboarding", () =>
{
  const gib = 1024 * 1024 * 1024;

  const plan = {session: ss, account: "user", depots: [], depot_size: gib};

  const target = installation.target;

  const checking: phase = {
    kind:    "checking_ownership",
    op:      make_op_id<"disposable"> (4),
    session: ss,
    account: "user",
  };

  const resolving: phase = {
    kind:     "resolving",
    channel:  "stable",
    resolve:  make_op_id<"disposable"> (4),
    survey:   make_op_id<"disposable"> (5),
    resolved: null,
    surveyed: null,
    mount:    null,
    ...plan,
  };

  const found: found_drive[] = [
    {label: "Data", mount: "D:\\", root: "D:\\IW4x", free_size: 3 * gib},
    {label: "", mount: "E:\\", root: "E:\\IW4x", free_size: 2 * gib},
  ];

  function
  resolved_by (p: phase): transition
  {
    return step (make_state (p), outcome (make_op_id<"disposable"> (4), {
      operation: "resolve",
      outcome:   {kind: "done", value: {target, size: 100}},
    }));
  }

  function
  surveyed_by (s: state,
               steam: steam_installation,
               drives: readonly found_drive[] = found): transition
  {
    return step (s, outcome (make_op_id<"disposable"> (5), {
      operation: "survey",
      outcome:   {kind: "done", value: {drives, steam}},
    }));
  }

  function
  locate (steam: steam_installation): state
  {
    return surveyed_by (resolved_by (resolving).state, steam).state;
  }

  function
  location_of (s: state): Extract<phase, {kind: "location"}>
  {
    const p = s.phase;

    if (p.kind !== "location")
      throw new Error (`${p.kind} instead of location`);

    return p;
  }

  function
  shortcuts_of (s: state): Extract<phase, {kind: "shortcuts"}>
  {
    const p = s.phase;

    if (p.kind !== "shortcuts")
      throw new Error (`${p.kind} instead of shortcuts`);

    return p;
  }

  function
  choose_first (s: state): state
  {
    const d = location_of (s).drives[0];

    if (d === undefined)
      throw new Error ("no drives");

    return step (s, intent (s, {kind: "choose_location", drive: d.id})).state;
  }

  test ("an owned game asks for the channel", () =>
  {
    const tr = step (make_state (checking), outcome (checking.op, {
      operation: "plan",
      outcome:   {kind:  "done",
                  value: {kind: "owned", depots: [], size: gib}},
    }));

    expect (tr.state.phase).toEqual (
      {kind: "channel", selected: null, ...plan});
  });

  test ("no game abandons the account", () =>
  {
    const tr = step (make_state (checking), outcome (checking.op, {
      operation: "plan",
      outcome:   {kind: "done", value: {kind: "not_owned"}},
    }));

    expect (tr.state.phase).toEqual (
      {kind: "no_game", op: next, session: ss, account: "user"});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "abandon_session", session: ss},
    }]);
  });

  test.each ([
    {at: 5000, available: false, fx: [{kind: "schedule", at_ms: 5000}]},
    {at: null, available: true,  fx: []},
  ]) ("a throttled plan waits for $at", ({at, available, fx}) =>
  {
    const tr = step (make_state (checking), outcome (checking.op, {
      operation: "plan",
      outcome:   {kind: "done", value: {kind: "rate_limited", retry_at_ms: at}},
    }));

    expect (tr.state.phase).toEqual ({
      kind:            "rate_limited",
      retry:           {kind: "plan", session: ss, account: "user"},
      retry_at_ms:     at,
      retry_available: available,
    });
    expect (tr.effects).toEqual (fx);
  });

  test ("a failed plan can be retried", () =>
  {
    const tr = step (make_state (checking), outcome (checking.op, {
      operation: "plan",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({
      kind:  "failed",
      failure,
      retry: {kind: "plan", session: ss, account: "user"},
    });
  });

  test ("no game offers back only once the account is abandoned", () =>
  {
    const s = make_state ({kind:    "no_game",
                           op:      download,
                           session: ss,
                           account: "user"});

    expect (step (s, intent (s, {kind: "go_back"})).state).toBe (s);

    const tr = step (s, outcome (download, {
      operation: "abandon_session",
      outcome:   {kind: "done", value: null},
    }));

    expect (tr.state.phase).toEqual (
      {kind: "no_game", op: null, session: ss, account: "user"});
    expect (advanced (s, tr)).toBe (true);

    const back = step (tr.state, intent (tr.state, {kind: "go_back"}));

    expect (back.state.phase).toEqual (sign_in);
  });

  test ("a failed abandon retries with the session", () =>
  {
    const s  = make_state ({kind:    "no_game",
                            op:      download,
                            session: ss,
                            account: "user"});
    const tr = step (s, outcome (download, {
      operation: "abandon_session",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({
      kind:  "failed",
      failure,
      retry: {kind: "abandon_session", session: ss, account: "user"},
    });
  });

  test ("a channel resolves its target and surveys the drives", () =>
  {
    const s  = make_state ({kind: "channel", selected: null, ...plan});
    const tr = step (s, intent (s, {kind: "choose_channel", channel: "devel"}));

    expect (tr.state.phase).toEqual ({
      ...resolving,
      channel: "devel",
      resolve: next,
      survey:  next + 1,
    });
    expect (tr.effects).toEqual ([
      {kind:    "start",
       op:      next,
       request: {operation: "resolve",
                 input:     {channel: "devel", hold: null}}},
      {kind: "start", op: next + 1, request: {operation: "survey"}},
    ]);
  });

  test ("back from the channel signs in again", () =>
  {
    const s  = make_state ({kind: "channel", selected: "nightly", ...plan});
    const tr = step (s, intent (s, {kind: "go_back"}));

    expect (tr.state.phase).toEqual ({...sign_in, account: "user"});
    expect (tr.effects).toEqual ([]);
  });

  test ("resolving waits for both", () =>
  {
    const s  = make_state (resolving);
    const tr = resolved_by (resolving);

    expect (tr.state.phase.kind).toBe ("resolving");
    expect (advanced (s, tr)).toBe (false);
  });

  test ("the drives are offered with new ids and their room", () =>
  {
    const p = location_of (locate ("native"));

    expect (p.required_size).toBe (gib + 100 + gib);
    expect (p.drives.map ((d) => [d.id, d.root, d.enough])).toEqual ([
      ["d0", "D:\\IW4x", true],
      ["d1", "E:\\IW4x", false],
    ]);
    expect (p.selected).toBeNull ();
    expect (p.recommended).toBe ("d0");
    expect (locate ("native").counters.next_choice).toBe (2);
  });

  test.each ([
    {free: [3, 5],    recommended: "d0"},
    {free: [1, 3, 4], recommended: "d2"},
    {free: [1, 4, 3], recommended: "d1"},
    {free: [1, 1],    recommended: null},
  ]) ("free $free recommends $recommended", ({free, recommended}) =>
  {
    const drives = free.map ((f, i) => ({label:     "",
                                         mount:     `${String (i)}:\\`,
                                         root:      `${String (i)}:\\IW4x`,
                                         free_size: f * gib}));
    const s      = surveyed_by (resolved_by (resolving).state, "native",
                                drives);

    expect (location_of (s.state).recommended).toBe (recommended);
  });

  test ("a failure abandons the other operation", () =>
  {
    const survey = make_op_id<"disposable"> (5);
    const tr     = step (make_state (resolving), outcome (survey, {
      operation: "survey",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({
      kind:  "failed",
      failure,
      retry: {kind: "resolve", channel: "stable", ...plan},
    });
    expect (tr.effects).toEqual (
      [{kind: "abandon", op: make_op_id<"disposable"> (4)}]);
  });

  test ("back from resolving abandons both", () =>
  {
    const s  = make_state (resolving);
    const tr = step (s, intent (s, {kind: "go_back"}));

    expect (tr.state.phase).toEqual (
      {kind: "channel", selected: "stable", ...plan});
    expect (tr.effects).toEqual ([
      {kind: "abandon", op: make_op_id<"disposable"> (4)},
      {kind: "abandon", op: make_op_id<"disposable"> (5)},
    ]);
  });

  test ("a drive with exactly the room it needs is enough", () =>
  {
    const exact: found_drive = {
      label:     "Data",
      mount:     "D:\\",
      root:      "D:\\IW4x",
      free_size: gib + 100 + gib,
    };

    const tr = step (resolved_by (resolving).state, outcome (
      make_op_id<"disposable"> (5), {
        operation: "survey",
        outcome:   {kind:  "done",
                    value: {drives: [exact], steam: "native"}},
      }));

    expect (location_of (tr.state).drives[0]?.enough).toBe (true);
  });

  test ("a drive without room is refused, and so is an unknown one", () =>
  {
    const s = locate ("native");

    for (const drive of [make_drive_id (1), make_drive_id (7)])
      expect (step (s, intent (s, {kind: "choose_location", drive})).state)
        .toBe (s);
  });

  const starts: {kind: steam_installation; steam: boolean}[] = [
    {kind: "native",  steam: true},
    {kind: "none",    steam: false},
    {kind: "flatpak", steam: false},
  ];

  test.each (starts) ("the shortcuts start as all of them", ({kind, steam}) =>
  {
    const p = shortcuts_of (choose_first (locate (kind)));

    expect (p.choice).toEqual ({desktop: true, menu: true, steam});
    expect (p.drive.root).toBe ("D:\\IW4x");
  });

  test ("Steam shortcuts without Steam are refused", () =>
  {
    const s = choose_first (locate ("none"));

    expect (step (s, intent (s, {kind:    "choose_shortcuts",
                                 desktop: true,
                                 menu:    true,
                                 steam:   true})).state).toBe (s);
  });

  test ("a Flatpak's Steam takes the Steam shortcuts once asked", () =>
  {
    const s = choose_first (locate ("flatpak"));

    expect (step (s, intent (s, {kind:    "choose_shortcuts",
                                 desktop: true,
                                 menu:    true,
                                 steam:   true})).state.phase.kind)
      .toBe ("committing");
  });

  test ("the shortcuts commit the installation", () =>
  {
    const s  = choose_first (locate ("native"));
    const tr = step (s, intent (s, {kind:    "choose_shortcuts",
                                    desktop: false,
                                    menu:    true,
                                    steam:   true}));

    const i: core_installation = {
      root:        "D:\\IW4x",
      target,
      depots:      [],
      phase:       "installing",
      retry_at_ms: null,
      installed:   null,
      shortcuts:   {wanted:  {desktop: false, menu: true, steam: true},
                    pending: true},
    };

    expect (tr.state.phase).toEqual (
      {kind: "committing", op: s.counters.next_op, installation: i, ...plan});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      s.counters.next_op,
      request: {operation: "commit_installation",
                record:    {version: 2, installation: i},
                session:   ss},
    }]);
  });

  test ("back from the shortcuts looks at the drives again", () =>
  {
    const s  = choose_first (locate ("native"));
    const tr = step (s, intent (s, {kind: "go_back"}));
    const n  = make_op_id<"disposable"> (s.counters.next_op);

    expect (tr.state.phase).toEqual ({
      ...resolving,
      resolve:  null,
      survey:   n,
      resolved: {target, size: 100},
      mount:    "D:\\",
    });
    expect (tr.effects).toEqual (
      [{kind: "start", op: n, request: {operation: "survey"}}]);

    const tr2 = step (tr.state, outcome (n, {
      operation: "survey",
      outcome:   {kind:  "done",
                  value: {drives: found, steam: "native"}},
    }));

    expect (location_of (tr2.state).selected).toBe ("d2");
  });

  test ("a committed installation downloads", () =>
  {
    const s  = make_state ({kind:         "committing",
                            op:           download,
                            installation,
                            ...plan});
    const tr = step (s, outcome (download, {
      operation: "commit_installation",
      outcome:   {kind: "done", value: null},
    }));

    expect (tr.state.phase).toEqual ({...downloading, op: next});
  });

  test ("a failed commit can be retried", () =>
  {
    const s  = make_state ({kind:         "committing",
                            op:           download,
                            installation,
                            ...plan});
    const tr = step (s, outcome (download, {
      operation: "commit_installation",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({
      kind:  "failed",
      failure,
      retry: {kind: "commit_installation", installation, ...plan},
    });
  });

  test ("closing abandons what resolving waits for", () =>
  {
    const tr = step (make_state (resolving), {kind: "close"});

    expect (tr.effects).toEqual ([
      {kind: "abandon", op: make_op_id<"disposable"> (4)},
      {kind: "abandon", op: make_op_id<"disposable"> (5)},
      {kind: "quit"},
    ]);
  });
});

describe ("progress and time", () =>
{
  test ("progress keeps the generation", () =>
  {
    const s = make_state (downloading);
    const progress: download_progress = {step:  "fetching",
                                         phase: "depots",
                                         done:  1,
                                         total: 2};
    const tr = step (s, {kind: "progress", op: download, progress});

    expect (tr.state.phase).toEqual ({...downloading, progress});
    expect (advanced (s, tr)).toBe (false);
  });

  test.each ([
    {what:     "a lower count of the same total is held back",
     report:   {step: "fetching", phase: "depots", done: 2, total: 9},
     expected: {step: "fetching", phase: "depots", done: 5, total: 9}},
    {what:     "a higher count stands",
     report:   {step: "fetching", phase: "depots", done: 6, total: 9},
     expected: {step: "fetching", phase: "depots", done: 6, total: 9}},
    {what:     "a count of another total stands",
     report:   {step: "fetching", phase: "depots", done: 2, total: 8},
     expected: {step: "fetching", phase: "depots", done: 2, total: 8}},
    {what:     "finishing stands",
     report:   {step: "finishing", phase: "iw4x", total: 9},
     expected: {step: "finishing", phase: "iw4x", total: 9}},
  ] as const) ("progress never goes back: $what", ({report, expected}) =>
  {
    const shown: download_progress = {step:  "fetching",
                                      phase: "depots",
                                      done:  5,
                                      total: 9};
    const s  = make_state ({...downloading, progress: shown});
    const tr = step (s, {kind: "progress", op: download, progress: report});

    expect (tr.state.phase).toEqual ({...downloading, progress: expected});
  });

  test ("progress of another operation is dropped", () =>
  {
    const s = make_state (downloading);
    const tr = step (s, {
      kind:     "progress",
      op:       make_op_id<"mutating"> (99),
      progress: {step: "fetching", phase: "depots", done: 1, total: 2},
    });

    expect (tr.state).toBe (s);
  });

  const limited: phase = {
    kind:            "rate_limited",
    retry:           {kind: "plan", session: ss, account: "user"},
    retry_at_ms:     5000,
    retry_available: false,
  };

  test ("retry isn't offered before Steam's time", () =>
  {
    const s = make_state (limited);

    expect (step (s, {kind: "tick", at_ms: 4999}).state).toBe (s);
  });

  test ("retry is offered once Steam's time has come", () =>
  {
    const s = make_state (limited);
    const tr = step (s, {kind: "tick", at_ms: 5000});

    expect (tr.state.phase).toEqual ({...limited, retry_available: true});
    expect (advanced (s, tr)).toBe (true);
  });
});

describe ("closing", () =>
{
  function
  closing (live: readonly op_id[]): phase
  {
    return {kind: "closing", live, disconnect: null, after: {kind: "quit"}};
  }

  test ("abandons a disposable operation and quits", () =>
  {
    const s  = make_state (signing_in);
    const tr = step (s, {kind: "close"});

    expect (tr.state.phase).toEqual (closing ([]));
    expect (tr.effects).toEqual (
      [{kind: "abandon", op: ss}, {kind: "quit"}]);
  });

  test ("waits for a mutating operation", () =>
  {
    const s  = make_state ({kind: "finishing", op: download, installation});
    const tr = step (s, intent (s, {kind: "request_close"}));

    expect (tr.state.phase).toEqual (closing ([download]));
    expect (tr.effects).toEqual ([{kind: "cancel", op: download}]);

    const tr2 = step (tr.state, outcome (download, {
      operation: "finish",
      outcome:   {kind: "done", value: installation},
    }));

    expect (tr2.state.phase).toEqual (closing ([]));
    expect (tr2.effects).toEqual ([{kind: "quit"}]);
  });

  test ("quits only once every operation it waits for has ended", () =>
  {
    const other = make_op_id<"mutating"> (4);
    const s     = make_state (closing ([download, other]));
    const tr    = step (s, outcome (download, {
      operation: "download",
      outcome:   {kind: "cancelled"},
    }));

    expect (tr.state.phase).toEqual (closing ([other]));
    expect (tr.effects).toEqual ([]);
  });

  test ("restart waits for a mutating operation like a close", () =>
  {
    const s  = make_state ({kind: "finishing", op: download, installation});
    const tr = step (s, intent (s, {kind: "restart_xi"}));

    expect (tr.state.phase).toEqual ({kind:       "closing",
                                      live:       [download],
                                      disconnect: null,
                                      after:      {kind: "restart"}});
    expect (tr.effects).toEqual ([{kind: "cancel", op: download}]);
  });

  test ("refuses every intent, and a second close", () =>
  {
    const s = make_state (closing ([download]));

    expect (step (s, intent (s, {kind: "request_close"})).state).toBe (s);
    expect (step (s, intent (s, {kind: "restart_xi"})).state).toBe (s);
    expect (step (s, {kind: "close"}).effects).toEqual ([]);
  });

  test ("a second instance brings the window to the front", () =>
  {
    const s = make_state ({kind: "welcome", saved: null});

    expect (step (s, {kind: "second_instance", client: null})).toEqual (
      {state: s, effects: [{kind: "focus"}]});
  });
});
