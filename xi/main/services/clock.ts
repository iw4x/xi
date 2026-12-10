import type {
  clock,
} from "../core/contract";

// The largest delay we can pass to setTimeout(), which represents the
// delay as a signed 32-bit integer (about 24.8 days). Note that Node
// treats a delay greater than this as a delay of 1 ms, which is rather
// unfortunate for a timer that is supposed to expire in the distant
// future.
//
export const max_delay_ms = 2 ** 31 - 1;

// The underlying timer machinery on top of which we implement the clock.
// We keep this separate so that a test can advance time and arrange for
// the corresponding timers to expire without having to actually wait.
//
// The function returned by set() cancels the timer.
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
    // Keep the timer handle in the returned function. As far as the clock
    // is concerned, all it needs to know about a timer once it has been
    // armed is how to cancel it.
    //
    const h = setTimeout (f, delay_ms);
    return () => {clearTimeout (h);};
  },
};

// Return a clock implemented in terms of the supplied timers. The time
// passed to at() is an absolute time on the same time scale as now_ms().
//
// We may need several underlying timers to get to the requested time,
// depending on how far in the future it is. From the caller's perspective
// this is still a single timer with a single cancellation function.
//
export function
make_clock (t: timers = system_timers): clock
{
  return {
    now_ms: () => t.now_ms (),

    at: (at_ms, f) =>
    {
      // There is a slight complication with cancellation. The underlying
      // timer that we initially arm may have already expired by the time
      // the caller gets around to cancelling it (think of a timer whose
      // expiration is several months away). In this case there will be
      // another timer waiting for us somewhere along the way to at_ms.
      //
      // So what we need to keep here is the cancellation function for
      // whichever timer is currently armed. Every invocation of arm()
      // replaces it, and the function we return to the caller accesses
      // it by reference.
      //
      let clear = (): void => {};

      const arm = (): void =>
      {
        // Calculate how much time is left every time we get here. In
        // particular, if we are called by one of the intermediate timers,
        // then we may have been called somewhat later than anticipated
        // (for example, the machine could have been suspended in the
        // meantime). Since we have the absolute expiration time, there
        // is no need to keep track of how much of the original delay we
        // have supposedly waited.
        //
        const d = at_ms - t.now_ms ();

        // If the remaining delay is too large for the underlying timer,
        // then wait for as long as it allows and come back here to see
        // how much time is left. Eventually we should get to a point
        // where a single timer can take us the rest of the way, at
        // which point we arrange for it to call f().
        //
        // Note that the requested time may already be in the past,
        // including on the initial invocation of arm(). We still go
        // through the timer machinery in this case (with a delay of
        // zero) so that f() is called asynchronously, after at() has
        // returned its cancellation function.
        //
        // @@ The final timer doesn't re-check the absolute time before
        //    calling f(). If the system clock is adjusted backwards
        //    after we have armed it, then f() may be called before
        //    at_ms according to now_ms(). Do we care about this for
        //    the kinds of deadlines we currently use the clock for?
        //
        clear = d > max_delay_ms
          ? t.set (arm, max_delay_ms)
          : t.set (f, Math.max (d, 0));
      };

      arm ();

      // Note that we must return a function that calls clear() at the
      // time of cancellation. Returning clear itself would give the
      // caller the cancellation function for the first underlying timer,
      // which may have long since expired by then.
      //
      return () => {clear ();};
    },
  };
}
