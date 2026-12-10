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

// A machine as seen by the runtime. Currently we have two such machines:
// the main machine, which implements the installer proper, and the machine
// used in play mode.
//
// The idea here is that we should be able to run either machine using the
// same runtime without the latter having to know anything about the
// representation of the machine's state. In fact, as far as the runtime
// is concerned, the state is just something it gets back from one call
// to step() and passes to the next.
//
// Naturally, there are a few things the runtime needs to know about the
// state in order to do its job. We have the machine tell us what these
// things are via the functions below, which lets each machine arrange its
// state as it sees fit.
//
export interface machine<s>
{
  // Give the machine an event and return the state we should use from
  // this point on, together with the effects that need to be carried out
  // as a result of handling the event.
  //
  // Note that by the time step() returns, the machine has already decided
  // what the next state is. The runtime's job is to carry out the effects
  // described in the result. Any further change to the state has to come
  // about by giving the machine another event.
  //
  // This is an important property of the arrangement since otherwise we
  // would have part of the machine's transition logic in the runtime,
  // which would presumably have to know which machine it is running.
  //
  step (x: s, e: event): {readonly state:   s;
                          readonly effects: readonly effect[]};

  // Return what the machine wants the renderer to see at this point, or
  // null if it has no view to present.
  //
  // Note that we leave it to the machine to decide how much of its state
  // should be visible to the renderer. The state may contain quite a bit
  // of information that we need in order to get to the next state but
  // which the renderer has no business seeing (credentials being a good
  // example).
  //
  // Having a separate function for this means we can ask the machine for
  // its view without having to manufacture an event for it to handle.
  //
  present (x: s): view | null;

  // Return the generation of the machine's current view.
  //
  // Recall that an intent from the renderer refers to the generation of
  // the view from which it was sent. By the time we get around to handling
  // such an intent, the machine may have moved on to another generation,
  // in which case the intent may no longer make sense.
  //
  // We need access to this value independently of present() since the
  // generation is part of the protocol between the main process and the
  // renderer and is carried separately from the view itself.
  //
  generation (x: s): generation;

  // Return the view to present if we detect a violation of the contract
  // between the machine and the runtime (XI-0001).
  //
  // What is somewhat special about this case is that we have reason to
  // believe something has gone wrong with the machinery itself. It would
  // seem unwise to try to report this by feeding another event to the
  // machine and relying on the usual state transition to get us to a
  // suitable failure view.
  //
  // So we have the machine provide us with such a view directly. We pass
  // it the current state since a machine may need something from it to
  // construct a failure view appropriate for the kind of view it normally
  // presents.
  //
  // Note that this function gives us a view only. There is no corresponding
  // transition of the machine to another state.
  //
  fault (x: s): view;
}

// Adapt the main machine to the above interface. Most of what we need is
// already available in the form of step() and present(), so there is very
// little to do here.
//
export const main_machine: machine<state> = {
  step,
  present,

  // In the main machine we keep the generation in the counters that are
  // carried through the state transitions. All we need to do here is
  // expose it to the runtime without making the latter aware of how we
  // have arranged the state.
  //
  generation: (x) => x.counters.generation,

  // For the main machine we can construct the failure view without
  // looking at the state at all, which is probably preferable in this
  // situation anyway.
  //
  // We use the ordinary failed view so that we don't need a separate
  // mechanism in the renderer for reporting a failure of the machinery.
  // The diagnostic code identifies what has gone wrong and, from the
  // user's point of view, there is little more we can say at this level.
  //
  // @@ If we end up distinguishing between different kinds of contract
  //    violations, we may want to pass the diagnostic code to fault().
  //
  fault:      () => ({kind:    "failed",
                      failure: {code: "XI-0001", class: "other"}}),
};
