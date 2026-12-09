import type {
  clock,
} from "../core/contract";

// The longest delay setTimeout() takes: a longer one overflows and fires
// right away.
//
export const max_delay_ms = 2 ** 31 - 1;

// The timer functions the clock uses, which a test replaces. set() returns
// a function that clears the timer.
//
export interface timers
{
  now_ms (): number;
  set (f: () => void, delay_ms: number): () => void;
}

export const system_timers: timers = {
  now_ms: () => Date.now (),
  set:    (f, delay_ms) =>
  {
    const h = setTimeout (f, delay_ms);
    return () => {clearTimeout (h);};
  },
};

// Return the clock on the timers. A time further away than setTimeout()
// takes is reached in steps, each re-arming the timer.
//
export function
make_clock (t: timers = system_timers): clock
{
  return {
    now_ms: () => t.now_ms (),

    at: (at_ms, f) =>
    {
      let clear = (): void => {};

      const arm = (): void =>
      {
        const d = at_ms - t.now_ms ();

        clear = d > max_delay_ms
          ? t.set (arm, max_delay_ms)
          : t.set (f, Math.max (d, 0));
      };

      arm ();

      return () => {clear ();};
    },
  };
}
