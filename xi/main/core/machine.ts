import {
  present,
} from "./present";

import {
  step,
} from "./step";

import type {
  effect,
} from "./effect";

import type {
  event,
} from "./event";

import type {
  state,
} from "./state";

import type {
  generation,
} from "../../shared/message";

import type {
  view,
} from "../../shared/view";

// A machine as the runtime runs it: its step and its views over a state of
// its own. The main machine and play mode's are the two.
//
export interface machine<s>
{
  step (x: s, e: event): {readonly state:   s;
                          readonly effects: readonly effect[]};
  present (x: s): view | null;
  generation (x: s): generation;

  // The view of a contract violation (XI-0001), in the machine's own kind
  // of view.
  //
  fault (x: s): view;
}

export const main_machine: machine<state> = {
  step,
  present,
  generation: (x) => x.counters.generation,
  fault:      () => ({kind:    "failed",
                      failure: {code: "XI-0001", class: "other"}}),
};
