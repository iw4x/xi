import fc from "fast-check";

import {
  expect,
  test,
} from "vitest";

import {
  make_drive_id,
  make_release_id,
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
  operation_classes,
} from "../../../../xi/main/core/effect";

import {
  present,
} from "../../../../xi/main/core/present";

import {
  boot,
  ownership_of,
  step,
} from "../../../../xi/main/core/step";

import {
  failure,
  installation,
  installed,
  stable_history,
  target,
} from "./fixtures";

import type {
  channel,
} from "../../../../xi/shared/intent";

import type {
  sign_in_failure,
} from "../../../../xi/shared/view";

import type {
  download_value,
  internal_failure,
  load_value,
  operation_class,
  outcome,
  plan_value,
  record,
} from "../../../../xi/main/core/contract";

import type {
  operation_name,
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
  boot_mode,
} from "../../../../xi/main/core/step";

// The model-based test of the machine: random interleavings of intents,
// outcomes (stale ones included), progress, Steam's events, ticks and
// close, with the invariants checked after every step.
//
// The test plays the runtime's part. It keeps the table of live operations
// that the effects start, and delivers an outcome only for an operation in
// that table (abandoned ones included, which is where stale outcomes come
// from), and cancelled only for one that was asked to stop.
//

// An operation that the runtime holds until its outcome is delivered.
//
interface live_op
{
  readonly operation: operation_name;
  readonly class:     operation_class;
  stopping:           boolean;
}

interface world
{
  s:              state;
  readonly live:  Map<number, live_op>;
  readonly ids:   Set<number>;      // Every operation id ever started.
  readonly ss:    number[];         // Every sign-in ever started.
  quit:           boolean;
}

type command =
  | {readonly kind: "settle"; readonly pick: number; readonly choice: number}
  | {readonly kind:   "intent";
     readonly stale:  boolean;
     readonly useful: boolean;
     readonly choice: number;
     readonly flags:  number}
  | {readonly kind: "progress"; readonly pick: number}
  | {readonly kind: "guard"; readonly pick: number; readonly wrong: boolean}
  | {readonly kind: "token"; readonly pick: number}
  | {readonly kind: "tick"; readonly at_ms: number}
  | {readonly kind: "close"}
  | {readonly kind: "second_instance"};

// The commands, weighted so that a run goes far before it closes: an
// intent is mostly one that the current state accepts, and closing is rare.
//
const command_arb: fc.Arbitrary<command> = fc.oneof (
  {weight: 30, arbitrary: fc.record ({kind:   fc.constant ("settle"),
                                      pick:   fc.nat (),
                                      choice: fc.nat ()})},
  {weight: 30, arbitrary: fc.record ({kind:   fc.constant ("intent"),
                                      stale:  fc.boolean (),
                                      useful: fc.nat (4).map ((n) => n !== 0),
                                      choice: fc.nat (),
                                      flags:  fc.nat ()})},
  {weight: 3, arbitrary: fc.record ({kind: fc.constant ("progress"),
                                     pick: fc.nat ()})},
  {weight: 3, arbitrary: fc.record ({kind:  fc.constant ("guard"),
                                     pick:  fc.nat (),
                                     wrong: fc.boolean ()})},
  {weight: 3, arbitrary: fc.record ({kind: fc.constant ("token"),
                                     pick: fc.nat ()})},
  {weight: 3, arbitrary: fc.record ({kind:  fc.constant ("tick"),
                                     at_ms: fc.nat (10000)})},
  {weight: 1, arbitrary: fc.constant<command> ({kind: "close"})},
  {weight: 1, arbitrary: fc.constant<command> ({kind: "second_instance"})});

// Mostly an installed Xi, since the AppImage's ways end soon.
//
const boot_arb: fc.Arbitrary<boot_mode> = fc.oneof (
  {weight: 8, arbitrary: fc.constant<boot_mode> ({kind: "installed"})},
  {weight: 1, arbitrary: fc.constant<boot_mode> (
    {kind: "install_xi", destination: "/home/u/.local"})},
  {weight: 1, arbitrary: fc.constant<boot_mode> ({kind: "hand_over"})});

// The intents that each state accepts (the design's table of intents),
// the one going forward first, which a useful intent command picks from.
// Every other state accepts request_close only, which closing is rare
// enough without.
//
const accepted: {readonly [k in phase["kind"]]?: readonly string[]} = {
  unreadable:      ["retry"],
  install_xi:      ["install_xi"],
  handover_failed: ["repair_xi"],
  welcome:         ["begin"],
  sign_in:         ["sign_in", "go_back"],
  steam_guard:     ["submit_code", "go_back"],
  no_game:         ["go_back"],
  channel:         ["choose_channel", "go_back"],
  resolving:       ["go_back"],
  location:        ["choose_location", "go_back"],
  shortcuts:       ["choose_shortcuts", "go_back"],
  downloading:     ["pause"],
  paused:          ["resume"],
  failed:          ["retry"],
  rate_limited:    ["retry"],
  no_space:        ["retry", "change_location"],
  damaged:         ["start_over"],
  ready:           ["switch_channel", "hold_release", "change_shortcuts",
                    "remove_xi", "retry"],
};

const password = "hunter2";
const internal: internal_failure = {kind: "internal"};

// Return the outcome of the kind given, with the failure and the value
// given.
//
function
outcome_for<value, failure_type> (k: "done" | "failed" | "cancelled",
                                  f: failure_type | internal_failure,
                                  v: value): outcome<value, failure_type>
{
  switch (k)
  {
    case "done":      return {kind: "done", value: v};
    case "failed":    return {kind: "failed", failure: f};
    case "cancelled": return {kind: "cancelled"};
  }
}

function
load_value_for (c: number): load_value
{
  const i = [
    null,
    installation,
    {...installation, retry_at_ms: 5000},
    installed,
    {...installed, shortcuts: installation.shortcuts},
  ][c % 5] ?? null;

  const statuses: readonly load_value["record"][] = [
    {kind: "missing"},
    {kind: "newer"},
    {kind: "damaged", kept: "/x.damaged"},
  ];

  const r: record = {version: 2, installation: i};

  return {
    record:  statuses[c % 9] ?? {kind: "loaded", record: r},
    token:   c % 2 === 0 ? {account: "user"} : null,
    journal: c % 3 === 0,
  };
}

function
plan_value_for (c: number): plan_value
{
  const vs: readonly plan_value[] = [
    {kind: "owned", depots: installation.depots, size: 100},
    {kind: "not_owned"},
    {kind: "rate_limited", retry_at_ms: c % 2 === 0 ? null : 5000},
  ];

  return vs[c % 4] ?? vs[0] ?? {kind: "not_owned"};
}

function
download_value_for (c: number): download_value
{
  const vs: readonly download_value[] = [
    {kind: "done", installation},
    {kind: "rate_limited", retry_at_ms: c % 2 === 0 ? null : 5000},
    {kind: "no_space", location: "D:\\", free_size: 1, required_size: 2},
  ];

  return vs[c % 4] ?? {kind: "done", installation};
}

// Return a result of the operation, which an operation of the kind could
// report. c picks the kind and the value.
//
function
make_result (operation: operation_name, stopping: boolean, c: number): result
{
  const kinds: readonly ("done" | "failed" | "cancelled")[] =
    stopping ? ["cancelled", "done", "failed"] : ["done", "failed", "done"];

  const k = kinds[c % 3] ?? "done";

  // The value and the failure from what is left of c, so that they don't
  // depend on the kind.
  //
  const v = Math.floor (c / 3);

  const f  = v % 2 === 0 ? failure : internal;
  const sf: sign_in_failure = {reason: "credentials"};

  switch (operation)
  {
    case "load":
      return {operation, outcome: outcome_for (k, f, load_value_for (v))};

    case "sign_in":
      return {operation,
              outcome: outcome_for (k,
                                    v % 2 === 0 ? sf : internal,
                                    {account: "user"})};

    case "plan":
      return {operation, outcome: outcome_for (k, f, plan_value_for (v))};

    case "resolve":
      return {operation, outcome: outcome_for (k, f, {target, size: 100})};

    case "survey":
      return {operation, outcome: outcome_for (k, f, {
        drives:          [{label:     "Data",
                           mount:     "D:\\",
                           root:      "D:\\IW4x",
                           free_size: 1e12},
                          {label:     "",
                           mount:     "E:\\",
                           root:      "E:\\IW4x",
                           free_size: 1}],
        steam_installed: v % 2 === 0,
      })};

    case "download":
      return {operation, outcome: outcome_for (k, f, download_value_for (v))};

    case "finish":
    case "recover":
    case "verify":
    case "update":
    case "change_shortcuts":
      return {operation, outcome: outcome_for (k, f, installed)};

    case "fetch_history":
      return {operation, outcome: outcome_for (k, f, stable_history)};

    case "find_missing":
      return {operation, outcome: outcome_for (k, f, {
        missing:         v % 2 === 0 ? "some" : "none",
        steam_installed: v % 3 === 0,
      })};

    case "commit_installation":
    case "remove":
    case "abandon_session":
    case "disconnect":
    case "install_xi":
    case "hand_over":
    case "launch":
      return {operation, outcome: outcome_for (k, f, null)};
  }
}

// Return an intent of the kind that n picks, with its fields from f and
// from what the current view offers.
//
function
make_intent (p: phase,
             useful: boolean,
             n: number,
             f: number): secured_intent
{
  const drives   = p.kind === "location" ? p.drives : [];
  const releases = p.kind === "ready" && p.history.kind === "loaded"
    ? p.history.releases
    : [];

  const channels: readonly channel[] = ["stable", "nightly", "devel"];
  const c   = channels[f % 3] ?? "stable";
  const bit = (k: number): boolean => (Math.floor (f / 2 ** k) % 2) === 1;

  const all: readonly secured_intent[] = [
    {kind: "begin"},
    {kind: "go_back"},
    {kind: "request_close"},
    {kind: "retry"},
    {kind: "install_xi"},
    {kind: "repair_xi"},
    {kind: "sign_in", account: "user", password: new secret (password)},
    {kind: "submit_code", code: new secret ("ABCDE")},
    {kind: "choose_channel", channel: c},
    {kind:  "choose_location",
     drive: drives[f % Math.max (drives.length, 1)]?.id ?? make_drive_id (f)},
    {kind: "choose_shortcuts", desktop: bit (0), menu: bit (1), steam: bit (2)},
    {kind: "pause"},
    {kind: "resume"},
    {kind: "change_location"},
    {kind: "start_over"},
    {kind: "switch_channel", channel: c},
    {kind:    "hold_release",
     release: releases[f % Math.max (releases.length, 1)]?.id ??
              make_release_id (f)},
    {kind: "change_shortcuts", desktop: bit (0), menu: bit (1), steam: bit (2)},
    {kind: "remove_xi", settings: bit (3)},
    {kind: "play_anyway"},
  ];

  // A useful intent goes forward (the first one accepted) three times out
  // of four, so that runs get far.
  //
  const ks = useful ? accepted[p.kind] ?? [] : [];
  const k  = n % 4 === 0 ? ks[n % Math.max (ks.length, 1)] : ks[0];
  const it = all.find ((x) => x.kind === k) ?? all[n % all.length];

  return it ?? {kind: "begin"};
}

// Return the ids of the operations that the phase owns, closing's included.
//
function
owned (p: phase): readonly number[]
{
  if (p.kind === "closing")
    return p.live;

  const o = ownership_of (p);
  return o.mutating === null ? o.disposable : [...o.disposable, o.mutating];
}

// Return true if a secret is reachable from the value.
//
function
holds_secret (v: unknown): boolean
{
  if (v instanceof secret)
    return true;

  if (typeof v !== "object" || v === null)
    return false;

  return Object.values (v).some (holds_secret);
}

// Return the event that the command gives the machine in the world, if
// there is one (an outcome needs a live operation, and so on).
//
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

      w.live.delete (op);

      return {
        kind:   "outcome",
        op:     make_op_id (op),
        result: make_result (o.operation, o.stopping, cmd.choice),
      };
    }
    case "intent":
    {
      const g = w.s.counters.generation - (cmd.stale ? 1 : 0);

      return {
        kind:       "intent",
        generation: make_generation (g),
        intent:     make_intent (w.s.phase, cmd.useful, cmd.choice, cmd.flags),
      };
    }
    case "progress":
    {
      const op = ops[cmd.pick % Math.max (ops.length, 1)];

      if (op === undefined)
        return null;

      return {kind:     "progress",
              op:       make_op_id (op),
              progress: {phase: "depots", done: 1, total: 2}};
    }
    case "guard":
    {
      const live = w.ss.filter ((n) => w.live.has (n));
      const op   = live[cmd.pick % Math.max (live.length, 1)];

      if (op === undefined)
        return null;

      return {kind:       "guard",
              op:         make_op_id<"disposable"> (op),
              challenge:  {method: "device"},
              wrong_code: cmd.wrong};
    }
    case "token":
    {
      const op = w.ss[cmd.pick % Math.max (w.ss.length, 1)];

      if (op === undefined)
        return null;

      return {kind:  "token",
              op:    make_op_id<"disposable"> (op),
              token: new secret ("a-token")};
    }
    case "tick":            return {kind: "tick", at_ms: cmd.at_ms};
    case "close":           return {kind: "close"};
    case "second_instance": return {kind: "second_instance", client: null};
  }
}

// Carry out a step and check the invariants.
//
function
advance_world (w: world, e: event): void
{
  const before = w.s;
  const tr     = step (before, e);
  const after  = tr.state;

  // Carry out the effects as the runtime does, checking each start.
  //
  for (const fx of tr.effects)
  {
    switch (fx.kind)
    {
      case "start":
      {
        const c = operation_classes[fx.request.operation];

        expect (w.ids.has (fx.op)).toBe (false);
        expect (owned (after.phase)).toContain (fx.op);

        if (before.phase.kind === "closing")
          expect (fx.request.operation).toBe ("disconnect");

        // A record that the machine commits describes an installation
        // that is authorized and still to download.
        //
        if (fx.request.operation === "commit_installation")
        {
          const i = fx.request.record.installation;

          expect (fx.request.record.version).toBe (2);
          expect (i?.phase).toBe ("installing");
          expect (i?.installed).toBeNull ();
          expect (i?.retry_at_ms).toBeNull ();
          expect (i?.shortcuts.pending).toBe (true);
          expect (holds_secret (fx.request.record)).toBe (false);
        }

        w.ids.add (fx.op);
        w.live.set (fx.op, {operation: fx.request.operation,
                            class:     c,
                            stopping:  false});

        if (fx.request.operation === "sign_in")
          w.ss.push (fx.op);

        break;
      }
      case "cancel":
      case "abandon":
      {
        const o = w.live.get (fx.op);

        expect (o).toBeDefined ();

        if (o !== undefined)
        {
          if (fx.kind === "abandon")
            expect (o.class).toBe ("disposable");

          o.stopping = true;
        }

        break;
      }
      case "quit":
        w.quit = true;
        break;

      case "submit_code":
      case "save_token":
      case "schedule":
      case "focus":
        break;
    }
  }

  // At most one mutating operation is live, and the state owns it.
  //
  const mutating = [...w.live].filter (([, o]) => o.class === "mutating");

  expect (mutating.length).toBeLessThanOrEqual (1);

  for (const [op] of mutating)
    expect (owned (after.phase)).toContain (op);

  // Quit only once no mutating operation is live.
  //
  if (w.quit)
    expect (mutating).toEqual ([]);

  // No secret is reachable from the state and its view.
  //
  expect (holds_secret (after)).toBe (false);
  expect (holds_secret (present (after))).toBe (false);

  w.s = after;
}

// Boot the machine, run the commands until it quits, and return every
// state kind that it went through.
//
function
run_commands (b: boot_mode, cmds: readonly command[]): Set<string>
{
  const tr = boot (b);
  const w: world = {
    s:    tr.state,
    live: new Map (),
    ids:  new Set (),
    ss:   [],
    quit: false,
  };

  for (const fx of tr.effects)
  {
    if (fx.kind === "start")
    {
      w.ids.add (fx.op);
      w.live.set (fx.op, {operation: fx.request.operation,
                          class:     operation_classes[fx.request.operation],
                          stopping:  false});
    }
  }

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

test ("the invariants hold over random interleavings", () =>
{
  const commands = fc.array (command_arb, {minLength: 50, maxLength: 300});

  fc.assert (fc.property (boot_arb, commands, (b, cmds) =>
  {
    run_commands (b, cmds);
  }), {numRuns: 1000});
});

// The interleavings must reach the states that matter, or the property
// says little. Count the states that random runs reach.
//
test ("random interleavings reach every state", () =>
{
  const reached = new Set<string> ();
  const runs    = fc.sample (fc.tuple (boot_arb,
                                       fc.array (command_arb,
                                                 {minLength: 50,
                                                  maxLength: 300})),
                             {numRuns: 2000, seed: 42});

  for (const [b, cmds] of runs)
    for (const k of run_commands (b, cmds))
      reached.add (k);

  for (const k of ["welcome", "sign_in", "signing_in", "steam_guard",
                   "checking_ownership", "no_game", "channel", "resolving",
                   "location", "shortcuts", "committing", "downloading",
                   "pausing", "paused", "finishing", "verifying",
                   "recovering", "restoring", "ready", "updating",
                   "changing_shortcuts", "rate_limited", "no_space",
                   "failed", "closing", "unreadable", "unsupported",
                   "damaged", "install_xi", "installing_xi", "handing_over",
                   "handover_failed", "removing", "starting"])
    expect (reached).toContain (k);
});
