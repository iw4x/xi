import {
  describe,
  expect,
  test,
} from "vitest";

import {
  contract_error,
} from "../../../../xi/shared/contract-error";

import {
  make_release_id,
} from "../../../../xi/shared/intent";

import {
  make_op_id,
} from "../../../../xi/main/core/contract";

import {
  boot,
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
  older_release,
  newer_release,
  outcome,
  ss,
  stable_history,
  target,
} from "./fixtures";

import type {
  download_progress,
  installation as core_installation,
  resolve_input,
} from "../../../../xi/main/core/contract";

import type {
  result,
} from "../../../../xi/main/core/event";

import type {
  phase,
  ready_fields,
  retry,
  state,
} from "../../../../xi/main/core/state";

import type {
  transition,
} from "../../../../xi/main/core/step";

const history_op = make_op_id<"disposable"> (4);
const missing_op = make_op_id<"disposable"> (5);
const mutating   = make_op_id<"mutating"> (6);

const fields: ready_fields = {
  installation:    installed,
  installed:       make_release_id (0),
  history:         {kind: "loading", op: history_op},
  missing:         {status: "unknown", op: missing_op},
  steam_installed: true,
};

const ready: Extract<phase, {kind: "ready"}> = {kind: "ready", ...fields};

function
in_ready (p: phase): state
{
  const s = make_state (p);
  return {...s, counters: {...s.counters, next_choice: 1}};
}

function
loaded (): state
{
  return step (in_ready (ready), outcome (history_op, {
    operation: "fetch_history",
    outcome:   {kind: "done", value: stable_history},
  })).state;
}

function
phase_of<k extends phase["kind"]> (s: state, k: k): Extract<phase, {kind: k}>
{
  const p = s.phase;

  if (!is_kind (p, k))
    throw new Error (`${p.kind} instead of ${k}`);

  return p;
}

function
is_kind<k extends phase["kind"]> (p: phase,
                                  k: k): p is Extract<phase, {kind: k}>
{
  return p.kind === k;
}

function
ask (s: state, it: Parameters<typeof intent>[1]): transition
{
  return step (s, intent (s, it));
}

describe ("boot", () =>
{
  test ("an installed Xi starts loading", () =>
  {
    const tr = boot ({kind: "installed"});

    expect (tr.state.phase).toEqual ({kind: "starting", op: 0});
    expect (tr.state.counters).toEqual (
      {next_op: 1, generation: 0, next_choice: 0});
    expect (tr.effects).toEqual (
      [{kind: "start", op: 0, request: {operation: "load"}}]);
  });

  test ("an AppImage without an installed Xi offers to install it", () =>
  {
    const tr = boot ({kind: "install_xi", destination: "/home/u/.local"});

    expect (tr.state.phase).toEqual (
      {kind: "install_xi", destination: "/home/u/.local"});
    expect (tr.effects).toEqual ([]);
  });

  test ("an AppImage with an installed Xi hands over", () =>
  {
    const tr = boot ({kind: "hand_over"});

    expect (tr.state.phase).toEqual ({kind: "handing_over", op: 0});
    expect (tr.effects).toEqual (
      [{kind: "start", op: 0, request: {operation: "hand_over"}}]);
  });
});

describe ("installing Xi", () =>
{
  test ("install_xi installs it", () =>
  {
    const s  = make_state ({kind: "install_xi", destination: "/x"});
    const tr = ask (s, {kind: "install_xi"});

    expect (tr.state.phase).toEqual ({kind: "installing_xi", op: next});
    expect (tr.effects).toEqual (
      [{kind: "start", op: next, request: {operation: "install_xi"}}]);
  });

  test ("a failed handover offers repair, which installs again", () =>
  {
    const s = make_state ({kind: "handover_failed", failure});

    expect (ask (s, {kind: "install_xi"}).state).toBe (s);
    expect (ask (s, {kind: "repair_xi"}).state.phase).toEqual (
      {kind: "installing_xi", op: next});
  });

  const handovers: readonly {readonly p: phase; readonly r: result}[] = [
    {p: {kind: "installing_xi", op: mutating},
     r: {operation: "install_xi", outcome: {kind: "done", value: null}}},
    {p: {kind: "handing_over", op: mutating},
     r: {operation: "hand_over", outcome: {kind: "done", value: null}}},
  ];

  test.each (handovers) ("$p.kind closes once the copy started", ({p, r}) =>
  {
    const tr = step (make_state (p), outcome (mutating, r));

    expect (tr.state.phase).toEqual (
      {kind: "closing", live: [], disconnect: null, after: {kind: "quit"}});
    expect (tr.effects).toEqual ([{kind: "quit"}]);
  });

  test ("a failed installation is a failed handover", () =>
  {
    const s  = make_state ({kind: "installing_xi", op: mutating});
    const tr = step (s, outcome (mutating, {
      operation: "install_xi",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({kind: "handover_failed", failure});
  });
});

describe ("downloading", () =>
{
  const again: retry = {
    kind:         "download",
    installation,
    access:       {kind: "session", session: ss},
  };

  test ("pause asks the download to stop, and waits for it", () =>
  {
    const s  = make_state (downloading);
    const tr = ask (s, {kind: "pause"});

    expect (tr.state.phase).toEqual ({...downloading, kind: "pausing"});
    expect (tr.effects).toEqual ([{kind: "cancel", op: download}]);
  });

  test ("a download that stopped is paused, and resume starts it again", () =>
  {
    const s  = make_state ({...downloading, kind: "pausing"});
    const tr = step (s, outcome (download, {
      operation: "download",
      outcome:   {kind: "cancelled"},
    }));

    expect (tr.state.phase).toEqual (
      {kind: "paused", session: ss, installation, progress: null});

    const tr2 = ask (tr.state, {kind: "resume"});

    expect (tr2.state.phase).toEqual ({...downloading, op: next});
    expect (tr2.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "download", input: {installation, session: ss}},
    }]);
  });

  test ("resume keeps showing where the pause left the download", () =>
  {
    const progress: download_progress = {step:  "fetching",
                                         phase: "depots",
                                         done:  5,
                                         total: 9};
    const s  = make_state ({kind:         "paused",
                            session:      ss,
                            installation,
                            progress});
    const tr = ask (s, {kind: "resume"});

    expect (tr.state.phase).toEqual ({...downloading, op: next, progress});
  });

  test ("a download that finished before it stopped goes on", () =>
  {
    const s  = make_state ({...downloading, kind: "pausing"});
    const tr = step (s, outcome (download, {
      operation: "download",
      outcome:   {kind: "done", value: {kind: "done", installation}},
    }));

    expect (tr.state.phase).toEqual (
      {kind: "finishing", op: next, installation});
  });

  test ("a download can't be cancelled by anything but pausing", () =>
  {
    expect (() => step (make_state (downloading), outcome (download, {
      operation: "download",
      outcome:   {kind: "cancelled"},
    }))).toThrow (contract_error);
  });

  test ("a finished download makes the shortcuts", () =>
  {
    const tr = step (make_state (downloading), outcome (download, {
      operation: "download",
      outcome:   {kind: "done", value: {kind: "done", installation}},
    }));

    expect (tr.state.phase).toEqual (
      {kind: "finishing", op: next, installation});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "finish", installation},
    }]);
  });

  test ("a throttled download retries with its session after the time", () =>
  {
    const tr = step (make_state (downloading), outcome (download, {
      operation: "download",
      outcome:   {kind:  "done",
                  value: {kind: "rate_limited", retry_at_ms: 5000}},
    }));

    expect (tr.state.phase).toEqual ({kind:            "rate_limited",
                                      retry:           again,
                                      retry_at_ms:     5000,
                                      retry_available: false});
    expect (tr.effects).toEqual ([{kind: "schedule", at_ms: 5000}]);

    expect (ask (tr.state, {kind: "retry"}).state).toBe (tr.state);

    const s   = step (tr.state, {kind: "tick", at_ms: 5000}).state;
    const tr2 = ask (s, {kind: "retry"});

    expect (tr2.state.phase).toEqual ({...downloading, op: next});
  });

  test ("no space says how much, and retry downloads again", () =>
  {
    const tr = step (make_state (downloading), outcome (download, {
      operation: "download",
      outcome:   {kind:  "done",
                  value: {kind:          "no_space",
                          location:      "/games",
                          free_size:     10,
                          required_size: 20}},
    }));

    expect (tr.state.phase).toEqual ({kind:          "no_space",
                                      retry:         again,
                                      location:      "/games",
                                      free_size:     10,
                                      required_size: 20});

    expect (ask (tr.state, {kind: "change_location"}).state).toBe (tr.state);
    expect (ask (tr.state, {kind: "retry"}).state.phase).toEqual (
      {...downloading, op: next});
  });

  test ("a failed download can be retried", () =>
  {
    const tr = step (make_state (downloading), outcome (download, {
      operation: "download",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({kind: "failed", failure, retry: again});
    expect (ask (tr.state, {kind: "retry"}).state.phase).toEqual (
      {...downloading, op: next});
  });

  test ("closing while paused disconnects the session, then quits", () =>
  {
    const s  = make_state (
      {kind: "paused", session: ss, installation, progress: null});
    const tr = step (s, {kind: "close"});
    const op = make_op_id<"mutating"> (next);

    expect (tr.state.phase).toEqual (
      {kind: "closing", live: [op], disconnect: null, after: {kind: "quit"}});
    expect (tr.effects).toEqual (
      [{kind: "start", op, request: {operation: "disconnect", session: ss}}]);

    const tr2 = step (tr.state, outcome (op, {
      operation: "disconnect",
      outcome:   {kind: "done", value: null},
    }));

    expect (tr2.effects).toEqual ([{kind: "quit"}]);
  });

  test ("closing while downloading disconnects once it has stopped", () =>
  {
    const tr = step (make_state (downloading), {kind: "close"});

    expect (tr.state.phase).toEqual (
      {kind:       "closing",
       live:       [download],
       disconnect: ss,
       after:      {kind: "quit"}});
    expect (tr.effects).toEqual ([{kind: "cancel", op: download}]);

    const tr2 = step (tr.state, outcome (download, {
      operation: "download",
      outcome:   {kind: "cancelled"},
    }));

    expect (tr2.state.phase).toEqual ({
      kind:       "closing",
      live:       [make_op_id<"mutating"> (next)],
      disconnect: null,
      after:      {kind: "quit"},
    });
    expect (tr2.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "disconnect", session: ss},
    }]);
  });
});

describe ("finishing and checking", () =>
{
  test ("a finished installation is ready, with its history and check", () =>
  {
    const s  = make_state ({kind: "finishing", op: mutating, installation});
    const tr = step (s, outcome (mutating, {
      operation: "finish",
      outcome:   {kind: "done", value: installed},
    }));

    expect (tr.state.phase).toEqual ({
      kind:            "ready",
      installation:    installed,
      installed:       make_release_id (0),
      history:         {kind: "loading", op: next},
      missing:         {status: "unknown", op: next + 1},
      steam_installed: false,
    });
    expect (tr.effects).toEqual ([
      {kind:    "start",
       op:      next,
       request: {operation: "fetch_history", channel: "stable"}},
      {kind:    "start",
       op:      next + 1,
       request: {operation: "find_missing",
                 choice:    installed.shortcuts.wanted}},
    ]);
    expect (tr.state.counters.next_choice).toBe (1);
  });

  test ("a recovered commit is verified", () =>
  {
    const s  = make_state ({kind:         "recovering",
                            op:           mutating,
                            installation: installed});
    const tr = step (s, outcome (mutating, {
      operation: "recover",
      outcome:   {kind: "done", value: installed},
    }));

    expect (tr.state.phase).toEqual (
      {kind: "verifying", op: next, installation: installed});
  });

  test ("a failed check can be retried", () =>
  {
    const s  = make_state ({kind:         "verifying",
                            op:           mutating,
                            installation: installed});
    const tr = step (s, outcome (mutating, {
      operation: "verify",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({
      kind:  "failed",
      failure,
      retry: {kind: "verify", installation: installed},
    });
    expect (ask (tr.state, {kind: "retry"}).state.phase).toEqual (
      {kind: "verifying", op: next, installation: installed});
  });

  test ("an outcome of the wrong operation is a contract violation", () =>
  {
    const s = make_state ({kind: "finishing", op: mutating, installation});

    expect (() => step (s, outcome (mutating, {
      operation: "verify",
      outcome:   {kind:  "done",
                  value: {kind: "verified", installation: installed}},
    }))).toThrow (contract_error);
  });
});

describe ("repairing", () =>
{
  const verifying: Extract<phase, {kind: "verifying"}> =
    {kind: "verifying", op: mutating, installation: installed};

  const progress: download_progress = {step:  "fetching",
                                       phase: "iw4x",
                                       done:  1,
                                       total: 4};

  const repairing: Extract<phase, {kind: "repairing"}> =
    {...verifying, kind: "repairing", progress};

  function
  verified (p: phase): transition
  {
    return step (make_state (p), outcome (mutating, {
      operation: "verify",
      outcome:   {kind:  "done",
                  value: {kind: "verified", installation: installed}},
    }));
  }

  test ("a check with nothing to download stays on the checking page", () =>
  {
    const s  = make_state (verifying);
    const tr = step (s, {kind:     "progress",
                         op:       mutating,
                         progress: {step:  "fetching",
                                    phase: "iw4x",
                                    done:  0,
                                    total: 0}});

    expect (tr.state).toBe (s);
  });

  test ("a check with something to download is a repair", () =>
  {
    const tr = step (make_state (verifying),
                     {kind: "progress", op: mutating, progress});

    expect (tr.state.phase).toEqual (repairing);
    expect (tr.effects).toEqual ([]);
  });

  test ("a repair's progress moves its bar", () =>
  {
    const more: download_progress = {step:  "fetching",
                                     phase: "iw4x",
                                     done:  3,
                                     total: 4};
    const tr   = step (make_state (repairing),
                       {kind: "progress", op: mutating, progress: more});

    expect (tr.state.phase).toEqual ({...repairing, progress: more});
  });

  test.each ([
    "verifying", "repairing", "repair_pausing",
  ] as const) ("a check done in %s is ready", (k) =>
  {
    const p: phase = k === "verifying" ? verifying : {...repairing, kind: k};

    expect (verified (p).state.phase.kind).toBe ("ready");
  });

  test ("pausing a repair cancels the check", () =>
  {
    const tr = ask (make_state (repairing), {kind: "pause"});

    expect (tr.state.phase).toEqual ({...repairing, kind: "repair_pausing"});
    expect (tr.effects).toEqual ([{kind: "cancel", op: mutating}]);
  });

  test ("a cancelled check pauses the repair, resuming checks again", () =>
  {
    const tr = step (make_state ({...repairing, kind: "repair_pausing"}),
                     outcome (mutating, {operation: "verify",
                                         outcome:   {kind: "cancelled"}}));

    expect (tr.state.phase).toEqual (
      {kind: "repair_paused", installation: installed, progress});

    const r = ask (tr.state, {kind: "resume"});

    expect (r.state.phase).toEqual ({...repairing, op: next});
    expect (r.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "verify", installation: installed},
    }]);
  });

  test ("a check cancelled without a pause is a contract violation", () =>
  {
    expect (() => step (make_state (repairing), outcome (mutating, {
      operation: "verify",
      outcome:   {kind: "cancelled"},
    }))).toThrow (contract_error);
  });

  test ("a failed repair can be retried", () =>
  {
    const tr = step (make_state (repairing), outcome (mutating, {
      operation: "verify",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({
      kind:  "failed",
      failure,
      retry: {kind: "verify", installation: installed},
    });
  });

  test ("a missing game signs in with the saved token to download", () =>
  {
    const back = {...installed, phase: "installing" as const};
    const tr   = step (make_state (verifying), outcome (mutating, {
      operation: "verify",
      outcome:   {kind:  "done",
                  value: {kind: "steam", installation: back, account: "user"}},
    }));

    expect (tr.state.phase).toEqual (
      {kind: "restoring", op: next, account: "user", installation: back});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "sign_in", input: {kind: "token"}},
    }]);
  });

  test ("a missing game without a saved token asks to sign in", () =>
  {
    const back = {...installed, phase: "installing" as const};
    const tr   = step (make_state (verifying), outcome (mutating, {
      operation: "verify",
      outcome:   {kind:  "done",
                  value: {kind: "steam", installation: back, account: null}},
    }));

    expect (tr.state.phase).toEqual ({kind:             "sign_in",
                                      account:          null,
                                      previous_failure: null,
                                      resume:           back});
  });
});

describe ("ready", () =>
{
  test ("the installed release keeps its id in the history", () =>
  {
    const s = loaded ();

    expect (phase_of (s, "ready").history).toEqual ({
      kind:     "loaded",
      releases: [{id: make_release_id (1), entry: older_release},
                 {id: make_release_id (0), entry: newer_release}],
    });

    expect (s.counters.next_choice).toBe (2);
    expect (advanced (in_ready (ready), {state: s, effects: []})).toBe (
      true);
  });

  test ("a failed history can be fetched again", () =>
  {
    const tr = step (in_ready (ready), outcome (history_op, {
      operation: "fetch_history",
      outcome:   {kind: "failed", failure},
    }));

    expect (phase_of (tr.state, "ready").history).toEqual (
      {kind: "failed", failure});

    const tr2 = ask (tr.state, {kind: "retry"});

    expect (phase_of (tr2.state, "ready").history).toEqual (
      {kind: "loading", op: next});
    expect (advanced (tr.state, tr2)).toBe (true);
  });

  test ("retry is refused while the history is fine", () =>
  {
    const s = loaded ();

    expect (ask (s, {kind: "retry"}).state).toBe (s);
  });

  test ("the check reports missing shortcuts and Steam", () =>
  {
    const tr = step (in_ready (ready), outcome (missing_op, {
      operation: "find_missing",
      outcome:   {kind:  "done",
                  value: {missing: "some", steam_installed: false}},
    }));

    const p = phase_of (tr.state, "ready");

    expect (p.missing).toEqual ({status: "some", op: null});
    expect (p.steam_installed).toBe (false);
  });

  test ("a failed check is unknown, not none", () =>
  {
    const tr = step (in_ready (ready), outcome (missing_op, {
      operation: "find_missing",
      outcome:   {kind: "failed", failure},
    }));

    expect (phase_of (tr.state, "ready").missing).toEqual (
      {status: "unknown", op: null});
  });

  test ("switching to the installed channel is refused", () =>
  {
    const s = in_ready (ready);

    expect (ask (s, {kind: "switch_channel", channel: "stable"}).state)
      .toBe (s);
  });

  test ("switching to the installed channel while held follows it", () =>
  {
    const held = {
      ...installed,
      target: {...installed.target, hold: older_release},
    };

    const s  = in_ready ({...ready, installation: held});
    const tr = ask (s, {kind: "switch_channel", channel: "stable"});

    expect (phase_of (tr.state, "updating").to).toEqual (
      {channel: "stable", hold: null});
  });

  test ("switching channel updates to its latest release", () =>
  {
    const s  = in_ready (ready);
    const tr = ask (s, {kind: "switch_channel", channel: "nightly"});
    const to = {channel: "nightly", hold: null};

    expect (tr.state.phase).toEqual (
      {kind: "updating", op: next, to, progress: null, ...fields});
    expect (tr.effects).toEqual ([{
      kind:    "start",
      op:      next,
      request: {operation: "update", installation: installed, to},
    }]);
  });

  test ("holding the installed release and an unknown one is refused", () =>
  {
    const s = loaded ();

    for (const release of [make_release_id (0), make_release_id (9)])
      expect (ask (s, {kind: "hold_release", release}).state).toBe (s);
  });

  test ("holding an older release updates to it", () =>
  {
    const s  = loaded ();
    const tr = ask (s, {kind: "hold_release", release: make_release_id (1)});

    expect (phase_of (tr.state, "updating").to).toEqual (
      {channel: "stable", hold: older_release});
  });

  test.each ([
    {what: "the same choice", desktop: true, menu: true, steam: false},
  ]) ("changing to $what is refused", ({desktop, menu, steam}) =>
  {
    const s = in_ready (ready);

    expect (ask (s, {kind: "change_shortcuts", desktop, menu, steam}).state)
      .toBe (s);
  });

  test ("the same choice puts missing shortcuts back", () =>
  {
    const s  = in_ready ({...ready, missing: {status: "some", op: null}});
    const tr = ask (s, {kind:    "change_shortcuts",
                        desktop: true,
                        menu:    true,
                        steam:   false});

    expect (tr.state.phase.kind).toBe ("changing_shortcuts");
  });

  test ("Steam shortcuts without Steam are refused", () =>
  {
    const s = in_ready ({...ready, steam_installed: false});

    expect (ask (s, {kind:    "change_shortcuts",
                     desktop: true,
                     menu:    true,
                     steam:   true}).state).toBe (s);
  });

  test ("changing the shortcuts abandons the check", () =>
  {
    const s  = in_ready (ready);
    const c  = {desktop: false, menu: true, steam: true};
    const tr = ask (s, {kind: "change_shortcuts", ...c});

    expect (tr.state.phase).toEqual ({
      kind:    "changing_shortcuts",
      op:      next,
      choice:  c,
      ...fields,
      missing: {status: "unknown", op: null},
    });
    expect (tr.effects).toEqual ([
      {kind: "abandon", op: missing_op},
      {kind:    "start",
       op:      next,
       request: {operation:    "change_shortcuts",
                 installation: installed,
                 choice:       c}},
    ]);
  });

  test ("a removal closes Xi once it is done", () =>
  {
    const s  = in_ready (ready);
    const tr = ask (s, {kind: "remove_xi", settings: true});

    expect (tr.state.phase).toEqual (
      {kind: "removing", op: next, settings: true, ...fields});

    const tr2 = step (tr.state, outcome (make_op_id<"mutating"> (next), {
      operation: "remove",
      outcome:   {kind: "done", value: null},
    }));

    expect (tr2.state.phase).toEqual (
      {kind: "closing", live: [], disconnect: null, after: {kind: "quit"}});
    expect (tr2.effects).toEqual ([
      {kind: "abandon", op: history_op},
      {kind: "abandon", op: missing_op},
      {kind: "quit"},
    ]);
  });

  test ("restart closes Xi to apply its update", () =>
  {
    const tr = ask (in_ready (ready), {kind: "restart_xi"});

    expect (tr.state.phase).toEqual (
      {kind:       "closing",
       live:       [],
       disconnect: null,
       after:      {kind: "restart"}});
    expect (tr.effects).toEqual ([
      {kind: "abandon", op: history_op},
      {kind: "abandon", op: missing_op},
      {kind: "quit"},
    ]);
  });

  test ("restart is refused while Xi removes itself", () =>
  {
    const tr = ask (in_ready (ready), {kind: "remove_xi", settings: true});

    expect (ask (tr.state, {kind: "restart_xi"}).state).toBe (tr.state);
  });

  test ("play closes Xi to start the iw4x client", () =>
  {
    const tr = ask (in_ready (ready), {kind: "play"});

    expect (tr.state.phase).toEqual (
      {kind:       "closing",
       live:       [],
       disconnect: null,
       after:      {kind: "play", client: "iw4x"}});
    expect (tr.effects).toEqual ([
      {kind: "abandon", op: history_op},
      {kind: "abandon", op: missing_op},
      {kind: "quit"},
    ]);
  });

  test ("a close after play still plays", () =>
  {
    const tr = ask (in_ready (ready), {kind: "play"});

    expect (ask (tr.state, {kind: "request_close"}).state).toBe (tr.state);
  });

  test ("play is refused during an update", () =>
  {
    const s = in_ready ({kind:     "updating",
                         op:       mutating,
                         to:       {channel: "nightly", hold: null},
                         progress: null,
                         ...fields});

    expect (ask (s, {kind: "play"}).state).toBe (s);
  });

  test ("the history goes on while an operation runs", () =>
  {
    const s  = in_ready ({kind:     "updating",
                          op:       mutating,
                          to:       {channel: "nightly", hold: null},
                          progress: null,
                          ...fields});
    const tr = step (s, outcome (history_op, {
      operation: "fetch_history",
      outcome:   {kind: "done", value: stable_history},
    }));

    expect (phase_of (tr.state, "updating").history.kind).toBe ("loaded");
  });

  test ("a finished update enters ready again", () =>
  {
    const moved: core_installation = {
      ...installed,
      target: {...target, channel: "nightly"},
    };
    const s     = in_ready ({kind:     "updating",
                             op:       mutating,
                             to:       {channel: "nightly", hold: null},
                             progress: null,
                             ...fields});
    const tr    = step (s, outcome (mutating, {
      operation: "update",
      outcome:   {kind: "done", value: moved},
    }));

    const p = phase_of (tr.state, "ready");

    expect (p.installation).toEqual (moved);
    expect (p.history).toEqual ({kind: "loading", op: next});
    expect (tr.effects).toEqual ([
      {kind: "abandon", op: history_op},
      {kind: "abandon", op: missing_op},
      {kind:    "start",
       op:      next,
       request: {operation: "fetch_history", channel: "nightly"}},
      {kind:    "start",
       op:      next + 1,
       request: {operation: "find_missing",
                 choice:    installed.shortcuts.wanted}},
    ]);
  });

  test ("a failed update is retried from a new ready", () =>
  {
    const to: resolve_input = {channel: "nightly", hold: null};
    const s  = in_ready ({kind:     "updating",
                          op:       mutating,
                          to,
                          progress: null,
                          ...fields});
    const tr = step (s, outcome (mutating, {
      operation: "update",
      outcome:   {kind: "failed", failure},
    }));

    expect (tr.state.phase).toEqual ({
      kind:  "failed",
      failure,
      retry: {kind: "update", installation: installed, to},
    });

    const tr2 = ask (tr.state, {kind: "retry"});
    const p   = phase_of (tr2.state, "updating");

    expect (p.op).toBe (next + 2);
    expect (p.history).toEqual ({kind: "loading", op: next});
    expect (p.missing).toEqual ({status: "unknown", op: next + 1});
  });

  test ("a retried change of the shortcuts starts no check", () =>
  {
    const c  = {desktop: false, menu: true, steam: false};
    const s  = in_ready ({
      kind:  "failed",
      failure,
      retry: {kind: "change_shortcuts", installation: installed, choice: c},
    });
    const tr = ask (s, {kind: "retry"});

    expect (tr.state.phase).toEqual ({
      kind:            "changing_shortcuts",
      op:              next + 1,
      choice:          c,
      installation:    installed,
      installed:       make_release_id (1),
      history:         {kind: "loading", op: next},
      missing:         {status: "unknown", op: null},
      steam_installed: false,
    });
    expect (tr.effects.map ((fx) => fx.kind)).toEqual (["start", "start"]);
  });

  test ("closing abandons the history and the check", () =>
  {
    expect (step (in_ready (ready), {kind: "close"}).effects).toEqual ([
      {kind: "abandon", op: history_op},
      {kind: "abandon", op: missing_op},
      {kind: "quit"},
    ]);
  });

  test ("closing while updating waits for the update", () =>
  {
    const s  = in_ready ({kind:     "updating",
                          op:       mutating,
                          to:       {channel: "nightly", hold: null},
                          progress: null,
                          ...fields});
    const tr = step (s, {kind: "close"});

    expect (tr.state.phase).toEqual (
      {kind:       "closing",
       live:       [mutating],
       disconnect: null,
       after:      {kind: "quit"}});
    expect (tr.effects).toEqual ([
      {kind: "abandon", op: history_op},
      {kind: "abandon", op: missing_op},
      {kind: "cancel", op: mutating},
    ]);
  });
});

describe ("damaged", () =>
{
  test ("start_over is a first run, with the saved account", () =>
  {
    const tr = ask (make_state ({kind: "damaged", kept: "/x", saved: "user"}),
                    {kind: "start_over"});

    expect (tr.state.phase).toEqual ({kind: "welcome", saved: "user"});
    expect (tr.effects).toEqual ([]);
  });

  test ("refuses anything else", () =>
  {
    const s = make_state ({kind: "damaged", kept: "/x", saved: null});

    expect (ask (s, {kind: "begin"}).state).toBe (s);
  });
});
