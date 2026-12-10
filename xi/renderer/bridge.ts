import {
  useSyncExternalStore,
} from "react";

import type {
  intent,
} from "../shared/intent";

import type {
  presentation,
} from "../shared/message";

// The renderer's end of the connection to the main process, exposed by
// the preload as window.xi. Note that at this level we deal with unknown
// values since the bridge itself has no knowledge of the protocol between
// the two processes.
//
// subscribe() returns a function that undoes the subscription.
//
export interface bridge
{
  send (m: unknown): void;
  subscribe (f: (p: unknown) => void): () => void;
}

declare global
{
  interface Window
  {
    readonly xi: bridge;
  }
}

// Send an intent in the context of the presentation from which it
// originated. See presentations::sender() for why this context matters.
//
export type send = (i: intent) => void;

// The renderer's copy of the latest presentation published by the main
// process. We keep it outside React so that there is a single place where
// a presentation arrives and from which the rest of the page reads it.
//
// Note that the lifetime of this object is independent of the lifetime of
// any particular component that happens to be displaying the presentation.
//
export class presentations
{
  readonly #bridge: bridge;
  readonly #listeners = new Set<() => void> ();
  #last: presentation | null = null;
  #stop: (() => void) | null = null;

  constructor (b: bridge)
  {
    this.#bridge = b;
  }

  readonly subscribe = (f: () => void): (() => void) =>
  {
    // There can be several consumers of the presentation within the page
    // and each gets to subscribe independently. From the main process's
    // point of view, though, they are all interested in the same thing.
    // So we maintain a single subscription to the bridge for as long as
    // there is someone on this end interested in what it publishes.
    //
    // Note that we register the listener before subscribing to the bridge.
    // If the bridge were to deliver the initial presentation as part of
    // the subscription itself, we would already have someone to notify
    // about it.
    //
    this.#listeners.add (f);

    this.#stop ??= this.#bridge.subscribe ((p) =>
    {
      // The presentation comes from the main process, which constructs it
      // according to the protocol shared with the renderer. For now we
      // trust that what comes through here is what the machine intended
      // to publish. If it isn't, then we have a bug somewhere on the
      // publishing side of this arrangement.
      //
      // @@ Would it be useful to check the presentation here in development
      //    builds, if only to diagnose a protocol mismatch closer to where
      //    it occurs?
      //
      // Publish the new value before telling anyone about it. The listener
      // takes no arguments and is expected to come back to us for the
      // current value (which it may do immediately). By the time it does
      // so, the new presentation must already be in place.
      //
      this.#last = p as presentation;

      for (const l of this.#listeners)
        l ();
    });

    return () =>
    {
      // A component going away only means that it is no longer interested
      // in the presentation. There may still be other components displaying
      // some part of it, in which case we need to keep receiving updates
      // from the main process.
      //
      this.#listeners.delete (f);

      if (this.#listeners.size === 0 && this.#stop !== null)
      {
        // Nobody is reading the presentation anymore so we can dispense
        // with the subscription to the bridge for the time being.
        //
        // Note that we deliberately leave the last presentation alone.
        // React may unsubscribe and subscribe again in the course of
        // managing a component's lifetime (in particular, in development
        // with StrictMode). We don't want the presentation to disappear
        // merely as a side effect of this.
        //
        // @@ This relies on the bridge arranging for us to receive the
        //    current presentation when we subscribe again. The machine
        //    could have moved on in the meantime, in which case the value
        //    we have here may no longer be current.
        //
        this.#stop ();
        this.#stop = null;
      }
    };
  };

  // React may read the snapshot several times in the course of rendering
  // a component. It expects to get back the same object as long as the
  // external store hasn't changed (it compares the snapshots by identity).
  //
  // This is why we keep the presentation as received from the bridge and
  // return it directly. Initially, before we have received anything from
  // the main process, there is simply no presentation to display.
  //
  readonly current = (): presentation | null => this.#last;

  // Return the function with which the page can act on presentation p.
  //
  sender (p: presentation): send
  {
    // There is a potentially interesting race here. Suppose the user clicks
    // a button at about the same time as the machine moves to another
    // state. By the time the intent reaches the main process, the machine
    // may already be dealing with a different presentation from the one
    // the user was looking at.
    //
    // The generation in the message allows the machine to establish which
    // presentation the intent was formulated against and decide whether
    // it can still act on it.
    //
    // For this to work, we must use the generation of the presentation
    // for which we are constructing the sender here. In particular, we
    // must resist the temptation to look up #last when the returned
    // function is eventually called. Doing so could associate an intent
    // originating from the old page with the generation of a presentation
    // the user hasn't even seen yet.
    //
    // So the presentation displayed by a component and the sender given
    // to that component should always come from the same snapshot.
    //
    return (i) => {this.#bridge.send ({generation: p.generation, intent: i});};
  }
}

export function
usePresentation (ps: presentations): presentation | null
{
  // Let React deal with reading an external value that can change
  // independently of its rendering. In particular, there is a window
  // between reading the presentation during render and establishing the
  // subscription in which the main process could publish another one.
  // useSyncExternalStore() takes care of checking for such a change.
  //
  // Note that both functions we pass here retain their identity for the
  // lifetime of ps. React can render the component again without having
  // to tear down and reestablish the subscription each time.
  //
  return useSyncExternalStore (ps.subscribe, ps.current);
}
