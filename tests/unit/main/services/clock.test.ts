import {
  expect,
  test,
} from "vitest";

import {
  make_clock,
  max_delay_ms,
} from "../../../../xi/main/services/clock";

import type {
  timers,
} from "../../../../xi/main/services/clock";

// Timers that the test runs by hand: run() moves the time to the next
// timer's and calls it.
//
interface pending
{
  readonly at_ms: number;
  readonly f:     () => void;
  cleared:        boolean;
}

interface fake_timers
{
  readonly t:       timers;
  readonly pending: pending[];
  now_ms:           number;
}

function
make_timers (): fake_timers
{
  const ft: fake_timers = {
    t:       {
      now_ms: () => ft.now_ms,
      set:    (f, delay_ms) =>
      {
        const p: pending = {at_ms: ft.now_ms + delay_ms, f, cleared: false};
        ft.pending.push (p);
        return () => {p.cleared = true;};
      },
    },
    pending: [],
    now_ms:  1000,
  };

  return ft;
}

// Run the earliest timer that isn't cleared, if any, and return true if
// there was one.
//
function
run (ft: fake_timers): boolean
{
  const live = ft.pending.filter ((p) => !p.cleared);
  const p    = live.sort ((x, y) => x.at_ms - y.at_ms)[0];

  if (p === undefined)
    return false;

  ft.pending.splice (ft.pending.indexOf (p), 1);
  ft.now_ms = p.at_ms;
  p.f ();
  return true;
}

test ("a time to come fires at that time", () =>
{
  const ft    = make_timers ();
  const fired: number[] = [];

  make_clock (ft.t).at (5000, () => {fired.push (ft.now_ms);});

  expect (fired).toEqual ([]);
  expect (run (ft)).toBe (true);
  expect (fired).toEqual ([5000]);
});

test ("a time that has passed fires at once", () =>
{
  const ft = make_timers ();
  let n    = 0;

  make_clock (ft.t).at (10, () => {n++;});

  expect (ft.pending.map ((p) => p.at_ms)).toEqual ([1000]);
  run (ft);
  expect (n).toBe (1);
});

test ("a time beyond setTimeout's limit is reached in steps", () =>
{
  const ft    = make_timers ();
  const at_ms = 1000 + 2 * max_delay_ms + 7;
  const fired: number[] = [];

  make_clock (ft.t).at (at_ms, () => {fired.push (ft.now_ms);});

  while (run (ft))
    expect (ft.pending.every ((p) => p.at_ms - ft.now_ms <= max_delay_ms))
      .toBe (true);

  expect (fired).toEqual ([at_ms]);
});

test ("a cancelled time never fires", () =>
{
  const ft     = make_timers ();
  let n        = 0;
  const cancel = make_clock (ft.t).at (5000, () => {n++;});

  cancel ();

  expect (run (ft)).toBe (false);
  expect (n).toBe (0);
});

test ("a cancel between steps stops the next one", () =>
{
  const ft     = make_timers ();
  let n        = 0;
  const cancel = make_clock (ft.t).at (1000 + 2 * max_delay_ms,
                                       () => {n++;});

  run (ft);
  cancel ();

  while (run (ft))
    continue;

  expect (n).toBe (0);
});
