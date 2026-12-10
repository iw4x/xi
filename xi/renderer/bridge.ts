import {
  useSyncExternalStore,
} from "react";

import type {
  intent,
} from "../shared/intent";

import type {
  presentation,
} from "../shared/message";

// The page's way to the main process, which the preload exposes as
// window.xi.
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

// Send an intent from the presentation on screen.
//
export type send = (i: intent) => void;

// The latest presentation, kept for React to read: it subscribes once and
// keeps the value between renders.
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
    this.#listeners.add (f);

    // The main process publishes presentations, which the page doesn't
    // decode: a malformed one is the machine's bug, not the page's input.
    //
    this.#stop ??= this.#bridge.subscribe ((p) =>
    {
      this.#last = p as presentation;

      for (const l of this.#listeners)
        l ();
    });

    return () =>
    {
      this.#listeners.delete (f);

      if (this.#listeners.size === 0 && this.#stop !== null)
      {
        this.#stop ();
        this.#stop = null;
      }
    };
  };

  readonly current = (): presentation | null => this.#last;

  // Return the function that sends an intent from the presentation p.
  //
  sender (p: presentation): send
  {
    return (i) => {this.#bridge.send ({generation: p.generation, intent: i});};
  }
}

export function
usePresentation (ps: presentations): presentation | null
{
  return useSyncExternalStore (ps.subscribe, ps.current);
}
