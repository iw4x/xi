import {
  try_parse_component,
  try_parse_history,
} from "../../../../xi/shared/content";

import {
  make_generation,
} from "../../../../xi/shared/message";

import {
  make_op_id,
} from "../../../../xi/main/core/contract";

import type {
  component_name,
  history,
  history_entry,
} from "../../../../xi/shared/content";

import type {
  failure as view_failure,
} from "../../../../xi/shared/view";

import type {
  installation as core_installation,
  op_id,
  target as core_target,
} from "../../../../xi/main/core/contract";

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

// What the tests of the machine share: states to start from, events to
// give them, and the values they carry.
//

// The counters of every state we start from: the next operation is 10, the
// generation 3, and the next choice 0.
//
export function
make_state (p: phase): state
{
  return {
    counters: {next_op: 10, generation: make_generation (3), next_choice: 0},
    phase:    p,
  };
}

// The id of the operation that the step under test starts first: the next
// one of the counters.
//
export const next = 10;

// Return the event of an intent sent from the state's current view.
//
export function
intent (s: state, it: secured_intent): event
{
  return {kind: "intent", generation: s.counters.generation, intent: it};
}

export function
outcome (op: op_id, r: result): event
{
  return {kind: "outcome", op, result: r};
}

// Return true if the transition changed the generation.
//
export function
advanced (s: state, tr: transition): boolean
{
  return tr.state.counters.generation !== s.counters.generation;
}

export const ss       = make_op_id<"disposable"> (2);
export const download = make_op_id<"mutating"> (3);

export const failure: view_failure = {code: "XI-4000", class: "network"};

// client's stable history, decoded the way the CDN client decodes it, so
// that its brands are real: r5509, then r5510.
//
function
make_history (): history
{
  const h = try_parse_history ({
    format:    1,
    component: "client",
    channel:   "stable",
    releases:  [
      {build: "a1", version: "r5509", date: "2026-12-01T00:00:00.000Z"},
      {build: "b2", version: "r5510", date: "2026-12-08T00:00:00.000Z"},
    ],
  }, client, "stable");

  if (h === null)
    throw new Error ("invalid history");

  return h;
}

function
make_client (): component_name
{
  const c = try_parse_component ("client");

  if (c === null)
    throw new Error ("invalid component");

  return c;
}

// Return the history's two releases, the older first.
//
function
releases_of (h: history): readonly [history_entry, history_entry]
{
  const [a, b] = h.entries;

  if (b === undefined)
    throw new Error ("history with one release");

  return [a, b];
}

const client = make_client ();

export const stable_history = make_history ();

export const [older_release, newer_release] = releases_of (stable_history);

// The target of r5510 on stable.
//
export const target: core_target = {
  channel: "stable",
  hold:    null,
  builds:  [{component: client, build: newer_release.build}],
  version: "r5510",
};

export const installation: core_installation = {
  root:        "/games/iw4x",
  target,
  depots:      [{depot: 10190, manifest: "1", size: 100}],
  phase:       "installing",
  retry_at_ms: null,
  installed:   null,
  shortcuts:   {wanted:  {desktop: true, menu: true, steam: false},
                pending: true},
};

export const installed: core_installation = {
  ...installation,
  phase:     "installed",
  installed: target,
  shortcuts: {...installation.shortcuts, pending: false},
};

export const sign_in: Extract<phase, {kind: "sign_in"}> = {
  kind:             "sign_in",
  account:          null,
  previous_failure: null,
  resume:           null,
};

export const downloading: Extract<phase, {kind: "downloading"}> = {
  kind:         "downloading",
  op:           download,
  session:      ss,
  installation,
  progress:     null,
};
