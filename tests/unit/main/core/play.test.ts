import {
  describe,
  expect,
  test,
} from "vitest";

import {
  contract_error,
} from "../../../../xi/shared/contract-error";

import {
  make_generation,
} from "../../../../xi/shared/message";

import {
  make_op_id,
} from "../../../../xi/main/core/contract";

import {
  play_boot,
  play_machine,
  play_present,
  play_step,
} from "../../../../xi/main/core/play";

import {
  failure,
  installed,
  older_release,
  target,
} from "./fixtures";

import type {
  installation,
  load_value,
  op_id,
} from "../../../../xi/main/core/contract";

import type {
  event,
  result,
} from "../../../../xi/main/core/event";

import type {
  play_phase,
  play_state,
  play_transition,
} from "../../../../xi/main/core/play";

// Play mode's transitions, one by one, from states with the next operation
// at 10.
//

const next = 10;

function
make_play (p: play_phase): play_state
{
  return {counters: {next_op:     next,
                     generation:  make_generation (5),
                     next_choice: 0},
          client:   "iw4x",
          phase:    p};
}

function
outcome (op: op_id, r: result): event
{
  return {kind: "outcome", op, result: r};
}

function
intent (s: play_state, kind: "retry" | "play_anyway" | "request_close")
  : event
{
  return {kind:       "intent",
          generation: s.counters.generation,
          intent:     {kind}};
}

function
loaded (i: installation | null, journal = false): load_value
{
  return {record:  {kind: "loaded", record: {version: 2, installation: i}},
          token:   null,
          journal};
}

const load = make_op_id<"disposable"> (1);
const op   = make_op_id<"mutating"> (2);
const dop  = make_op_id<"disposable"> (2);
const id   = make_op_id<"mutating"> (next);
const did  = make_op_id<"disposable"> (next);

// The target of r5509, the release before the installed one.
//
const moved = {
  ...target,
  version: "r5509",
  builds:  target.builds.map ((b) => ({...b, build: older_release.build})),
};

function
phase_of (t: play_transition): play_phase
{
  return t.state.phase;
}

test ("play mode starts by loading the record", () =>
{
  const t = play_boot ("iw4x_mm");

  expect (t.state.client).toBe ("iw4x_mm");
  expect (t.state.phase).toEqual ({kind: "play_loading",
                                   op:   make_op_id (0)});
  expect (t.effects).toEqual ([{kind:    "start",
                                op:      make_op_id (0),
                                request: {operation: "load"}}]);
  expect (play_present (t.state)).toEqual ({kind:   "play_checking",
                                            client: "iw4x_mm"});
});

describe ("the load", () =>
{
  const s = make_play ({kind: "play_loading", op: load});

  test ("of an installation ready to play checks its channel", () =>
  {
    const t = play_step (s, outcome (load, {
      operation: "load",
      outcome:   {kind: "done", value: loaded (installed)},
    }));

    expect (phase_of (t)).toEqual ({kind:         "play_checking",
                                    installation: installed,
                                    op:           did});
    expect (t.effects).toEqual ([{
      kind:    "start",
      op:      did,
      request: {operation: "resolve",
                input:     {channel: "stable", hold: null}},
    }]);
  });

  test.each ([
    ["no installation",       loaded (null)],
    ["an unfinished one",     loaded ({...installed, phase: "installing"})],
    ["an interrupted commit", loaded (installed, true)],
    ["shortcuts to make",     loaded ({...installed,
                                       shortcuts: {...installed.shortcuts,
                                                   pending: true}})],
    ["a newer record",        {record: {kind: "newer"}, token: null,
                               journal: false}],
  ] as const) ("of %s goes to onboarding, which quits", (_, v) =>
  {
    const t = play_step (s, outcome (load, {
      operation: "load",
      outcome:   {kind: "done", value: v},
    }));

    expect (phase_of (t)).toEqual ({kind: "onboarding"});
    expect (t.effects).toEqual ([{kind: "quit"}]);
    expect (play_present (t.state)).toBeNull ();
  });

  test ("that failed goes to onboarding, which reports it", () =>
  {
    const t = play_step (s, outcome (load, {
      operation: "load",
      outcome:   {kind: "failed", failure},
    }));

    expect (phase_of (t)).toEqual ({kind: "onboarding"});
  });
});

describe ("the check", () =>
{
  const s = make_play ({kind:         "play_checking",
                        installation: installed,
                        op:           dop});

  test ("of the installed target starts the client", () =>
  {
    const t = play_step (s, outcome (dop, {
      operation: "resolve",
      outcome:   {kind: "done", value: {target, size: 0}},
    }));

    expect (phase_of (t)).toEqual ({kind:         "launching",
                                    installation: installed,
                                    op:           id});
    expect (t.effects).toEqual ([{
      kind:    "start",
      op:      id,
      request: {operation: "launch", installation: installed,
                client:    "iw4x"},
    }]);
  });

  test ("of a target that moved updates", () =>
  {
    const t = play_step (s, outcome (dop, {
      operation: "resolve",
      outcome:   {kind: "done", value: {target: moved, size: 0}},
    }));

    expect (phase_of (t)).toEqual ({kind:         "play_updating",
                                    installation: installed,
                                    op:           id,
                                    progress:     null});
    expect (t.effects).toEqual ([{
      kind:    "start",
      op:      id,
      request: {operation:    "update",
                installation: installed,
                to:           {channel: "stable", hold: null}},
    }]);
  });

  test ("that failed offers play_anyway", () =>
  {
    const t = play_step (s, outcome (dop, {
      operation: "resolve",
      outcome:   {kind: "failed", failure},
    }));

    expect (phase_of (t)).toEqual ({kind:         "play_failed",
                                    installation: installed,
                                    failure,
                                    retry:        "check",
                                    play_anyway:  true,
                                    load:         null});
    expect (play_present (t.state)).toEqual ({kind:        "play_failed",
                                              client:      "iw4x",
                                              failure,
                                              play_anyway: true});
  });

  test ("of another operation is dropped", () =>
  {
    const t = play_step (s, outcome (load, {
      operation: "load",
      outcome:   {kind: "done", value: loaded (installed)},
    }));

    expect (t.state).toBe (s);
  });
});

describe ("the update", () =>
{
  const s = make_play ({kind:         "play_updating",
                        installation: installed,
                        op,
                        progress:     null});

  test ("shows its progress", () =>
  {
    const t = play_step (s, {kind:     "progress",
                             op,
                             progress: {phase: "iw4x", done: 1, total: 4}});

    expect (play_present (t.state)).toEqual ({kind:     "play_updating",
                                              client:   "iw4x",
                                              progress: {done: 1, total: 4}});
  });

  test ("starts the updated client", () =>
  {
    const updated = {...installed, target: moved, installed: moved};
    const t = play_step (s, outcome (op, {
      operation: "update",
      outcome:   {kind: "done", value: updated},
    }));

    expect (phase_of (t)).toEqual ({kind:         "launching",
                                    installation: updated,
                                    op:           id});
  });

  test ("that failed loads the record before offering play_anyway", () =>
  {
    const t = play_step (s, outcome (op, {
      operation: "update",
      outcome:   {kind: "failed", failure},
    }));

    expect (phase_of (t)).toEqual ({kind:         "play_failed",
                                    installation: installed,
                                    failure,
                                    retry:        "update",
                                    play_anyway:  false,
                                    load:         did});
    expect (t.effects).toEqual ([{kind:    "start",
                                  op:      did,
                                  request: {operation: "load"}}]);
  });

  test ("can't be cancelled but by closing", () =>
  {
    expect (() => play_step (s, outcome (op, {
      operation: "update",
      outcome:   {kind: "cancelled"},
    }))).toThrow (contract_error);
  });
});

describe ("after a failed update, the load", () =>
{
  const s = make_play ({kind:         "play_failed",
                        installation: installed,
                        failure,
                        retry:        "update",
                        play_anyway:  false,
                        load:         dop});

  test ("finding the installed target untouched offers play_anyway", () =>
  {
    const t = play_step (s, outcome (dop, {
      operation: "load",
      outcome:   {kind: "done", value: loaded (installed)},
    }));

    expect (phase_of (t)).toEqual ({...s.phase, play_anyway: true,
                                    load: null});
    expect (t.state.counters.generation)
      .not.toBe (s.counters.generation);
  });

  test.each ([
    ["an interrupted commit", loaded (installed, true)],
    ["another target",        loaded ({...installed, installed: moved})],
  ] as const) ("finding %s doesn't", (_, v) =>
  {
    const t = play_step (s, outcome (dop, {
      operation: "load",
      outcome:   {kind: "done", value: v},
    }));

    expect (phase_of (t)).toEqual ({...s.phase, load: null});
  });

  test ("that failed doesn't", () =>
  {
    const t = play_step (s, outcome (dop, {
      operation: "load",
      outcome:   {kind: "failed", failure},
    }));

    expect (phase_of (t)).toEqual ({...s.phase, load: null});
  });
});

describe ("a failure", () =>
{
  const failed = (retry: "check" | "update" | "launch",
                  play_anyway: boolean,
                  l: op_id<"disposable"> | null = null): play_state =>
    make_play ({kind:         "play_failed",
                installation: installed,
                failure,
                retry,
                play_anyway,
                load:         l});

  test.each ([
    ["check",  "resolve"],
    ["update", "update"],
    ["launch", "launch"],
  ] as const) ("retries the %s", (r, operation) =>
  {
    const s = failed (r, false);
    const t = play_step (s, intent (s, "retry"));

    expect (t.effects).toMatchObject ([{kind:    "start",
                                        request: {operation}}]);
  });

  test ("retrying leaves the load behind", () =>
  {
    const s = failed ("update", false, dop);
    const t = play_step (s, intent (s, "retry"));

    expect (t.effects[0]).toEqual ({kind: "abandon", op: dop});
  });

  test ("plays anyway when offered", () =>
  {
    const s = failed ("check", true);
    const t = play_step (s, intent (s, "play_anyway"));

    expect (phase_of (t)).toEqual ({kind:         "launching",
                                    installation: installed,
                                    op:           id});
  });

  test ("refuses play_anyway when not offered", () =>
  {
    const s = failed ("launch", false);

    expect (play_step (s, intent (s, "play_anyway")).state).toBe (s);
  });

  test ("refuses an intent from a view gone stale", () =>
  {
    const s = failed ("check", true);
    const t = play_step (s, {kind:       "intent",
                             generation: make_generation (
                               s.counters.generation - 1),
                             intent:     {kind: "retry"}});

    expect (t.state).toBe (s);
  });
});

describe ("the launch", () =>
{
  const s = make_play ({kind: "launching", installation: installed, op});

  test ("quits once the client has started", () =>
  {
    const t = play_step (s, outcome (op, {
      operation: "launch",
      outcome:   {kind: "done", value: null},
    }));

    expect (phase_of (t)).toEqual ({kind: "play_closing", live: []});
    expect (t.effects).toEqual ([{kind: "quit"}]);
  });

  test ("that failed offers only retry", () =>
  {
    const t = play_step (s, outcome (op, {
      operation: "launch",
      outcome:   {kind: "failed", failure},
    }));

    expect (phase_of (t)).toMatchObject ({kind:        "play_failed",
                                          retry:       "launch",
                                          play_anyway: false});
  });
});

describe ("closing", () =>
{
  test ("abandons the check and quits", () =>
  {
    const s = make_play ({kind:         "play_checking",
                          installation: installed,
                          op:           dop});
    const t = play_step (s, {kind: "close"});

    expect (phase_of (t)).toEqual ({kind: "play_closing", live: []});
    expect (t.effects).toEqual ([{kind: "abandon", op: dop},
                                 {kind: "quit"}]);
  });

  test ("waits for the update, and never starts the client", () =>
  {
    const s = make_play ({kind:         "play_updating",
                          installation: installed,
                          op,
                          progress:     null});
    const c = play_step (s, intent (s, "request_close"));

    expect (phase_of (c)).toEqual ({kind: "play_closing", live: [op]});
    expect (c.effects).toEqual ([{kind: "cancel", op}]);

    const t = play_step (c.state, outcome (op, {
      operation: "update",
      outcome:   {kind: "done", value: installed},
    }));

    expect (phase_of (t)).toEqual ({kind: "play_closing", live: []});
    expect (t.effects).toEqual ([{kind: "quit"}]);
  });

  test ("refuses every intent", () =>
  {
    const s = make_play ({kind: "play_closing", live: [op]});

    expect (play_step (s, intent (s, "retry")).state).toBe (s);
  });
});

test ("a second start focuses the window", () =>
{
  const s = make_play ({kind: "play_loading", op: load});

  expect (play_step (s, {kind: "second_instance", client: "iw4x"}))
    .toEqual ({state: s, effects: [{kind: "focus"}]});
});

test ("Steam's events can't reach play mode", () =>
{
  const s = make_play ({kind: "play_loading", op: load});

  expect (() => play_step (s, {kind: "tick", at_ms: 0}))
    .toThrow (contract_error);
});

test ("a contract violation shows as play mode's failure", () =>
{
  const s = make_play ({kind: "play_loading", op: load});

  expect (play_machine.fault (s)).toEqual ({
    kind:        "play_failed",
    client:      "iw4x",
    failure:     {code: "XI-0001", class: "other"},
    play_anyway: false,
  });
});
