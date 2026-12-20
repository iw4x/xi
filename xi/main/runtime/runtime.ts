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

// What the runtime needs in addition to the machine itself (see the
// composition root).
//
// The idea is that the runtime should know how to arrange for something to
// happen without having to know much about how it happens. For example,
// starting an operation amounts to calling run() and arranging for its
// eventual result to make its way back into the machine.
//
export interface runtime_deps<s>
{
  // The machine that the runtime runs, over its state s. The interpretation
  // of this state is entirely up to the machine.
  //
  readonly machine: machine<s>;

  // Start the operation specified by the request under the supplied id.
  // Note that in the case of sign-in this id subsequently identifies the
  // Steam session as well.
  //
  // The operation can start reporting progress as soon as we call run(),
  // including before the call itself returns.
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

// An operation that has been started and whose completion has yet to be
// accounted for by the runtime.
//
// Note that the lifetime of an operation here can extend beyond the lifetime
// of the state that started it. For example, the machine may have moved on
// after asking an operation to stop, with the operation still having some
// work to do before returning its outcome.
//
// We need to keep track of it until that work is finished since, among other
// things, it may still be modifying the installation.
//
interface live_operation
{
  readonly operation:  operation_name;
  readonly class:      operation_class;
  readonly controller: AbortController;

  // This is initially null since we need to register the operation before
  // calling run(). See #start() for details.
  //
  settled:             Promise<void> | null;
}

// The failure we use for an operation that has failed to return an outcome
// according to its contract.
//
const internal: internal_failure = {kind: "internal"};

function
internal_result (n: operation_name): result
{
  // Since the operation has failed, there is no value whose type depends
  // on the operation. This allows us to construct the result without
  // having to handle every operation separately.
  //
  const o: outcome<never, never> = {kind: "failed", failure: internal};

  return {operation: n, outcome: o};
}

// A transition of the machine over s. The effects describe what the runtime
// is to do once the supplied state has become the current state.
//
export interface transition<s>
{
  readonly state:   s;
  readonly effects: readonly effect[];
}

// Run the machine and interpret its effects.
//
// From the machine's point of view, an event results in a single transition.
// The work involved in applying that transition can, in turn, give rise to
// more events. Some of these events may arrive synchronously (for example,
// from an operation that we are in the process of starting).
//
// We arrange for such events to be processed only after the current
// transition has been applied in its entirety. This way the machine can
// always assume that the effects from the preceding transition have been
// issued by the time it receives the next event.
//
// The other responsibility of the runtime is to keep track of work that is
// still outstanding outside the machine. In particular, we may need to
// wait for an operation whose outcome the machine is no longer interested
// in (see #start() and #check_exit()).
//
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

  // The serialized form of the last normal presentation we published.
  //
  #shown:     string | null = null;

  #xi_update: string | null = null;

  // Start with the machine's initial transition (see boot()).
  //
  constructor (deps: runtime_deps<s>, t: transition<s>)
  {
    this.#deps = deps;
    this.#s    = t.state;

    // The initial transition is a bit special in that there is no event
    // associated with it here. Otherwise, we need to apply it under the
    // same conditions as any subsequent transition.
    //
    // In particular, one of its effects may result in a call to dispatch()
    // before we have finished applying the remaining effects. Pretend we
    // are already draining the event queue for the duration of this call
    // so that any such events end up waiting in the queue.
    //
    this.#draining = true;

    try
    {
      this.#apply (t);
    }
    finally
    {
      this.#draining = false;
    }

    // Now that the initial transition has been applied, we can attend to
    // any events that came in as a result of applying it.
    //
    this.#drain ();
  }

  // Return the machine's current state.
  //
  state (): s
  {
    return this.#s;
  }

  // Return the number of operations whose completion we have yet to account
  // for. An operation that has been asked to stop is included in this count
  // until its promise settles.
  //
  live (): number
  {
    return this.#live.size;
  }

  report_update (version: string): void
  {
    // We may receive notification of an Xi update after the machine has
    // reached a point where it will no longer produce presentations for
    // the renderer. For example, the update check may have been in
    // progress at the time the user asked to close Xi and completed
    // after we finished dealing with the request.
    //
    // There is nothing useful we can do with the information at this
    // point. In particular, we don't want the notification to result in
    // another presentation being published after the machine has exited.
    // The same applies if the machine has faulted.
    //
    if (this.#exited || this.#faulted)
      return;

    // The availability of an Xi update is independent of the current
    // step of the installation. All we want to do here is arrange for
    // the renderer to become aware of it so that it can offer the user
    // the possibility of restarting Xi.
    //
    // Note that we retain the version in the machine. If the machine
    // subsequently advances to another step of the installation, we
    // would still like the update to be advertised as part of the new
    // presentation.
    //
    // Since the view itself hasn't changed, we don't need to advance
    // the generation. We can simply publish another presentation for
    // the current generation carrying the newly available information.
    //
    this.#xi_update = version;
    this.#publish ();
  }

  // Deliver an event to the machine.
  //
  dispatch (e: event): void
  {
    // We may still get called after asking the application to exit. For
    // example, there could be a notification already queued for delivery
    // by one of the adapters. There is nothing useful we can do with such
    // an event at this point.
    //
    if (this.#exited)
      return;

    // Always go through the queue, including in the common case where we
    // are going to process the event right away.
    //
    // This way an event raised in the course of processing another event
    // gets appended after whatever is already waiting in the queue.
    //
    this.#queue.push (e);
    this.#drain ();
  }

  // Process the events waiting to be delivered to the machine.
  //
  #drain (): void
  {
    // A call to dispatch() from one of the effects will get us here with
    // #draining already set. The outer invocation will get to the event
    // once it has finished applying the current transition.
    //
    // Note that this covers the entire process of applying a transition,
    // including publishing the resulting presentation.
    //
    if (this.#draining)
      return;

    this.#draining = true;

    try
    {
      // Keep taking events from the queue until there is nothing left.
      // In particular, don't take a snapshot of the queue here since
      // processing one of its events can cause more events to be added
      // to it.
      //
      while (this.#queue.length !== 0)
      {
        const e = this.#queue.shift ();

        if (e === undefined)
          break;

        // We may discover a contract violation partway through draining
        // the queue. From that point on we can no longer rely on the
        // machine to process events correctly (see #fault()).
        //
        // Check this for every event since the preceding one may have
        // been the event that caused us to fault.
        //
        if (this.#faulted)
          this.#process_faulted (e);
        else
          this.#process (e);
      }
    }
    finally
    {
      // Restore this even if something outside the normal machine/operation
      // failure handling throws. Otherwise, subsequent calls to dispatch()
      // would keep adding events to a queue that nobody is draining.
      //
      this.#draining = false;
    }
  }

  #process (e: event): void
  {
    // Work out the transition before doing anything that the transition
    // requests. If step() throws, then there is no transition for us to
    // apply and the runtime still holds the preceding state.
    //
    let t: transition<s>;

    try
    {
      t = this.#deps.machine.step (this.#s, e);
    }
    catch (x)
    {
      // The machine is expected to handle the circumstances represented
      // by the event itself. An exception here means something has gone
      // wrong with the machine's implementation.
      //
      this.#fault (x);
      return;
    }

    // An intent that the machine cannot act on is normally refused by
    // returning the original state with no effects. This can happen, for
    // example, if an intent made it here after the machine had already
    // moved on from the state in which it was issued.
    //
    // It is useful to have a record of this in the log, particularly
    // when trying to work out why pressing something in the UI appeared
    // to have no effect.
    //
    // Note that the identity comparison relies on the machine returning
    // the same state object when refusing an intent.
    //
    // Keep the diagnostic limited to the kind of intent since the intent
    // itself may contain a password (or some other secret).
    //
    if (e.kind === "intent" && t.state === this.#s && t.effects.length === 0)
      this.#deps.log.debug ("intent refused", {kind: e.intent.kind});

    this.#apply (t);
  }

  // Apply a transition returned by the machine.
  //
  #apply (t: transition<s>): void
  {
    // Install the new state before issuing any of its effects. Conceptually,
    // the machine has already made the transition by the time we get here
    // and what remains is for us to carry out the work it requested.
    //
    // In particular, by the time we process an event reporting progress
    // from a newly started operation, the state should already know which
    // operation it is expecting progress from.
    //
    this.#s = t.state;

    try
    {
      // The order of the effects is significant. For example, the machine
      // may depend on an operation having been registered by an earlier
      // effect when issuing a subsequent effect referring to it.
      //
      // Note that carrying out a start effect only starts the operation.
      // Its completion will make its way back to the machine as another
      // event.
      //
      for (const fx of t.effects)
        this.#carry_out (fx);
    }
    catch (x)
    {
      // At this point some of the effects may have already been carried
      // out. There is no general way for us to undo them and restoring
      // the preceding state would give the machine an inaccurate picture
      // of what has happened.
      //
      // Leave the state as it is and retain whatever outstanding work we
      // have registered so that we can wait for it when shutting down.
      //
      this.#fault (x);
      return;
    }

    // Publish the presentation once we have issued all the effects for
    // this transition. Any events raised in the process are still waiting
    // in the queue at this point.
    //
    this.#publish ();

    // A quit effect may have made it possible to exit immediately. We do
    // this check here so that the remaining effects of the transition
    // have had a chance to run before we ask the application to exit.
    //
    this.#check_exit ();
  }

  #carry_out (fx: effect): void
  {
    // Both cancelling and abandoning an operation amount to asking it to
    // stop as far as the runtime is concerned. The distinction between
    // the two belongs to the machine, which knows whether it is still
    // interested in the operation's outcome.
    //
    // In either case we keep the operation registered until its promise
    // settles.
    //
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

  // Start an operation requested by the machine and arrange for its outcome
  // to be delivered back under the supplied operation id.
  //
  #start (op: op_id, rq: request): void
  {
    const c = operation_classes[rq.operation];

    // Each operation is supposed to have a fresh id. In particular, there
    // must never be two operations registered under the same id since we
    // use this id to find the operation when it settles.
    //
    // Consider what would happen if we replaced an existing entry here:
    // the completion of the old operation would remove the new operation
    // from #live and we would subsequently lose track of its lifetime.
    //
    // Note that we only check for reuse of a live id here. We rely on the
    // machine to allocate ids that haven't been used before.
    //
    if (this.#live.has (op))
      throw new contract_error (`operation ${String (op)} started twice`);

    // There can be at most one mutating operation in progress at any
    // given time. The somewhat subtle part here is that the machine may
    // have already stopped referring to an operation which is still
    // running.
    //
    // For example, asking a download operation to stop may leave it with
    // some file system work to finish before it can return its cancelled
    // outcome. Starting another mutating operation during this time could
    // interfere with the work it is finishing.
    //
    // This is why we check the actual outstanding operations here,
    // independently of the state of the machine.
    //
    if (c === "mutating" &&
        [...this.#live.values ()].some ((l) => l.class === "mutating"))
      throw new contract_error (
        `${rq.operation} started while a mutating operation is live`);

    // Register the operation before calling into its implementation. Note
    // that there is a synchronous part to starting an asynchronous
    // operation (for example, it may report its initial progress before
    // returning the promise).
    //
    // At this point we have everything we need to register the operation
    // except for the promise that represents its completion, which we
    // fill in below.
    //
    const l: live_operation = {
      operation:  rq.operation,
      class:      c,
      controller: new AbortController (),
      settled:    null,
    };

    this.#live.set (op, l);

    // Attach the operation's id to each progress notification. The machine
    // can then decide whether the notification is still relevant to its
    // current state.
    //
    // For example, a notification could have been queued just before the
    // operation was abandoned and only make its way here after the
    // machine has moved on. There is no need to try to account for this
    // separately in the runtime since the machine already knows which
    // operation it is interested in.
    //
    // The same applies to a notification that arrives after the operation
    // has returned its outcome, assuming operation ids are never reused.
    //
    const report = (p: download_progress): void =>
    {
      this.dispatch ({kind: "progress", op, progress: p});
    };

    // An operation is expected to report its failure as part of its
    // result. In practice, there is still the possibility of an exception
    // escaping from its implementation.
    //
    // We want to handle this the same way whether the exception escapes
    // from the call to run() itself or causes the returned promise to
    // reject. Convert the former to the latter so that we only have one
    // place below where we need to deal with this.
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

    // Arrange for the operation to be accounted for in both cases. In
    // particular, a rejected promise must still result in the operation
    // being removed from #live since otherwise we would continue waiting
    // for it when shutting down.
    //
    // The promise we keep here represents the processing of the
    // operation's completion as well as the completion of the operation
    // itself.
    //
    l.settled = p.then (
      (r) =>
      {
        // Record a failure before giving the outcome to the machine. The
        // machine may decide that it is no longer interested in this
        // outcome, in which case the log will be the only record of what
        // happened.
        //
        this.#log_failure (r);
        this.#settle (op, r);
      },

      (x: unknown) =>
      {
        // We don't have an outcome to give the machine in this case.
        // Manufacture an internal failure for the operation so that the
        // machine can process its completion in the usual way.
        //
        // The exception itself stays in the log.
        //
        this.#deps.log.error ("operation failed unexpectedly",
                              x,
                              {operation: rq.operation});

        this.#settle (op, internal_result (rq.operation));
      });
  }

  // Record the failure reported by an operation.
  //
  #log_failure (r: result): void
  {
    const o = r.outcome;

    // A cancelled operation is an ordinary outcome of asking it to stop
    // and doesn't warrant a failure diagnostic.
    //
    if (o.kind !== "failed")
      return;

    const f = o.failure;

    // Some failures have a reason that is meaningful in the context of
    // the operation (for example, the reason a sign-in was unsuccessful).
    // Others have a failure code that the user can look up in the log.
    //
    // Include whichever information is available so that we have a
    // diagnostic that corresponds to the failure presented to the user.
    // For a failure with neither, recording its kind will have to do.
    //
    this.#deps.log.warn ("operation failed", "reason" in f
      ? {operation: r.operation, reason: f.reason}
      : "code" in f
        ? {operation: r.operation, code: f.code, class: f.class}
        : {operation: r.operation, kind: f.kind});
  }

  #settle (op: op_id, r: result): void
  {
    // Account for the completion before giving the outcome to the machine.
    //
    // The order here is significant since dispatch() can process the
    // outcome synchronously. In particular, the transition resulting
    // from this outcome may start another mutating operation, which
    // should be allowed to proceed now that this one has finished.
    //
    // Bail out if there is no operation under this id anymore. With the
    // current way of arranging for completion this shouldn't normally
    // happen (a promise can only settle once).
    //
    if (!this.#live.delete (op))
      return;

    this.dispatch ({kind: "outcome", op, result: r});

    // We may have been waiting for this operation to finish in order to
    // exit. Note that the machine may never get to process this outcome
    // if we have faulted, so we need to perform this check independently
    // of anything the machine does with it.
    //
    this.#check_exit ();
  }

  // Ask an outstanding operation to stop.
  //
  #abort (op: op_id): void
  {
    // It is possible for the operation to have finished by the time we
    // get here, with its outcome still waiting in the event queue. In
    // this case the machine may quite legitimately ask us to stop an
    // operation that is no longer in #live.
    //
    // Note that aborting the controller merely communicates the request
    // to stop. The operation remains live until it has returned its
    // outcome and #settle() has accounted for its completion.
    //
    this.#live.get (op)?.controller.abort ();
  }

  #save (ss: session_id, token: secret): void
  {
    // Saving a renewed token is somewhat different from running an
    // operation in that the machine has no use for its outcome. From
    // the machine's point of view it has already done what it needs to
    // do with the notification by requesting that the token be saved.
    //
    // We do, nevertheless, need to keep track of the work here since
    // exiting partway through saving the token could leave the user
    // having to sign in again the next time they start Xi.
    //
    // As with run() above, arrange to handle an exception from the call
    // itself in the same place as a rejection of the returned promise.
    //
    let p: Promise<void>;

    try
    {
      p = this.#deps.tokens.save (ss, token);
    }
    catch (x)
    {
      p = Promise.reject (x instanceof Error ? x : new Error (String (x)));
    }

    // Keep the promise that includes our completion handling. Both paths
    // remove this promise from #saves once there is nothing more for us
    // to do about the save.
    //
    // Note that referring to saved from inside its own completion
    // handlers is safe here since the handlers will only run after the
    // current synchronous execution has finished. By then saved will
    // have been initialized and added to #saves.
    //
    const saved: Promise<void> = p.then (
      () => {this.#saved (saved);},

      (x: unknown) =>
      {
        // A failure to persist the renewed token doesn't invalidate the
        // current Steam session. For now, the consequence for the user
        // is confined to a subsequent sign-in potentially having to be
        // done with credentials again.
        //
        // Leave a diagnostic and consider the save finished so that the
        // failure doesn't prevent us from exiting.
        //
        // @@ Perhaps we should surface this somewhere if it becomes a
        //    sufficiently common problem in practice?
        //
        this.#deps.log.error ("unable to save the renewed token", x);
        this.#saved (saved);
      });

    this.#saves.add (saved);
  }

  #saved (p: Promise<void>): void
  {
    // The save may have been the last outstanding piece of work keeping
    // us from exiting. Since there is no corresponding machine event,
    // there may be no subsequent transition at which to check this.
    //
    this.#saves.delete (p);
    this.#check_exit ();
  }

  // Arrange for a tick event corresponding to the specified time.
  //
  #schedule (at_ms: number): void
  {
    // It is possible for the time to have already passed by the time
    // we get around to scheduling it. There is little point in involving
    // the clock's scheduling machinery in this case.
    //
    // Put the event at the end of the queue so that it gets processed
    // after the current transition. Note that at_ms is the time the
    // machine requested and may differ from the current time.
    //
    if (this.#deps.clock.now_ms () >= at_ms)
    {
      this.#queue.push ({kind: "tick", at_ms});
      this.#drain ();
      return;
    }

    // Keep the cancellation function for as long as the tick is pending.
    // We will need it if the machine asks us to quit before the specified
    // time arrives.
    //
    // Once the clock calls us back there is nothing left to cancel, so
    // remove the entry before delivering the event (which may result in
    // the machine asking us to quit).
    //
    // @@ Note that this assumes clock.at() won't invoke the callback
    //    synchronously, since cancel hasn't been initialized at that
    //    point. This should be part of the clock's contract.
    //
    const cancel = this.#deps.clock.at (at_ms, () =>
    {
      this.#timers.delete (cancel);
      this.dispatch ({kind: "tick", at_ms});
    });

    this.#timers.add (cancel);
  }

  #quit (): void
  {
    // Record the fact that the machine wants us to exit. The actual exit
    // may have to be deferred until the outstanding work has finished
    // (see #check_exit()).
    //
    // Note that the quit effect itself doesn't ask any of the operations
    // to stop. The machine arranges for this separately if necessary,
    // according to what the operation is doing at the time.
    //
    this.#quitting = true;

    // There is no point in waiting for any of the outstanding ticks once
    // we have committed to exiting. We do need to cancel them since they
    // could otherwise keep the underlying event loop alive for quite
    // some time (consider a tick scheduled for the end of a rate limit).
    //
    for (const cancel of this.#timers)
      cancel ();

    this.#timers.clear ();
  }

  // Exit if we have been asked to and there is no outstanding work that
  // needs to finish first.
  //
  #check_exit (): void
  {
    // We get here after applying a transition and whenever some of the
    // outstanding work has finished. In either case it is possible that
    // there is still something we need to wait for.
    //
    // In particular, the fact that the machine no longer refers to any
    // operations doesn't necessarily mean that the installation is in a
    // state in which we can safely terminate the process.
    //
    // Wait for the operations themselves to finish, including any that
    // were abandoned by the machine some time ago. The same goes for
    // any writes to the credential store that we have started.
    //
    if (this.#exited                 ||
        !this.#quitting              ||
        this.#live.size !== 0        ||
        this.#saves.size !== 0)
      return;

    // Set this before calling exit() since the call may itself cause
    // notifications to be delivered to the runtime. From this point on
    // dispatch() will ignore them.
    //
    // This also takes care of subsequent calls to #check_exit() (for
    // example, the one at the end of #settle() if processing the outcome
    // itself already caused us to exit).
    //
    this.#exited = true;
    this.#deps.exit ();
  }

  // Publish the current presentation if there is something new to present.
  //
  #publish (): void
  {
    const v = this.#deps.machine.present (this.#s);

    // Some states have no corresponding presentation. For example, we
    // may need to do some work before we know what to show the user.
    // Leave the preceding presentation alone in this case.
    //
    if (v === null)
      return;

    // Note that a change of state in the machine need not result in a
    // change to the view we present to the renderer. We may, for example,
    // return to the same step with exactly the same information to
    // present to the user as we had the first time around.
    //
    // As far as the machine is concerned, these are two distinct
    // generations. An intent produced during the first visit to the
    // step may still be on its way from the renderer by the time we
    // get here for the second time. We need to be able to distinguish
    // such an intent from one produced during the second visit, even
    // though the page on which the user produced it looked exactly the
    // same in both cases.
    //
    // For this to work the renderer must receive the new generation
    // and associate it with any intents subsequently produced by the
    // new page. If we were to suppress the publication on account of
    // the view being unchanged, the renderer would continue to produce
    // intents carrying the previous generation, which the machine would
    // then discard.
    //
    // So we include the generation in the presentation we are going to
    // compare below.
    //
    // The availability of an Xi update is another piece of information
    // that may change independently of the view. In this case we may
    // need to publish a new presentation without either the view or the
    // generation having changed.
    //
    const g = this.#deps.machine.generation (this.#s);
    const m: presentation = {generation: g,
                             view:       v,
                             xi_update:  this.#xi_update};

    // For now, compare the serialized presentations. Comparing the
    // state objects would tell us very little about whether anything
    // the renderer is interested in has changed.
    //
    // This assumes that the presentation consists of JSON-compatible
    // values and that constructing the same presentation results in the
    // same serialization.
    //
    // @@ If this becomes expensive (in particular, with frequent progress
    //    notifications), we could revisit how we establish whether the
    //    presentation has changed.
    //
    const j = JSON.stringify (m);

    if (j === this.#shown)
      return;

    // Remember what we are publishing before calling out to the
    // presentation adapter.
    //
    this.#shown = j;
    this.#deps.publish (m);
  }

  // Handle a violation of the machine/runtime contract.
  //
  // At this point we can no longer assume that the machine is in a
  // position to take another transition. Show the internal failure
  // (XI-0001) and handle the eventual request to close here in the
  // runtime.
  //
  #fault (x: unknown): void
  {
    this.#deps.log.error ("contract violation", x);

    // Keep the first fault presentation if we somehow encounter another
    // violation after faulting. The additional diagnostic may still be
    // useful in figuring out what went wrong.
    //
    if (this.#faulted)
      return;

    // From now on the event queue is drained by #process_faulted().
    //
    // We keep the outstanding operations registered since some of them
    // may still be running. In particular, it would be unsafe to simply
    // terminate the process on discovering a contract violation partway
    // through modifying the installation.
    //
    this.#faulted = true;

    // Give the fault presentation a fresh generation so that the renderer
    // can distinguish it from the preceding machine presentation. We
    // have to arrange for this ourselves since we aren't going through
    // another machine transition.
    //
    // We publish this directly since the current state may no longer
    // describe a presentation that makes sense in the circumstances.
    //
    this.#deps.publish ({
      generation: make_generation (
        this.#deps.machine.generation (this.#s) + 1),
      view:       this.#deps.machine.fault (this.#s),
      xi_update:  null,
    });
  }

  #process_faulted (e: event): void
  {
    // Once faulted, there is very little we can safely do in response to
    // an event. The one thing we do need to accommodate is the user's
    // request to close Xi, which can come from the window itself or
    // from the fault view.
    //
    const closing = e.kind === "close" ||
                    (e.kind === "intent" && e.intent.kind === "request_close");

    // In particular, there is no need to do anything with progress or
    // outcome events here. The runtime accounts for the completion of
    // an operation independently of whether its outcome is subsequently
    // processed by the machine (see #settle()).
    //
    if (!closing)
      return;

    // Ordinarily the machine decides which operations to ask to stop
    // when closing. Since we cannot consult it anymore, ask every
    // outstanding operation to stop.
    //
    // An operation that cannot be cancelled is expected to finish what
    // it is doing and return its outcome in due course. We will continue
    // to wait for it in the usual way.
    //
    for (const l of this.#live.values ())
      l.controller.abort ();

    // From here the normal exit machinery should suffice. In particular,
    // completion of the last outstanding operation (or token save) will
    // cause us to exit without any further involvement of the machine.
    //
    this.#quit ();
    this.#check_exit ();
  }
}
