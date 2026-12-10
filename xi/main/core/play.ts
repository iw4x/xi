import {
  contract_error,
  unreachable,
} from "../../shared/contract-error";

import {
  make_generation,
} from "../../shared/message";

import {
  advance,
  launch,
  outcome_of,
  to_failure,
} from "./step";

import type {
  client,
  failure,
  progress,
  view,
} from "../../shared/view";

import type {
  installation,
  load_value,
  op_id,
  outcome,
  target,
} from "./contract";

import type {
  effect,
} from "./effect";

import type {
  event,
} from "./event";

import type {
  machine,
} from "./machine";

import type {
  counters,
} from "./state";

// Play mode's machine, for xi --play <client>: load the record, check the
// installation's channel, update when it moved, and start the client. An
// installation that isn't ready to play goes to onboarding, which quits so
// that the composition root can start the main machine in its place.
//
// It is pure and total like the main machine, whose events, effects and
// requests it shares, and the only thing it throws is a contract_error.
//

// What retry runs again after a failure.
//
export type play_retry = "check" | "update" | "launch";

export type play_phase =
  | {readonly kind: "play_loading"; readonly op: op_id<"disposable">}
  | {readonly kind:         "play_checking";
     readonly installation: installation;
     readonly op:           op_id<"disposable">}
  | {readonly kind:         "play_updating";
     readonly installation: installation;
     readonly op:           op_id<"mutating">;
     readonly progress:     progress | null}
  | {readonly kind:         "launching";
     readonly installation: installation;
     readonly op:           op_id<"mutating">}

  // A failure, with what retry runs again and whether play_anyway is
  // offered. After a failed update, the load (when not null) establishes
  // whether it is.
  //
  | {readonly kind:         "play_failed";
     readonly installation: installation;
     readonly failure:      failure;
     readonly retry:        play_retry;
     readonly play_anyway:  boolean;
     readonly load:         op_id<"disposable"> | null}

  // Waiting for the operations that can't be left behind, then quitting.
  //
  | {readonly kind: "play_closing"; readonly live: readonly op_id[]}

  // The installation isn't ready to play: the main machine takes over once
  // the runtime has exited.
  //
  | {readonly kind: "onboarding"};

export interface play_state
{
  readonly counters: counters;
  readonly client:   client;
  readonly phase:    play_phase;
}

export interface play_transition
{
  readonly state:   play_state;
  readonly effects: readonly effect[];
}

// Return play mode's first state, loading the record, and its effects.
//
export function
play_boot (c: client): play_transition
{
  const cs: counters = {
    next_op:     0,
    generation:  make_generation (0),
    next_choice: 0,
  };

  const started = launch (cs, "disposable", {operation: "load"});

  return {state:   {counters: started.counters,
                    client:   c,
                    phase:    {kind: "play_loading", op: started.op}},
          effects: [started.effect]};
}

function
stay (s: play_state): play_transition
{
  return {state: s, effects: []};
}

// Return the transition to the phase. The generation increments when the
// phase's kind changes, as in the main machine.
//
function
go (s: play_state,
    cs: counters,
    p: play_phase,
    fx: readonly effect[]): play_transition
{
  return {
    state:   {...s,
              counters: p.kind === s.phase.kind ? cs : advance (cs),
              phase:    p},
    effects: fx,
  };
}

// Return true if the target is the one installed: the same builds, from
// the same channel, with the same hold.
//
function
same_target (a: target, b: target): boolean
{
  return a.channel === b.channel                   &&
         (a.hold?.build ?? null) === (b.hold?.build ?? null) &&
         a.builds.length === b.builds.length       &&
         a.builds.every ((x, n) =>
         {
           const y = b.builds[n];

           return y !== undefined && x.component === y.component &&
                  x.build === y.build;
         });
}

function
installed_target (i: installation): target
{
  return i.installed ?? i.target;
}

// Return the installation, when the load found one ready to play: installed,
// without an interrupted commit and without shortcuts to make.
//
function
ready_to_play (v: load_value): installation | null
{
  if (v.record.kind !== "loaded" || v.journal)
    return null;

  const i = v.record.record.installation;

  return i !== null && i.phase === "installed" && !i.shortcuts.pending
    ? i
    : null;
}

// Check the installation's channel.
//
function
check (s: play_state, i: installation): play_transition
{
  const started = launch (s.counters, "disposable", {
    operation: "resolve",
    input:     {channel: i.target.channel, hold: i.target.hold},
  });

  return go (s, started.counters,
             {kind: "play_checking", installation: i, op: started.op},
             [started.effect]);
}

// Update the installation to its channel's target.
//
function
update (s: play_state, i: installation): play_transition
{
  const started = launch (s.counters, "mutating", {
    operation:    "update",
    installation: i,
    to:           {channel: i.target.channel, hold: i.target.hold},
  });

  return go (s, started.counters,
             {kind:         "play_updating",
              installation: i,
              op:           started.op,
              progress:     null},
             [started.effect]);
}

// Start the client from the installation.
//
function
start (s: play_state, i: installation): play_transition
{
  const started = launch (s.counters, "mutating", {
    operation:    "launch",
    installation: i,
    client:       s.client,
  });

  return go (s, started.counters,
             {kind: "launching", installation: i, op: started.op},
             [started.effect]);
}

// Go to play_failed with the failure of the operation that retry runs
// again. A failed update starts a load, which decides play_anyway.
//
function
fail (s: play_state,
      i: installation,
      f: failure,
      r: play_retry): play_transition
{
  if (r === "update")
  {
    const started = launch (s.counters, "disposable", {operation: "load"});

    return go (s, started.counters,
               {kind:         "play_failed",
                installation: i,
                failure:      f,
                retry:        r,
                play_anyway:  false,
                load:         started.op},
               [started.effect]);
  }

  return go (s, s.counters,
             {kind:         "play_failed",
              installation: i,
              failure:      f,
              retry:        r,
              play_anyway:  r === "check",
              load:         null},
             []);
}

// Return the outcome as done, with its value, or failed, with the failure
// as a view shows it. Throw for cancelled, which no play phase can get:
// only closing cancels, and then closing owns the operation.
//
type settled<v> =
  | {readonly kind: "done"; readonly value: v}
  | {readonly kind: "failed"; readonly failure: failure};

function
settled<v> (o: outcome<v, failure>, what: string): settled<v>
{
  switch (o.kind)
  {
    case "done":      return o;
    case "failed":    return {kind: "failed", failure: to_failure (o.failure)};
    case "cancelled": throw new contract_error (`${what} cancelled`);
    default:          return unreachable (o);
  }
}

// Quit once the operations given have ended.
//
function
wait (s: play_state,
      live: readonly op_id[],
      fx: readonly effect[]): play_transition
{
  return go (s, s.counters, {kind: "play_closing", live},
             live.length === 0 ? [...fx, {kind: "quit"}] : fx);
}

// Close: abandon what can be left, ask the mutating operation to stop at a
// recoverable point, and wait for it.
//
function
close (s: play_state): play_transition
{
  const p = s.phase;

  switch (p.kind)
  {
    case "play_closing":
    case "onboarding":
      return stay (s);

    case "play_loading":
    case "play_checking":
      return wait (s, [], [{kind: "abandon", op: p.op}]);

    case "play_updating":
    case "launching":
      return wait (s, [p.op], [{kind: "cancel", op: p.op}]);

    case "play_failed":
      return wait (s, [], p.load === null
        ? []
        : [{kind: "abandon", op: p.load}]);

    default:
      return unreachable (p);
  }
}

function
step_intent (s: play_state,
             e: Extract<event, {kind: "intent"}>): play_transition
{
  const p = s.phase;
  const it = e.intent;

  // Refuse an intent from any view but the current one. Closing and
  // onboarding refuse everything.
  //
  if (p.kind === "play_closing" ||
      p.kind === "onboarding"   ||
      e.generation !== s.counters.generation)
    return stay (s);

  if (it.kind === "request_close")
    return close (s);

  if (p.kind !== "play_failed")
    return stay (s);

  // Leave the load behind, whatever it would have found.
  //
  const left: effect[] = p.load === null
    ? []
    : [{kind: "abandon", op: p.load}];

  const then = (t: play_transition): play_transition =>
    ({state: t.state, effects: [...left, ...t.effects]});

  switch (it.kind)
  {
    case "retry":
    {
      switch (p.retry)
      {
        case "check":  return then (check (s, p.installation));
        case "update": return then (update (s, p.installation));
        case "launch": return then (start (s, p.installation));
        default:       return unreachable (p.retry);
      }
    }
    case "play_anyway":
      return p.play_anyway ? then (start (s, p.installation)) : stay (s);

    default:
      return stay (s);
  }
}

function
step_outcome (s: play_state,
              e: Extract<event, {kind: "outcome"}>): play_transition
{
  const p = s.phase;

  switch (p.kind)
  {
    case "play_loading":
    {
      if (e.op !== p.op)
        return stay (s);

      // The main machine reports a load that failed.
      //
      const o = settled (outcome_of (e.result, "load"), "load");
      const i = o.kind === "done" ? ready_to_play (o.value) : null;

      return i !== null
        ? check (s, i)
        : go (s, s.counters, {kind: "onboarding"}, [{kind: "quit"}]);
    }
    case "play_checking":
    {
      if (e.op !== p.op)
        return stay (s);

      const o = settled (outcome_of (e.result, "resolve"), "resolve");

      if (o.kind === "failed")
        return fail (s, p.installation, o.failure, "check");

      return same_target (o.value.target, installed_target (p.installation))
        ? start (s, p.installation)
        : update (s, p.installation);
    }
    case "play_updating":
    {
      if (e.op !== p.op)
        return stay (s);

      const o = settled (outcome_of (e.result, "update"), "update");

      if (o.kind === "failed")
        return fail (s, p.installation, o.failure, "update");

      return start (s, o.value);
    }
    case "launching":
    {
      if (e.op !== p.op)
        return stay (s);

      const o = settled (outcome_of (e.result, "launch"), "launch");

      if (o.kind === "failed")
        return fail (s, p.installation, o.failure, "launch");

      return wait (s, [], []);
    }
    case "play_failed":
    {
      if (e.op !== p.load)
        return stay (s);

      // The update left the installed target in place when the record
      // still names it and no commit was interrupted.
      //
      const o = settled (outcome_of (e.result, "load"), "load");
      const i = o.kind === "done" ? ready_to_play (o.value) : null;

      const anyway = i !== null &&
                     same_target (installed_target (i),
                                  installed_target (p.installation));

      return {state:   {...s,
                        counters: anyway ? advance (s.counters) : s.counters,
                        phase:    {...p, play_anyway: anyway, load: null}},
              effects: []};
    }
    case "play_closing":
    {
      if (!p.live.includes (e.op))
        return stay (s);

      return wait (s, p.live.filter ((op) => op !== e.op), []);
    }
    case "onboarding":
      return stay (s);

    default:
      return unreachable (p);
  }
}

// Return the next state and the effects for the event.
//
export function
play_step (s: play_state, e: event): play_transition
{
  switch (e.kind)
  {
    case "intent":          return step_intent (s, e);
    case "outcome":         return step_outcome (s, e);
    case "close":           return close (s);
    case "second_instance": return {state: s, effects: [{kind: "focus"}]};

    case "progress":
    {
      const p = s.phase;

      if (p.kind !== "play_updating" || e.op !== p.op)
        return stay (s);

      return {state:   {...s,
                        phase: {...p,
                                progress: {done:  e.progress.done,
                                           total: e.progress.total}}},
              effects: []};
    }

    // Play mode never signs in and never schedules.
    //
    case "guard":
    case "token":
    case "tick":
      throw new contract_error (`${e.kind} in play mode`);

    default:
      return unreachable (e);
  }
}

// Return the view of the state, null for onboarding, which has none.
//
export function
play_present (s: play_state): view | null
{
  const p = s.phase;
  const client = s.client;

  switch (p.kind)
  {
    case "play_loading":
    case "play_checking":
      return {kind: "play_checking", client};

    case "play_updating":
      return {kind: "play_updating", client, progress: p.progress};

    case "launching":
      return {kind: "launching", client};

    case "play_failed":
      return {kind:        "play_failed",
              client,
              failure:     p.failure,
              play_anyway: p.play_anyway};

    case "play_closing":
      return {kind: "play_closing", client};

    case "onboarding":
      return null;

    default:
      return unreachable (p);
  }
}

export const play_machine: machine<play_state> = {
  step:       play_step,
  present:    play_present,
  generation: (x) => x.counters.generation,
  fault:      (x) => ({kind:        "play_failed",
                       client:      x.client,
                       failure:     {code: "XI-0001", class: "other"},
                       play_anyway: false}),
};
