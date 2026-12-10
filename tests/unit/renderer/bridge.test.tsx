import {
  expect,
  test,
} from "vitest";

import {
  presentations,
} from "../../../xi/renderer/bridge";

import {
  make_generation,
} from "../../../xi/shared/message";

import type {
  bridge,
} from "../../../xi/renderer/bridge";

// A bridge of the test: the presentations it delivers, the messages sent,
// and how many subscribe and stop.
//
interface fake
{
  readonly b:       bridge;
  readonly sent:    unknown[];
  readonly counts:  {subscribed: number; stopped: number};
  deliver (p: unknown): void;
}

function
make_fake (): fake
{
  const sent: unknown[] = [];
  const counts = {subscribed: 0, stopped: 0};
  let listener: ((p: unknown) => void) | null = null;

  return {
    sent,
    counts,
    deliver: (p): void =>
    {
      if (listener !== null)
        listener (p);
    },
    b:       {
      send:      (m): void => {sent.push (m);},
      subscribe: (f): (() => void) =>
      {
        counts.subscribed++;
        listener = f;
        return () => {counts.stopped++; listener = null;};
      },
    },
  };
}

const welcome = {generation: make_generation (4), view: {kind: "welcome"}};

test ("listeners share one subscription, which ends with the last", () =>
{
  const f  = make_fake ();
  const ps = new presentations (f.b);
  let calls = 0;

  const a = ps.subscribe (() => {calls++;});
  const b = ps.subscribe (() => {calls++;});

  f.deliver (welcome);

  expect (f.counts.subscribed).toBe (1);
  expect (calls).toBe (2);
  expect (ps.current ()).toEqual (welcome);

  a ();
  expect (f.counts.stopped).toBe (0);
  b ();
  expect (f.counts.stopped).toBe (1);
});

test ("an intent goes with its presentation's generation", () =>
{
  const f  = make_fake ();
  const ps = new presentations (f.b);

  ps.sender ({generation: make_generation (4), view: {kind: "welcome"}}) (
    {kind: "begin"});

  expect (f.sent).toEqual ([{generation: 4, intent: {kind: "begin"}}]);
});
