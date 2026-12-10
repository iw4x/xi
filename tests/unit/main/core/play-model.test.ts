import fc from "fast-check";

import {
  expect,
  test,
} from "vitest";

import {
  make_generation,
} from "../../../../xi/shared/message";

import {
  operation_classes,
} from "../../../../xi/main/core/effect";

import {
  play_boot,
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
  operation_class,
  outcome,
} from "../../../../xi/main/core/contract";

import type {
  operation_name,
} from "../../../../xi/main/core/effect";

import type {
  event,
  result,
} from "../../../../xi/main/core/event";

import type {
  play_phase,
  play_state,
} from "../../../../xi/main/core/play";

// The model-based test of play mode: random interleavings of outcomes,
// progress, intents and close, with the invariants checked after every
// step. As in the main machine's, the test plays the runtime's part: it
// keeps the operations that the effects start, delivers an outcome only for
// one of them, and cancelled only for one that was asked to stop.
//

interface live_op
{
  readonly operation: operation_name;
  readonly class:     operation_class;
  stopping:           boolean;
}

interface world
{
  s:             play_state;
  readonly live: Map<op_id, live_op>;
  quit:          boolean;
  closing:       boolean;    // Close was asked for.
}

type command =
  | {readonly kind: "settle"; readonly pick: number; readonly choice: number}
  | {readonly kind:   "intent";
     readonly stale:  boolean;
     readonly choice: number}
  | {readonly kind: "progress"; readonly pick: number}
  | {readonly kind: "close"}
  | {readonly kind: "second_instance"};

const command_arb: fc.Arbitrary<command> = fc.oneof (
  {weight: 30, arbitrary: fc.record ({kind:   fc.constant ("settle"),
                                      pick:   fc.nat (),
                                      choice: fc.nat ()})},
  {weight: 15, arbitrary: fc.record ({kind:   fc.constant ("intent"),
                                      stale:  fc.boolean (),
                                      choice: fc.nat ()})},
  {weight: 5,  arbitrary: fc.record ({kind: fc.constant ("progress"),
                                      pick: fc.nat ()})},
  {weight: 1,  arbitrary: fc.record ({kind: fc.constant ("close")})},
  {weight: 1,  arbitrary: fc.record ({kind: fc.constant ("second_instance")})}
);

const moved = {
  ...target,
  builds: target.builds.map ((b) => ({...b, build: older_release.build})),
};

function
loaded (i: installation | null, journal: boolean): load_value
{
  return {record:  {kind: "loaded", record: {version: 2, installation: i}},
          token:   null,
          journal};
}

// Return the outcome of the kind, with the value when done.
//
function
outcome_of<t> (k: "done" | "failed" | "cancelled",
               value: t): outcome<t, typeof failure>
{
  switch (k)
  {
    case "done":      return {kind: "done", value};
    case "failed":    return {kind: "failed", failure};
    case "cancelled": return {kind: "cancelled"};
  }
}

// Return a result that an operation of the name could report, the kind and
// the value picked by c.
//
function
make_result (operation: operation_name, stopping: boolean, c: number): result
{
  const kinds: readonly ("done" | "failed" | "cancelled")[] =
    stopping ? ["cancelled", "done", "failed"] : ["done", "failed", "done"];

  const k = kinds[c % 3] ?? "done";
  const v = Math.floor (c / 3);

  const done_or = <t> (value: t): outcome<t, typeof failure> =>
    outcome_of (k, value);

  switch (operation)
  {
    case "load":
      return {operation, outcome: done_or (
        [loaded (installed, false),
         loaded (installed, true),
         loaded (null, false),
         loaded ({...installed, installed: moved}, false)][v % 4] ??
        loaded (installed, false))};

    case "resolve":
      return {operation, outcome: done_or (
        {target: v % 2 === 0 ? target : moved, size: 0})};

    case "update":
      return {operation, outcome: done_or (
        {...installed, target: moved, installed: moved})};

    case "launch":
      return {operation, outcome: done_or (null)};

    default:
      throw new Error (`play mode doesn't start ${operation}`);
  }
}

// Return the operations that the phase names.
//
function
owned (p: play_phase): readonly op_id[]
{
  switch (p.kind)
  {
    case "play_loading":
    case "play_checking":
    case "play_updating":
    case "launching":     return [p.op];
    case "play_failed":   return p.load === null ? [] : [p.load];
    case "play_closing":  return p.live;
    case "onboarding":    return [];
  }
}

function
make_event (w: world, cmd: command): event | null
{
  const ops = [...w.live.keys ()];

  switch (cmd.kind)
  {
    case "settle":
    {
      const op = ops[cmd.pick % Math.max (ops.length, 1)];
      const o  = op === undefined ? undefined : w.live.get (op);

      if (op === undefined || o === undefined)
        return null;

      return {kind:   "outcome",
              op,
              result: make_result (o.operation, o.stopping, cmd.choice)};
    }
    case "intent":
    {
      const kinds = ["retry", "play_anyway", "request_close"] as const;
      const g     = w.s.counters.generation;

      return {kind:       "intent",
              generation: cmd.stale ? make_generation (g - 1) : g,
              intent:     {kind: kinds[cmd.choice % 3] ?? "retry"}};
    }
    case "progress":
    {
      const op = ops[cmd.pick % Math.max (ops.length, 1)];

      return op === undefined
        ? null
        : {kind:     "progress",
           op,
           progress: {phase: "iw4x", done: 1, total: 2}};
    }
    case "close":
      return {kind: "close"};

    case "second_instance":
      return {kind: "second_instance", client: null};
  }
}

// Carry out a step and check the invariants.
//
function
advance_world (w: world, e: event): void
{
  const before = w.s;
  const t      = play_step (before, e);
  const after  = t.state;

  if (e.kind === "outcome")
    w.live.delete (e.op);

  if (e.kind === "close" ||
      (e.kind === "intent" && e.intent.kind === "request_close" &&
       after.phase.kind === "play_closing"))
    w.closing = true;

  for (const fx of t.effects)
  {
    switch (fx.kind)
    {
      case "start":
      {
        // Nothing starts once closing, the client least of all.
        //
        expect (after.phase.kind).not.toBe ("play_closing");
        expect (w.closing).toBe (false);

        // The new phase owns what it starts.
        //
        expect (owned (after.phase)).toContain (fx.op);

        w.live.set (fx.op, {operation: fx.request.operation,
                            class:     operation_classes[fx.request.operation],
                            stopping:  false});
        break;
      }
      case "cancel":
      {
        const o = w.live.get (fx.op);

        expect (o?.class).toBe ("mutating");

        if (o !== undefined)
          o.stopping = true;

        break;
      }
      case "abandon":
      {
        expect (w.live.get (fx.op)?.class).toBe ("disposable");
        w.live.delete (fx.op);
        break;
      }
      case "quit":
        w.quit = true;
        break;

      default:
        break;
    }
  }

  // At most one mutating operation is live, and the state owns it.
  //
  const mutating = [...w.live].filter (([, o]) => o.class === "mutating");

  expect (mutating.length).toBeLessThanOrEqual (1);

  for (const [op] of mutating)
    expect (owned (after.phase)).toContain (op);

  // Quit only once nothing that can't be left behind is live.
  //
  if (w.quit)
    expect (mutating).toEqual ([]);

  // Every state but onboarding has a view, and it names the client.
  //
  const v = play_present (after);

  if (after.phase.kind !== "onboarding")
    expect (v).toMatchObject ({client: "iw4x"});

  w.s = after;
}

function
run_commands (cmds: readonly command[]): Set<string>
{
  const t = play_boot ("iw4x");
  const w: world = {s: t.state, live: new Map (), quit: false, closing: false};

  for (const fx of t.effects)
    if (fx.kind === "start")
      w.live.set (fx.op, {operation: fx.request.operation,
                          class:     operation_classes[fx.request.operation],
                          stopping:  false});

  const reached = new Set<string> ([w.s.phase.kind]);

  for (const cmd of cmds)
  {
    if (w.quit)
      break;

    const e = make_event (w, cmd);

    if (e !== null)
      advance_world (w, e);

    reached.add (w.s.phase.kind);
  }

  return reached;
}

test ("play mode's invariants hold over random interleavings", () =>
{
  fc.assert (fc.property (fc.array (command_arb, {minLength: 20,
                                                  maxLength: 200}),
                          (cmds) => {run_commands (cmds);}),
             {numRuns: 1000});
});

test ("random interleavings reach every play phase", () =>
{
  const reached = new Set<string> ();
  const runs    = fc.sample (fc.array (command_arb, {minLength: 20,
                                                     maxLength: 200}),
                             {numRuns: 2000, seed: 42});

  for (const cmds of runs)
    for (const k of run_commands (cmds))
      reached.add (k);

  expect ([...reached].sort ()).toEqual ([
    "launching", "onboarding", "play_checking", "play_closing",
    "play_failed", "play_loading", "play_updating",
  ]);
});
