import {
  contract_error,
  unreachable,
} from "../../shared/contract-error";

import {
  make_generation,
} from "../../shared/message";

import {
  operation_classes,
} from "../core/effect";

import type {
  presentation,
} from "../../shared/message";

import type {
  secret,
} from "../../shared/secret";

import type {
  clock,
  download_progress,
  internal_failure,
  logger,
  op_id,
  operation_class,
  outcome,
  session_id,
} from "../core/contract";

import type {
  effect,
  operation_name,
  request,
} from "../core/effect";

import type {
  event,
  result,
} from "../core/event";

import type {
  machine,
} from "../core/machine";

// What the runtime gets from outside the machine (see the composition
// root).
//
export interface runtime_deps<s>
{
  // The machine that the runtime runs, over its state s.
  //
  readonly machine: machine<s>;

  // Start the operation that the request names, under its id (a sign-in's
  // id is also its session's).
  //
  readonly run: (
    op:     op_id,
    rq:     request,
    sig:    AbortSignal,
    report: (p: download_progress) => void
  ) => Promise<result>;

  readonly steam:   {submit_code (ss: session_id, code: secret): void};
  readonly tokens:  {save (ss: session_id, token: secret): Promise<void>};
  readonly clock:   clock;
  readonly publish: (m: presentation) => void;
  readonly focus:   () => void;
  readonly exit:    () => void;
  readonly log:     logger;
}

// An operation that the runtime holds until its promise settles, whatever
// the machine thinks of it by then.
//
interface live_operation
{
  readonly operation:  operation_name;
  readonly class:      operation_class;
  readonly controller: AbortController;
  settled:             Promise<void> | null;    // Once run() has returned.
}

// The failure of an operation that didn't keep its contract: its promise
// rejected, or starting it threw. The outcome is generic in the operation,
// and one that has never succeeded nor been cancelled is an outcome of
// every operation.
//
const internal: internal_failure = {kind: "internal"};

function
internal_result (n: operation_name): result
{
  const o: outcome<never, never> = {kind: "failed", failure: internal};
  return {operation: n, outcome: o};
}

// The runtime: it holds the machine's state, gives it one event at a time,
// carries out the effects, and publishes the view.
//
// Note that an event raised while another one is processed (by an effect,
// synchronously) waits in the queue, so step() is never reentered.
//
// A transition of the machine over s: its next state and the effects.
//
export interface transition<s>
{
  readonly state:   s;
  readonly effects: readonly effect[];
}

export class runtime<s>
{
  readonly #deps:   runtime_deps<s>;
  readonly #queue:  event[] = [];
  readonly #live:   Map<op_id, live_operation> = new Map ();
  readonly #saves:  Set<Promise<void>> = new Set ();
  readonly #timers: Set<() => void> = new Set ();

  #s:         s;
  #draining = false;
  #faulted  = false;
  #quitting = false;
  #exited   = false;
  #shown:     string | null = null;

  // Start with the machine's first transition (see boot()).
  //
  constructor (deps: runtime_deps<s>, t: transition<s>)
  {
    this.#deps = deps;
    this.#s    = t.state;

    this.#draining = true;

    try
    {
      this.#apply (t);
    }
    finally
    {
      this.#draining = false;
    }

    this.#drain ();
  }

  // The machine's current state.
  //
  state (): s
  {
    return this.#s;
  }

  // Return the number of operations that haven't settled yet.
  //
  live (): number
  {
    return this.#live.size;
  }

  // Give the machine an event.
  //
  dispatch (e: event): void
  {
    if (this.#exited)
      return;

    this.#queue.push (e);
    this.#drain ();
  }

  // Process the queued events, unless we are processing one already, in
  // which case the loop below gets to them.
  //
  #drain (): void
  {
    if (this.#draining)
      return;

    this.#draining = true;

    try
    {
      while (this.#queue.length !== 0)
      {
        const e = this.#queue.shift ();

        if (e === undefined)
          break;

        if (this.#faulted)
          this.#process_faulted (e);
        else
          this.#process (e);
      }
    }
    finally
    {
      this.#draining = false;
    }
  }

  #process (e: event): void
  {
    let t: transition<s>;

    try
    {
      t = this.#deps.machine.step (this.#s, e);
    }
    catch (x)
    {
      this.#fault (x);
      return;
    }

    // A refused intent changes nothing. Log it by its kind only, since some
    // intents carry credentials.
    //
    if (e.kind === "intent" && t.state === this.#s && t.effects.length === 0)
      this.#deps.log.debug ("intent refused", {kind: e.intent.kind});

    this.#apply (t);
  }

  // Store the state, carry out the effects in order, publish the view if it
  // changed, and exit if it is time.
  //
  #apply (t: transition<s>): void
  {
    this.#s = t.state;

    try
    {
      for (const fx of t.effects)
        this.#carry_out (fx);
    }
    catch (x)
    {
      this.#fault (x);
      return;
    }

    this.#publish ();
    this.#check_exit ();
  }

  #carry_out (fx: effect): void
  {
    switch (fx.kind)
    {
      case "start":       this.#start (fx.op, fx.request); break;
      case "cancel":
      case "abandon":     this.#abort (fx.op); break;
      case "submit_code": this.#deps.steam.submit_code (fx.op, fx.code); break;
      case "save_token":  this.#save (fx.session, fx.token); break;
      case "schedule":    this.#schedule (fx.at_ms); break;
      case "focus":       this.#deps.focus (); break;
      case "quit":        this.#quit (); break;
      default:            unreachable (fx);
    }
  }

  // Start the operation and keep it until its promise settles. Its outcome
  // comes back as an event under the id the machine gave it.
  //
  #start (op: op_id, rq: request): void
  {
    const c = operation_classes[rq.operation];

    // At most one mutating operation is live (whatever the machine thinks of
    // it), and an id is never reused.
    //
    if (this.#live.has (op))
      throw new contract_error (`operation ${String (op)} started twice`);

    if (c === "mutating" &&
        [...this.#live.values ()].some ((l) => l.class === "mutating"))
      throw new contract_error (
        `${rq.operation} started while a mutating operation is live`);

    // Register the operation before starting it, since it may report its
    // progress while it starts.
    //
    const l: live_operation = {
      operation:  rq.operation,
      class:      c,
      controller: new AbortController (),
      settled:    null,
    };

    this.#live.set (op, l);

    // Progress that comes after the outcome is dropped by the machine,
    // since no state owns the operation by then.
    //
    const report = (p: download_progress): void =>
    {
      this.dispatch ({kind: "progress", op, progress: p});
    };

    // An operation that throws instead of returning its promise broke its
    // contract the same way as one whose promise rejects.
    //
    let p: Promise<result>;

    try
    {
      p = this.#deps.run (op, rq, l.controller.signal, report);
    }
    catch (x)
    {
      p = Promise.reject (x instanceof Error ? x : new Error (String (x)));
    }

    l.settled = p.then (
      (r) =>
      {
        this.#log_failure (r);
        this.#settle (op, r);
      },
      (x: unknown) =>
      {
        this.#deps.log.error ("operation failed unexpectedly",
                              x,
                              {operation: rq.operation});
        this.#settle (op, internal_result (rq.operation));
      });
  }

  // Log a failed outcome, so that the code the user sees has its line in
  // the log.
  //
  #log_failure (r: result): void
  {
    const o = r.outcome;

    if (o.kind !== "failed")
      return;

    const f = o.failure;

    this.#deps.log.warn ("operation failed", "reason" in f
      ? {operation: r.operation, reason: f.reason}
      : "code" in f
        ? {operation: r.operation, code: f.code, class: f.class}
        : {operation: r.operation, kind: f.kind});
  }

  #settle (op: op_id, r: result): void
  {
    if (!this.#live.delete (op))
      return;

    this.dispatch ({kind: "outcome", op, result: r});
    this.#check_exit ();
  }

  // Ask the operation to stop. The machine may have asked for this before
  // the outcome that it hasn't processed yet arrived, in which case the
  // operation is gone already.
  //
  #abort (op: op_id): void
  {
    this.#live.get (op)?.controller.abort ();
  }

  #save (ss: session_id, token: secret): void
  {
    let p: Promise<void>;

    try
    {
      p = this.#deps.tokens.save (ss, token);
    }
    catch (x)
    {
      p = Promise.reject (x instanceof Error ? x : new Error (String (x)));
    }

    const saved: Promise<void> = p.then (
      () => {this.#saved (saved);},
      (x: unknown) =>
      {
        this.#deps.log.error ("unable to save the renewed token", x);
        this.#saved (saved);
      });

    this.#saves.add (saved);
  }

  #saved (p: Promise<void>): void
  {
    this.#saves.delete (p);
    this.#check_exit ();
  }

  // Ask the clock for a tick, which comes through the queue right away for
  // a time that has passed.
  //
  #schedule (at_ms: number): void
  {
    if (this.#deps.clock.now_ms () >= at_ms)
    {
      this.#queue.push ({kind: "tick", at_ms});
      this.#drain ();
      return;
    }

    const cancel = this.#deps.clock.at (at_ms, () =>
    {
      this.#timers.delete (cancel);
      this.dispatch ({kind: "tick", at_ms});
    });

    this.#timers.add (cancel);
  }

  #quit (): void
  {
    this.#quitting = true;

    for (const cancel of this.#timers)
      cancel ();

    this.#timers.clear ();
  }

  // Exit once quitting and nothing is left to wait for.
  //
  #check_exit (): void
  {
    if (this.#exited                 ||
        !this.#quitting              ||
        this.#live.size !== 0        ||
        this.#saves.size !== 0)
      return;

    this.#exited = true;
    this.#deps.exit ();
  }

  // Publish the view, if there is one and it changed.
  //
  #publish (): void
  {
    const v = this.#deps.machine.present (this.#s);

    if (v === null)
      return;

    const g = this.#deps.machine.generation (this.#s);
    const m: presentation = {generation: g, view: v};
    const j = JSON.stringify (m);

    if (j === this.#shown)
      return;

    this.#shown = j;
    this.#deps.publish (m);
  }

  // A contract violation: show XI-0001 and wait for a close request, which
  // stops every operation and exits once they have settled.
  //
  #fault (x: unknown): void
  {
    this.#deps.log.error ("contract violation", x);

    if (this.#faulted)
      return;

    this.#faulted = true;
    this.#deps.publish ({
      generation: make_generation (
        this.#deps.machine.generation (this.#s) + 1),
      view:       this.#deps.machine.fault (this.#s),
    });
  }

  #process_faulted (e: event): void
  {
    const closing = e.kind === "close" ||
                    (e.kind === "intent" && e.intent.kind === "request_close");

    if (!closing)
      return;

    for (const l of this.#live.values ())
      l.controller.abort ();

    this.#quit ();
    this.#check_exit ();
  }
}
