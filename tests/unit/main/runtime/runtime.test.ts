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
  boot,
} from "../../../../xi/main/core/step";

import {
  main_machine,
} from "../../../../xi/main/core/machine";

import {
  runtime,
} from "../../../../xi/main/runtime/runtime";

import {
  download,
  downloading,
  failure,
  installation,
  make_state,
  ss,
} from "../core/fixtures";

import type {
  presentation,
} from "../../../../xi/shared/message";

import type {
  download_progress,
  log_fields,
  op_id,
} from "../../../../xi/main/core/contract";

import type {
  request,
} from "../../../../xi/main/core/effect";

import type {
  event,
  result,
  secured_intent,
} from "../../../../xi/main/core/event";

import type {
  phase,
  state,
} from "../../../../xi/main/core/state";

import type {
  transition,
} from "../../../../xi/main/core/step";

import type {
  runtime_deps,
} from "../../../../xi/main/runtime/runtime";

interface started
{
  readonly op:     op_id;
  readonly rq:     request;
  readonly sig:    AbortSignal;
  readonly report: (p: download_progress) => void;
  readonly done:   PromiseWithResolvers<result>;
}

interface timer
{
  readonly at_ms: number;
  readonly f:     () => void;
  cancelled:      boolean;
}

interface log_record
{
  readonly level:  string;
  readonly what:   string;
  readonly fields: log_fields | undefined;
}

interface fakes
{
  readonly deps:      runtime_deps<state>;
  readonly started:   started[];
  readonly published: presentation[];
  readonly timers:    timer[];
  readonly saves:     PromiseWithResolvers<undefined>[];
  readonly codes:     string[];
  readonly logs:      log_record[];
  now_ms:             number;
  focused:            number;
  exited:             number;
}

function
record (f: fakes,
        level: string,
        what: string,
        fields: log_fields | undefined): void
{
  f.logs.push ({level, what, fields});
}

function
make_fakes (): fakes
{
  const f: fakes = {
    deps:      {
      machine: main_machine,
      run:     (op, rq, sig, report) =>
      {
        const done = Promise.withResolvers<result> ();
        f.started.push ({op, rq, sig, report, done});
        return done.promise;
      },
      steam:   {submit_code: (_ss, code) => {f.codes.push (code.reveal ());}},
      tokens:  {save: () =>
      {
        const d = Promise.withResolvers<undefined> ();
        f.saves.push (d);
        return d.promise;
      }},
      clock:   {
        now_ms: () => f.now_ms,
        at:     (at_ms, fn) =>
        {
          const t: timer = {at_ms, f: fn, cancelled: false};
          f.timers.push (t);
          return () => {t.cancelled = true;};
        },
      },
      publish: (m) => {f.published.push (m);},
      focus:   () => {f.focused++;},
      exit:    () => {f.exited++;},
      log:     {
        debug: (what, fields) => {record (f, "debug", what, fields);},
        info:  (what, fields) => {record (f, "info", what, fields);},
        warn:  (what, fields) => {record (f, "warn", what, fields);},
        error: (what, _e, fields) => {record (f, "error", what, fields);},
      },
    },
    started:   [],
    published: [],
    timers:    [],
    saves:     [],
    codes:     [],
    logs:      [],
    now_ms:    0,
    focused:   0,
    exited:    0,
  };

  return f;
}

async function
flush (): Promise<void>
{
  await new Promise<void> ((r) => {setImmediate (r);});
}

function
nth (f: fakes, n: number): started
{
  const s = f.started[n];

  if (s === undefined)
    throw new Error (`no operation ${String (n)}`);

  return s;
}

function
into (p: phase, ...fx: transition["effects"]): transition
{
  return {state: make_state (p), effects: fx};
}

function
shown (f: fakes): presentation | undefined
{
  return f.published.at (-1);
}

function
intent_of (rt: runtime<state>, it: secured_intent): event
{
  return {kind:       "intent",
          generation: rt.state ().counters.generation,
          intent:     it};
}

function
downloading_started (): transition
{
  return into (downloading, {
    kind:    "start",
    op:      download,
    request: {operation: "download", input: {installation, session: ss}},
  });
}

describe ("operations", () =>
{
  test ("boot starts loading, and starting publishes no view", () =>
  {
    const f = make_fakes ();

    const t = boot ({kind: "installed"});

    new runtime (f.deps, t);

    expect (nth (f, 0).rq).toEqual ({operation: "load"});
    expect (t.effects).toContainEqual (
      {kind: "start", op: nth (f, 0).op, request: {operation: "load"}});
    expect (f.published).toEqual ([]);
  });

  test ("an outcome comes back under its id with a new view", async () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, boot ({kind: "installed"}));

    nth (f, 0).done.resolve ({
      operation: "load",
      outcome:   {kind:  "done",
                  value: {record:  {kind: "missing"},
                          token:   null,
                          journal: false}},
    });

    await flush ();

    expect (shown (f)).toEqual ({generation: 1,
                                 view:       {kind: "welcome"},
                                 xi_update:  null});
    expect (rt.live ()).toBe (0);
  });

  test ("a downloaded update of Xi is published with the view", async () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, boot ({kind: "installed"}));

    nth (f, 0).done.resolve ({
      operation: "load",
      outcome:   {kind:  "done",
                  value: {record:  {kind: "missing"},
                          token:   null,
                          journal: false}},
    });

    await flush ();
    rt.report_update ("0.1.0-alpha.5");

    expect (shown (f)).toEqual ({generation: 1,
                                 view:       {kind: "welcome"},
                                 xi_update:  "0.1.0-alpha.5"});
  });

  test ("a failed outcome is logged with its code", async () =>
  {
    const f = make_fakes ();

    new runtime (f.deps, boot ({kind: "installed"}));
    nth (f, 0).done.resolve ({
      operation: "load",
      outcome:   {kind:    "failed",
                  failure: {code: "XI-3001", class: "in_use"}},
    });
    await flush ();

    expect (f.logs).toContainEqual ({
      level:  "warn",
      what:   "operation failed",
      fields: {operation: "load", code: "XI-3001", class: "in_use"},
    });
  });

  test ("a failed sign-in is logged with its reason", async () =>
  {
    const f = make_fakes ();
    const t = into ({kind: "welcome", saved: null});

    const rt = new runtime (f.deps, t);
    rt.dispatch ({kind:       "intent",
                  generation: rt.state ().counters.generation,
                  intent:     {kind: "begin"}});
    rt.dispatch ({kind:       "intent",
                  generation: rt.state ().counters.generation,
                  intent:     {kind:     "sign_in",
                               account:  "user",
                               password: new secret ("p")}});
    nth (f, 0).done.resolve ({
      operation: "sign_in",
      outcome:   {kind: "failed", failure: {reason: "credentials"}},
    });
    await flush ();

    expect (f.logs).toContainEqual ({
      level:  "warn",
      what:   "operation failed",
      fields: {operation: "sign_in", reason: "credentials"},
    });
  });

  test ("an internal failure is logged by its kind", async () =>
  {
    const f = make_fakes ();

    new runtime (f.deps, boot ({kind: "installed"}));
    nth (f, 0).done.resolve ({
      operation: "load",
      outcome:   {kind: "failed", failure: {kind: "internal"}},
    });
    await flush ();

    expect (f.logs).toContainEqual ({
      level:  "warn",
      what:   "operation failed",
      fields: {operation: "load", kind: "internal"},
    });
  });

  test ("a done outcome isn't logged as a failure", async () =>
  {
    const f = make_fakes ();

    new runtime (f.deps, boot ({kind: "installed"}));
    nth (f, 0).done.resolve ({
      operation: "load",
      outcome:   {kind:  "done",
                  value: {record:  {kind: "missing"},
                          token:   null,
                          journal: false}},
    });
    await flush ();

    expect (f.logs.filter ((l) => l.level === "warn")).toEqual ([]);
  });

  test ("a rejected operation fails as internal", async () =>
  {
    const f = make_fakes ();

    new runtime (f.deps, boot ({kind: "installed"}));
    nth (f, 0).done.reject (new Error ("bug"));
    await flush ();

    expect (shown (f)?.view).toEqual (
      {kind: "unreadable", failure: {code: "XI-0002", class: "other"}});
    expect (f.logs.map ((l) => [l.level, l.what])).toContainEqual (
      ["error", "operation failed unexpectedly"]);
  });

  test ("an operation that throws fails as internal", async () =>
  {
    const f = make_fakes ();

    const run = (): Promise<result> => {throw new Error ("bug");};

    new runtime ({...f.deps, run}, boot ({kind: "installed"}));
    await flush ();

    expect (shown (f)?.view.kind).toBe ("unreadable");
  });

  test ("progress is delivered while live, and not after", async () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, downloading_started ());
    const s  = nth (f, 0);

    s.report ({step: "fetching", phase: "depots", done: 1, total: 2});

    expect (shown (f)?.view).toEqual (
      {kind:  "downloading",
       step:  "fetching",
       phase: "depots",
       done:  1,
       total: 2});

    s.done.resolve ({operation: "download",
                     outcome:   {kind: "failed", failure}});
    await flush ();

    const before = rt.state ();
    s.report ({step: "fetching", phase: "depots", done: 2, total: 2});

    expect (rt.state ()).toBe (before);
  });

  test ("progress reported while starting waits in the queue", () =>
  {
    const f   = make_fakes ();
    const run = f.deps.run;
    const rt  = new runtime ({
      ...f.deps,
      run: (op, rq, sig, report): Promise<result> =>
      {
        report ({step: "fetching", phase: "depots", done: 1, total: 2});
        return run (op, rq, sig, report);
      },
    }, downloading_started ());

    const p = rt.state ().phase;

    expect (p.kind === "downloading" ? p.progress : null).toEqual (
      {step: "fetching", phase: "depots", done: 1, total: 2});
  });

  test ("pause aborts the download's signal", () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, downloading_started ());

    rt.dispatch (intent_of (rt, {kind: "pause"}));

    expect (nth (f, 0).sig.aborted).toBe (true);
    expect (rt.state ().phase.kind).toBe ("pausing");
  });

  test ("an abandoned operation is aborted, its outcome dropped", async () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, into ({
      kind:       "steam_guard",
      op:         ss,
      account:    "user",
      challenge:  {method: "device"},
      wrong_code: false,
      resume:     null,
    }, {kind:    "start",
        op:      ss,
        request: {operation: "sign_in", input: {kind: "token"}}}));

    rt.dispatch (intent_of (rt, {kind: "go_back"}));

    expect (nth (f, 0).sig.aborted).toBe (true);

    nth (f, 0).done.resolve ({
      operation: "sign_in",
      outcome:   {kind: "done", value: {account: "user"}},
    });
    await flush ();

    expect (rt.state ().phase.kind).toBe ("sign_in");
    expect (rt.live ()).toBe (0);
  });

  test ("a Steam Guard code goes to Steam", () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, into ({
      kind:       "steam_guard",
      op:         ss,
      account:    "user",
      challenge:  {method: "device"},
      wrong_code: false,
      resume:     null,
    }));

    rt.dispatch (intent_of (rt, {kind:  "submit_code",
                                 code: new secret ("ABCDE")}));

    expect (f.codes).toEqual (["ABCDE"]);
  });
});

describe ("time", () =>
{
  const limited: phase = {
    kind:            "rate_limited",
    retry:           {kind: "plan", session: ss, account: "user"},
    retry_at_ms:     5000,
    retry_available: false,
  };

  test ("a time that has passed ticks at once", () =>
  {
    const f = make_fakes ();
    f.now_ms = 6000;

    const rt = new runtime (f.deps,
                            into (limited, {kind: "schedule", at_ms: 5000}));
    const p  = rt.state ().phase;

    expect (p.kind === "rate_limited" && p.retry_available).toBe (true);
    expect (f.timers).toEqual ([]);
  });

  test ("a time to come ticks through the clock", () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps,
                            into (limited, {kind: "schedule", at_ms: 5000}));

    expect (f.timers.map ((t) => t.at_ms)).toEqual ([5000]);

    f.timers[0]?.f ();

    const p = rt.state ().phase;
    expect (p.kind === "rate_limited" && p.retry_available).toBe (true);
  });

  test ("quitting cancels the timers", () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps,
                            into (limited, {kind: "schedule", at_ms: 5000}));

    rt.dispatch ({kind: "close"});

    expect (f.timers[0]?.cancelled).toBe (true);
    expect (f.exited).toBe (1);
  });
});

describe ("exit", () =>
{
  test ("closing while paused exits after the disconnection", async () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, into (
      {kind: "paused", session: ss, installation, progress: null}));

    rt.dispatch ({kind: "close"});

    expect (nth (f, 0).rq).toEqual ({operation: "disconnect", session: ss});
    expect (f.exited).toBe (0);

    nth (f, 0).done.resolve ({
      operation: "disconnect",
      outcome:   {kind: "done", value: null},
    });
    await flush ();

    expect (f.exited).toBe (1);
  });

  test ("exit waits for an abandoned operation and a save", async () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, into ({
      kind:         "restoring",
      op:           ss,
      account:      "user",
      installation,
    }, {kind:    "start",
        op:      ss,
        request: {operation: "sign_in", input: {kind: "token"}}}));

    rt.dispatch ({kind: "token", op: ss, token: new secret ("t")});
    rt.dispatch ({kind: "close"});

    expect (f.saves.length).toBe (1);
    expect (f.exited).toBe (0);

    nth (f, 0).done.resolve ({operation: "sign_in",
                              outcome:   {kind: "cancelled"}});
    await flush ();

    expect (f.exited).toBe (0);

    f.saves[0]?.reject (new Error ("keyring"));
    await flush ();

    expect (f.exited).toBe (1);
    expect (f.logs.map ((l) => l.what)).toContain (
      "unable to save the renewed token");
  });

  test ("exit is called once", async () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, into ({kind: "welcome", saved: null}));

    rt.dispatch ({kind: "close"});
    rt.dispatch ({kind: "close"});
    await flush ();

    expect (f.exited).toBe (1);
  });
});

describe ("contract violations", () =>
{
  test ("show XI-0001, refuse intents, and wait to exit", async () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, boot ({kind: "installed"}));
    const op: op_id = make_op_id<"disposable"> (0);

    rt.dispatch ({
      kind:   "outcome",
      op,
      result: {operation: "plan", outcome: {kind: "cancelled"}},
    });

    expect (shown (f)).toEqual ({
      generation: 1,
      view:       {kind:    "failed",
                   failure: {code: "XI-0001", class: "other"}},
      xi_update:  null,
    });

    const before = rt.state ();
    rt.dispatch (intent_of (rt, {kind: "retry"}));
    expect (rt.state ()).toBe (before);

    rt.dispatch ({kind: "close"});

    expect (nth (f, 0).sig.aborted).toBe (true);
    expect (f.exited).toBe (0);

    nth (f, 0).done.resolve ({operation: "load", outcome: {kind: "cancelled"}});
    await flush ();

    expect (f.exited).toBe (1);
  });

  test ("a second mutating operation is a violation", () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, into (
      {kind: "welcome", saved: null},
      {kind:    "start",
       op:      make_op_id<"mutating"> (1),
       request: {operation: "install_xi"}},
      {kind:    "start",
       op:      make_op_id<"mutating"> (2),
       request: {operation: "hand_over"}}));

    expect (shown (f)?.view).toEqual (
      {kind: "failed", failure: {code: "XI-0001", class: "other"}});
    expect (f.started.length).toBe (1);

    const n = f.published.length;
    rt.dispatch (intent_of (rt, {kind: "begin"}));

    expect (rt.state ().phase.kind).toBe ("welcome");
    expect (f.published.length).toBe (n);
  });
});

describe ("intents and views", () =>
{
  test ("a refused intent is logged by its kind only", () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, into ({kind: "welcome", saved: null}));

    rt.dispatch (intent_of (rt, {kind:     "sign_in",
                                 account:  "user",
                                 password: new secret ("hunter2")}));

    expect (f.logs).toEqual ([
      {level: "debug", what: "intent refused", fields: {kind: "sign_in"}}]);
    expect (JSON.stringify (f.logs)).not.toContain ("hunter2");
  });

  test ("a step that doesn't change the view publishes nothing", () =>
  {
    const f  = make_fakes ();
    const rt = new runtime (f.deps, into ({kind: "welcome", saved: null}));
    const n  = f.published.length;

    rt.dispatch ({kind: "second_instance", client: null});

    expect (f.focused).toBe (1);
    expect (f.published.length).toBe (n);
  });
});
