import {
  contract_error,
  unreachable,
} from "../../shared/contract-error";

import {
  make_generation,
} from "../../shared/message";

import {
  advance,
  launch,
  outcome_of,
  to_failure,
} from "./step";

import type {
  client,
  failure,
  progress,
  view,
} from "../../shared/view";

import type {
  installation,
  load_value,
  op_id,
  outcome,
  target,
} from "./contract";

import type {
  effect,
} from "./effect";

import type {
  event,
} from "./event";

import type {
  machine,
} from "./machine";

import type {
  counters,
} from "./state";

// The machine used when Xi is started with --play <client>, normally by
// one of the shortcuts created as part of the installation.
//
// The idea here is that starting the game should require no interaction
// with Xi in the common case. We load the installation record, establish
// whether the installed builds are still those selected by the user's
// channel (taking into account a release hold), update the installation
// if necessary, and start the requested client. Once the client has been
// started, there is nothing else for Xi to do.
//
// There is one complication here: we can be started this way without
// having an installation that is ready to play. For example, the user
// could have interrupted an update at a point where we need to recover
// the installation before doing anything else with it. In this case we
// arrange for the composition root to run the main machine, which already
// knows how to deal with such situations.
//
// Note that the two machines run independently. The play machine first
// finishes running and the composition root then starts the main machine.
// In particular, we don't attempt to construct a state of the main
// machine from what we have learned here.
//
// The same rules apply here as in the main machine. A transition is
// computed entirely from the current state and the event being handled.
// Anything that needs to happen outside the machine is described by an
// effect for the runtime to carry out. A contract_error indicates that
// something has gone wrong with the implementation of this arrangement.
//

// The operation to repeat if the user chooses to retry a failed attempt
// to start the game.
//
// We remember where we failed so that we can pick up from there. For
// example, if we have already established that the installation is
// current and only failed to start the client, there is little point in
// checking the channel again.
//
export type play_retry = "check" | "update" | "launch";

export type play_phase =
  | {readonly kind: "play_loading"; readonly op: op_id<"disposable">}

  // We have an installation that appears ready to play according to its
  // record and are establishing what should currently be installed.
  //
  // The operation can be abandoned at any point since resolving a target
  // has no effect on the installation.
  //
  | {readonly kind:         "play_checking";
     readonly installation: installation;
     readonly op:           op_id<"disposable">}

  // The target selected by the channel differs from what we have
  // installed and we are bringing the installation up to date.
  //
  // We keep the installation as it was passed to the update operation.
  // Among other things, this gives us something against which to compare
  // the installation subsequently loaded if the update fails (see
  // play_failed below).
  //
  // The progress is initially unknown. We will get a value for it once
  // the operation has established how much work there is to do.
  //
  | {readonly kind:         "play_updating";
     readonly installation: installation;
     readonly op:           op_id<"mutating">;
     readonly progress:     progress | null}

  // We have decided which installation to play and have asked the runtime
  // to start the client from it.
  //
  // Note that starting a client is a mutating operation as far as the
  // runtime is concerned. Once requested, it has an externally observable
  // effect that we cannot simply disregard when closing Xi.
  //
  | {readonly kind:         "launching";
     readonly installation: installation;
     readonly op:           op_id<"mutating">}

  // Something went wrong on the way to starting the client. Besides the
  // failure itself, we remember enough about the attempt to let the user
  // retry it.
  //
  // Whether the user can proceed with the installation they already have
  // depends on where we failed. In particular, after a failed update we
  // need to load the installation record again before we can offer to
  // start the game. The update could have failed after making changes to
  // the installation that will need to be recovered first.
  //
  // The load member identifies this additional operation for as long as
  // it is outstanding. During this time play_anyway is false.
  //
  | {readonly kind:         "play_failed";
     readonly installation: installation;
     readonly failure:      failure;
     readonly retry:        play_retry;
     readonly play_anyway:  boolean;
     readonly load:         op_id<"disposable"> | null}

  // We are in the process of leaving play mode. The operations in live
  // have to finish before we can let the runtime quit.
  //
  // At present there can be at most one such operation in play mode. We
  // use the same representation as in the main machine so that the rules
  // for waiting for operations during shutdown are expressed in much the
  // same way in both places.
  //
  | {readonly kind: "play_closing"; readonly live: readonly op_id[]}

  // We cannot proceed with starting the game from the installation we
  // found (if any). We quit this instance of the runtime and let the
  // composition root run the main machine.
  //
  // Note that onboarding has no corresponding renderer view here. The
  // main machine will decide what the user needs to see once it has
  // loaded the installation record for itself.
  //
  | {readonly kind: "onboarding"};

export interface play_state
{
  readonly counters: counters;

  // The client selected when entering play mode. It remains the same
  // throughout the lifetime of this machine, including any subsequent
  // attempts to start it.
  //
  readonly client:   client;

  readonly phase:    play_phase;
}

export interface play_transition
{
  readonly state:   play_state;
  readonly effects: readonly effect[];
}

// Return the initial state of the play machine together with the effect
// that gets things going.
//
export function
play_boot (c: client): play_transition
{
  // We use the same counters as the main machine, though there is
  // currently no use for the choice counter in play mode. Keeping the
  // counters in the same form allows us to use the common machinery for
  // starting operations and advancing the view generation.
  //
  // Note that these counters belong to this run of the machine. If we
  // subsequently end up running the main machine, its counters will be
  // initialized afresh.
  //
  const cs: counters = {
    next_op:     0,
    generation:  make_generation (0),
    next_choice: 0,
  };

  // There is little we can assume about the installation at this point.
  // The fact that we were started with --play (potentially from a shortcut
  // we created ourselves) tells us nothing about the current state of the
  // installation.
  //
  // So start by loading the record, much as we would on a normal startup.
  // Once we have the result we can decide whether play mode is applicable
  // to what we found.
  //
  const started = launch (cs, "disposable", {operation: "load"});

  return {state:   {counters: started.counters,
                    client:   c,
                    phase:    {kind: "play_loading", op: started.op}},
          effects: [started.effect]};
}

// Return a transition that leaves everything as it was.
//
function
stay (s: play_state): play_transition
{
  // There are quite a few situations where we have to disregard an event
  // that was perfectly valid at the time it was produced. For example,
  // an intent may arrive from a view that we have since replaced, or we
  // may receive the outcome of an operation that we have since abandoned.
  //
  // In such cases there should be no observable change to the machine,
  // including its generation.
  //
  return {state: s, effects: []};
}

// Return the transition to the specified phase.
//
function
go (s: play_state,
    cs: counters,
    p: play_phase,
    fx: readonly effect[]): play_transition
{
  // As in the main machine, we associate a generation with the context
  // in which the renderer can send us intents. Changing the kind of the
  // phase normally means that this context has changed and that intents
  // sent from the previous view are no longer applicable.
  //
  // Note that some changes within a phase can have the same implication.
  // For example, establishing that the user can play after a failed
  // update makes another intent available without changing the phase's
  // kind. Such cases have to advance the generation explicitly (see the
  // handling of the load outcome in play_failed).
  //
  // The counters passed by the caller may already account for an operation
  // that we are about to start as part of this transition. We must preserve
  // that advancement when changing the generation.
  //
  return {
    state:   {...s,
              counters: p.kind === s.phase.kind ? cs : advance (cs),
              phase:    p},
    effects: fx,
  };
}

// Return true if the two targets describe the same installation.
//
function
same_target (a: target, b: target): boolean
{
  // A target describes the selection under which an installation was
  // made. In particular, two channels could happen to select exactly the
  // same builds at some point, but an installation made from one channel
  // still has a different target from one made from the other.
  //
  // Much the same applies to the release hold. We need to account for it
  // here since it determines how the installation is to be brought up to
  // date the next time around.
  //
  // As far as the builds themselves are concerned, we compare the build
  // identifiers. The version assigned to a build may change when it is
  // promoted to another channel without changing any of its contents.
  //
  // @@ This assumes that builds in a target are always arranged in a
  //    canonical order. If we start constructing targets from sources
  //    that don't maintain this property, we will need to normalize them
  //    or compare the component-to-build mappings here.
  //
  return a.channel === b.channel                             &&
         (a.hold?.build ?? null) === (b.hold?.build ?? null) &&
         a.builds.length === b.builds.length                 &&
         a.builds.every ((x, n) =>
         {
           const y = b.builds[n];
           return y !== undefined && x.component === y.component &&
                  x.build === y.build;
         });
}

// Return the target that describes what is currently installed.
//
function
installed_target (i: installation): target
{
  // The installation can have a target that describes where we intend to
  // end up and an installed target that describes what we have at the
  // moment. These can differ if, for example, we have started the process
  // of moving the installation to another release.
  //
  // For the purposes of deciding whether we need to update the game, it
  // is the latter that interests us. In the absence of a separate installed
  // target we use the installation's target.
  //
  return i.installed ?? i.target;
}

// Return the installation if its record describes one that is ready to
// play, and null otherwise.
//
function
ready_to_play (v: load_value): installation | null
{
  // Start with the state of the record itself. We need a successfully
  // loaded record from which we can establish that the installation is in
  // a suitable state.
  //
  // The presence of a journal is sufficient reason to leave things to the
  // main machine. The record may still describe an installed game, but we
  // have evidence of an operation whose commit may have been interrupted.
  // Until that is dealt with, we cannot rely on the files being in the
  // state described by the record.
  //
  if (v.record.kind !== "loaded" || v.journal)
    return null;

  // We can now look at the installation itself. As far as play mode is
  // concerned, the installation procedure must have run to completion.
  //
  // In particular, the game's files may all have been put in place before
  // the procedure finishes creating the shortcuts. We leave such an
  // installation to the main machine so that it can finish what it was
  // doing.
  //
  // Note that this is a check of the recorded state of the installation.
  // We are not establishing here that every file belonging to it is
  // present and has the expected contents.
  //
  const i = v.record.record.installation;

  return i !== null && i.phase === "installed" && !i.shortcuts.pending
    ? i
    : null;
}

// Establish the target currently selected for the installation.
//
function
check (s: play_state, i: installation): play_transition
{
  // Resolve the target using the selection stored in the installation.
  // In particular, starting the game must respect a release hold that
  // the user has previously established. It would be quite surprising
  // if starting the game from a shortcut were to undo that choice.
  //
  // We keep i in the phase so that we can compare the result of the
  // resolution with what we actually have installed once the operation
  // completes.
  //
  // Note that we don't need to modify the installation for the purposes
  // of resolving its target, so we can leave this operation behind should
  // the user decide to close Xi.
  //
  const started = launch (s.counters, "disposable", {
    operation: "resolve",
    input:     {channel: i.target.channel, hold: i.target.hold},
  });

  return go (s, started.counters,
             {kind: "play_checking", installation: i, op: started.op},
             [started.effect]);
}

// Bring the installation up to date with its selected channel.
//
function
update (s: play_state, i: installation): play_transition
{
  // At this point we normally know that the target selected by the
  // channel differs from the installed one. We could have established
  // this just now or we could be retrying an update that previously
  // failed.
  //
  // Note that we pass the channel selection to the update operation and
  // let it establish the target to install for this particular attempt.
  // The result of the earlier resolution is not carried through to the
  // update. For example, the channel could have moved again in the time
  // between a failed update and the user choosing to retry it.
  //
  // From this point on we have an operation that can make changes to the
  // installation. If the user closes Xi, we will have to wait for the
  // operation to reach a point at which we can safely leave it.
  //
  const started = launch (s.counters, "mutating", {
    operation:    "update",
    installation: i,
    to:           {channel: i.target.channel, hold: i.target.hold},
  });

  // Keep the original installation around until we know the outcome of
  // the update. If the update succeeds, we will get the new installation
  // from it. If it fails, we may need the original installed target to
  // establish whether we can still start the game (see fail()).
  //
  // We don't have any progress to show yet. In particular, we may not
  // know how much needs to be downloaded until the update operation has
  // done its preparatory work.
  //
  return go (s, started.counters,
             {kind:         "play_updating",
              installation: i,
              op:           started.op,
              progress:     null},
             [started.effect]);
}

// Start the requested client from the specified installation.
//
function
start (s: play_state, i: installation): play_transition
{
  // The caller has decided that this is the installation from which to
  // start the game. This could be the installation we initially loaded,
  // the result of a successful update, or the installation that the user
  // has explicitly chosen to play after a failure.
  //
  // The choice of client comes from the invocation of Xi and has been
  // carried in the machine's state up to this point.
  //
  // We leave the actual mechanics of starting the client to the operation.
  // In particular, the machine doesn't need to know how a particular
  // client is started on the host on which we are running.
  //
  const started = launch (s.counters, "mutating", {
    operation:    "launch",
    installation: i,
    client:       s.client,
  });

  // Wait for the outcome of the launch before quitting. Among other
  // things, this allows the operation to report that it was unable to
  // start the client, in which case we can let the user retry it.
  //
  return go (s, started.counters,
             {kind: "launching", installation: i, op: started.op},
             [started.effect]);
}

// Enter the failed phase, retaining enough information to let the user
// retry the operation that failed.
//
function
fail (s: play_state,
      i: installation,
      f: failure,
      r: play_retry): play_transition
{
  // A failed update is somewhat special in that we don't necessarily know
  // what we have installed anymore.
  //
  // Consider, for example, an update that fails downloading one of the
  // objects it needs. We would expect the previously installed game to
  // still be playable in this case. An update that fails partway through
  // putting the new files in place is a different matter. We may have to
  // recover the installation before we can start anything from it.
  //
  // The installation we have in the machine is from before the update
  // was attempted and so cannot tell us which situation we are in. Load
  // the record again and use what the operation has left on disk to make
  // this determination.
  //
  if (r === "update")
  {
    const started = launch (s.counters, "disposable", {operation: "load"});

    // We can already show the update failure to the user. The additional
    // load is only for establishing whether we can offer another way of
    // proceeding, so there is no need to delay presenting the failure
    // until it has completed.
    //
    // For the time being, though, don't offer to play. The load outcome
    // handler will make that choice available if it finds that the
    // previously installed target is still in place.
    //
    return go (s, started.counters,
               {kind:         "play_failed",
                installation: i,
                failure:      f,
                retry:        r,
                play_anyway:  false,
                load:         started.op},
               [started.effect]);
  }

  // If we failed to resolve the target, then we haven't done anything to
  // the installation. We can still offer to start the game from what we
  // loaded at startup. For example, this allows the user to play when the
  // CDN is temporarily unreachable.
  //
  // There is no corresponding choice after a failed launch. We have
  // already tried to start the requested client from the installation in
  // question, so the applicable choice here is to retry that attempt.
  //
  return go (s, s.counters,
             {kind:         "play_failed",
              installation: i,
              failure:      f,
              retry:        r,
              play_anyway:  r === "check",
              load:         null},
             []);
}

// The possible outcomes of an operation that is still owned by the
// phase from which it was started.
//
type settled<v> =
  | {readonly kind: "done"; readonly value: v}
  | {readonly kind: "failed"; readonly failure: failure};

function
settled<v> (o: outcome<v, failure>, what: string): settled<v>
{
  // We do a couple of things here that would otherwise have to be done
  // at every place where we handle an operation's outcome.
  //
  // A failed operation is to be reported to the user in terms of the
  // failure representation used by views. Convert it here so that the
  // callers can concentrate on what to do about the failure.
  //
  // The cancellation case deserves some explanation. We only request
  // cancellation when closing play mode. By the time the outcome of
  // such an operation arrives, the machine should already be in
  // play_closing, where it waits for the operation to finish without
  // going through this function.
  //
  // If we get a cancellation here, then either the operation was
  // cancelled without us asking for it or we have got something wrong
  // in the way we transfer responsibility for the operation to the
  // closing phase. Neither is a failure we expect the user to deal with.
  //
  switch (o.kind)
  {
    case "done":      return o;
    case "failed":    return {kind: "failed", failure: to_failure (o.failure)};
    case "cancelled": throw new contract_error (`${what} cancelled`);
    default:          return unreachable (o);
  }
}

// Enter (or remain in) the closing phase, quitting once there are no
// outstanding operations that we have to wait for.
//
function
wait (s: play_state,
      live: readonly op_id[],
      fx: readonly effect[]): play_transition
{
  // We use this both when first deciding to close play mode and as the
  // operations we are waiting for subsequently finish.
  //
  // In the former case the caller may have supplied effects that arrange
  // for outstanding operations to be abandoned or cancelled. In the latter
  // case we will normally have no additional effects to carry out until
  // the last operation has finished.
  //
  // Note that quit comes after any effects supplied by the caller. For
  // example, if the only outstanding operation is disposable, we want
  // to abandon it before asking the runtime to quit.
  //
  return go (s, s.counters, {kind: "play_closing", live},
             live.length === 0 ? [...fx, {kind: "quit"}] : fx);
}

// Arrange for play mode to finish running.
//
function
close (s: play_state): play_transition
{
  const p = s.phase;

  // What we need to do before quitting depends primarily on the kind of
  // operation, if any, that the current phase has outstanding.
  //
  // A disposable operation can be left behind. Once abandoned, we no
  // longer expect to make use of anything it produces and there is no
  // reason to keep Xi running on its account.
  //
  // For a mutating operation we need to wait until it has finished with
  // whatever it was doing. Merely requesting cancellation doesn't
  // establish this, so we transfer responsibility for the operation to
  // the closing phase and wait for its outcome there.
  //
  switch (p.kind)
  {
    case "play_closing":
    case "onboarding":
    {
      // We have already undertaken to leave this machine. In particular,
      // another request to close should neither issue duplicate
      // cancellation requests nor interfere with the eventual handover
      // to the main machine.
      //
      return stay (s);
    }
    case "play_loading":
    case "play_checking":
    {
      // Neither loading the record nor resolving a target requires us to
      // leave the installation at some particular point before quitting.
      //
      return wait (s, [], [{kind: "abandon", op: p.op}]);
    }
    case "play_updating":
    case "launching":
    {
      // The operation may already have made changes that it needs to
      // finish dealing with. Ask it to stop and retain its identifier so
      // that we know which outcome we have to wait for.
      //
      // Note that the operation could have finished by the time the
      // runtime processes the cancellation request. This is fine. For
      // the purposes of closing, we are interested in the fact that it
      // has finished.
      //
      return wait (s, [p.op], [{kind: "cancel", op: p.op}]);
    }
    case "play_failed":
    {
      // The operation that failed has already finished. The only thing
      // we could still have outstanding here is the additional load
      // following a failed update, and we can abandon that.
      //
      return wait (s, [], p.load === null
        ? []
        : [{kind: "abandon", op: p.load}]);
    }
    default:
      return unreachable (p);
  }
}

// Handle an intent received from the renderer.
//
function
step_intent (s: play_state,
             e: Extract<event, {kind: "intent"}>): play_transition
{
  const p  = s.phase;
  const it = e.intent;

  // By the time an intent arrives here, the renderer may have been
  // showing a view that no longer corresponds to the machine's state
  // when it sent the intent.
  //
  // Consider, for example, the user pressing the retry button twice in
  // quick succession. Having processed the first intent, we could already
  // be running the operation that the second intent is asking us to retry.
  // The generation lets us establish that the second intent came from the
  // previous view.
  //
  // Once we have undertaken to leave the machine we don't accept any
  // further intents, irrespective of their generation.
  //
  if (p.kind === "play_closing" ||
      p.kind === "onboarding"   ||
      e.generation !== s.counters.generation)
    return stay (s);

  // Closing is applicable to any of the remaining phases. Deal with it
  // here so that the code below only has to consider intents specific
  // to play mode.
  //
  if (it.kind === "request_close")
    return close (s);

  // The only choices the user currently gets to make in play mode are
  // those following a failed attempt to start the game. In the normal
  // course of things we proceed from one operation to the next without
  // any interaction with the renderer.
  //
  if (p.kind !== "play_failed")
    return stay (s);

  // We may still have the load outstanding that we started following a
  // failed update. If the user chooses to retry the update, there is no
  // longer any use for the result of this load.
  //
  // Prepare the effects for leaving it behind, but only include them in
  // a transition that actually takes us out of the failed phase. For
  // example, receiving play_anyway before we have established that it
  // is available should leave the load running.
  //
  // We arrange for the abandonment to come before the effects that start
  // whatever we are going to do next.
  //
  const left: effect[] = p.load === null
    ? []
    : [{kind: "abandon", op: p.load}];

  const then = (t: play_transition): play_transition =>
    ({state: t.state, effects: [...left, ...t.effects]});

  switch (it.kind)
  {
    case "retry":
    {
      // Pick up from where the previous attempt failed. There is no need
      // to go through the initial loading and checking phases again for
      // every kind of failure.
      //
      // Note that retrying an update can happen before the additional load
      // following its failure has finished. In particular, the update
      // operation needs to be able to deal with the state in which its
      // previous invocation left the installation.
      //
      // @@ Verify that the update operation establishes the current state
      //    of the installation for itself when retried this way. We are
      //    passing it the installation as it was before the failed update.
      //
      switch (p.retry)
      {
        case "check":  return then (check (s, p.installation));
        case "update": return then (update (s, p.installation));
        case "launch": return then (start (s, p.installation));
        default:       return unreachable (p.retry);
      }
    }
    case "play_anyway":
    {
      // The renderer can ask us to do this, but the decision as to whether
      // we can proceed this way belongs to the machine.
      //
      // In particular, after a failed update the fact that we have an
      // installation in this phase does not by itself mean that it is
      // still playable. Wait until we have established this from the
      // subsequently loaded record.
      //
      return p.play_anyway ? then (start (s, p.installation)) : stay (s);
    }
    default:
    {
      // An otherwise valid intent may have no meaning in this machine
      // (for example, an intent associated with installing the game in
      // the main machine).
      //
      return stay (s);
    }
  }
}

// Handle the outcome of an operation.
//
function
step_outcome (s: play_state,
              e: Extract<event, {kind: "outcome"}>): play_transition
{
  const p = s.phase;

  // In each phase we start by establishing whether the outcome belongs
  // to an operation for which the phase is currently responsible.
  //
  // Note that checking the kind of the operation alone would be
  // insufficient here. For example, we may have abandoned a load and
  // subsequently started another one. An outcome from the first load
  // must have no bearing on what we do with the second.
  //
  // Once we have established that this is the operation we are expecting,
  // a mismatch between the expected operation and the kind of result it
  // produced is a violation of the operation contract (see outcome_of()).
  //
  switch (p.kind)
  {
    case "play_loading":
    {
      if (e.op !== p.op)
        return stay (s);

      // We can only proceed in play mode if we have managed to load an
      // installation that appears ready to play.
      //
      // If the load failed, or if what we loaded requires some attention
      // before the game can be started, leave things to the main machine.
      // It already has the machinery for dealing with the various states
      // in which we can find the installation on startup.
      //
      // In particular, there is no need to report a failed load here and
      // then potentially report it again once the main machine starts.
      // Let the latter load the record and decide what to show.
      //
      const o = settled (outcome_of (e.result, "load"), "load");

      const i = o.kind === "done" ? ready_to_play (o.value) : null;

      // Note that the onboarding phase serves as the indication to the
      // composition root that we need to run the main machine after this
      // instance of the runtime has finished.
      //
      return i !== null
        ? check (s, i)
        : go (s, s.counters, {kind: "onboarding"}, [{kind: "quit"}]);
    }

    case "play_checking":
    {
      if (e.op !== p.op)
        return stay (s);

      const o = settled (outcome_of (e.result, "resolve"), "resolve");

      // Failure to establish what should be installed doesn't necessarily
      // prevent us from playing what we already have. Let the user decide
      // whether they want to retry the check or proceed without it.
      //
      if (o.kind === "failed")
        return fail (s, p.installation, o.failure, "check");

      // We now know which target the installation's channel selection
      // resolves to. Compare it with the target that is actually installed
      // (the installation may have a separate intended target).
      //
      // If we already have the selected target, there is nothing further
      // to be done before starting the client. Otherwise arrange to bring
      // the installation up to date first.
      //
      // Note that the installation passed to start() here is the one we
      // loaded. The resolution operation hasn't made any changes to it.
      //
      return same_target (o.value.target, installed_target (p.installation))
        ? start (s, p.installation)
        : update (s, p.installation);
    }

    case "play_updating":
    {
      if (e.op !== p.op)
        return stay (s);

      const o = settled (outcome_of (e.result, "update"), "update");

      // On failure we retain the installation from before the update and
      // arrange to establish whether its installed target is still in
      // place. See fail() for why we need to go through the additional
      // load in this case.
      //
      if (o.kind === "failed")
        return fail (s, p.installation, o.failure, "update");

      // A successful update gives us the installation as it now stands.
      // In particular, we must use this value when starting the client
      // since the installation carried in the phase predates the update.
      //
      // There is no need to load the record or check the channel again
      // here. We have just successfully installed the target selected
      // by the update operation.
      //
      return start (s, o.value);
    }

    case "launching":
    {
      if (e.op !== p.op)
        return stay (s);

      const o = settled (outcome_of (e.result, "launch"), "launch");

      // The client couldn't be started. Retain the installation so that
      // the user can retry the launch without having to go through the
      // update check again.
      //
      if (o.kind === "failed")
        return fail (s, p.installation, o.failure, "launch");

      // At this point we have accomplished what Xi was started for.
      //
      // Note that the launch operation has already finished as far as the
      // runtime is concerned. We have no reason to keep Xi running for
      // the lifetime of the game, nor are there any outstanding operations
      // that we have to wait for before quitting.
      //
      return wait (s, [], []);
    }

    case "play_failed":
    {
      // The only operation that can be outstanding in this phase is the
      // load we start following a failed update. Any other outcome is
      // of no interest to us here.
      //
      if (e.op !== p.load)
        return stay (s);

      // What we are trying to establish here is whether the update left
      // us with the installation from which we originally intended to
      // start the game.
      //
      // For this to be the case, we need to have found an installation
      // that is ready to play according to its record and whose installed
      // target matches that of the installation prior to the update.
      //
      // In particular, finding the old target in the record is insufficient
      // if there is a journal left behind by the update. This is accounted
      // for by ready_to_play().
      //
      // If the load itself failed, then we don't have the information
      // necessary to offer to play the game. We leave play_anyway false
      // and continue reporting the original update failure to the user.
      //
      const o = settled (outcome_of (e.result, "load"), "load");

      const i = o.kind === "done" ? ready_to_play (o.value) : null;

      const anyway = i !== null &&
                     same_target (installed_target (i),
                                  installed_target (p.installation));

      // Note that we don't replace the installation carried in the failed
      // phase with the one we have just loaded. The latter is used here
      // to establish whether the original installed target is still in
      // place.
      //
      // @@ Is comparing the installed targets sufficient for continuing
      //    to use the original installation value? If an update can
      //    change information used by the launch operation without
      //    changing the installed target, then presumably we should use
      //    the freshly loaded installation for play_anyway.
      //
      // There is another subtlety here concerning the generation. If we
      // have established that the game can still be played, there is now
      // an additional choice available to the user. We need a new view
      // generation to reflect this, even though we remain in the same
      // phase.
      //
      // If we couldn't establish this, then nothing has changed as far
      // as the renderer is concerned and we can keep the generation.
      // In either case the load has finished and we clear its identifier.
      //
      return {state:   {...s,
                        counters: anyway ? advance (s.counters) : s.counters,
                        phase:    {...p, play_anyway: anyway, load: null}},
              effects: []};
    }

    case "play_closing":
    {
      // Once in this phase, we are only interested in whether the
      // operations we had to wait for have finished.
      //
      // In particular, we mustn't carry on with the normal handling of
      // an operation that happens to succeed after we have asked it to
      // stop. For example, a successful update received here shouldn't
      // cause us to start the game.
      //
      // The outcome, whatever it may be, establishes that we no longer
      // have to wait for this operation. Remove it from the set of
      // outstanding operations and quit if that was the last one.
      //
      if (!p.live.includes (e.op))
        return stay (s);

      return wait (s, p.live.filter ((op) => op !== e.op), []);
    }

    case "onboarding":
    {
      // There is nothing left for this machine to do. The main machine
      // will establish the state of the installation once it is started.
      //
      return stay (s);
    }

    default:
      return unreachable (p);
  }
}

// Compute the next state of the play machine and the effects to carry out
// as a result of receiving an event.
//
export function
play_step (s: play_state, e: event): play_transition
{
  // We use the same event type as the main machine since both machines
  // are run by the same runtime. As a result, there are some events that
  // are applicable to both machines and some that we don't expect to
  // see in play mode at all.
  //
  switch (e.kind)
  {
    case "intent":          return step_intent (s, e);
    case "outcome":         return step_outcome (s, e);
    case "close":           return close (s);

    // There is already an instance of Xi dealing with the installation.
    // Bring its window to the user's attention without disturbing what
    // this instance is currently doing.
    //
    // In particular, the client with which we entered play mode remains
    // the client we are going to start.
    //
    case "second_instance": return {state: s, effects: [{kind: "focus"}]};

    case "progress":
    {
      const p = s.phase;

      // The update is currently the only operation whose progress we
      // have occasion to show in play mode.
      //
      // As with an operation's outcome, we need to establish that the
      // event belongs to the particular invocation that the current
      // phase is responsible for. For example, we don't want a progress
      // notification from a failed update to make its way into the view
      // of the next attempt.
      //
      // We stop accepting progress as soon as we leave play_updating,
      // including when entering the closing phase.
      //
      if (p.kind !== "play_updating" || e.op !== p.op)
        return stay (s);

      // Receiving progress changes what we show the user without changing
      // the context in which they can interact with the machine.
      //
      // In particular, we deliberately leave the generation alone here.
      // Otherwise a request to close sent from the update view could
      // become obsolete every time we receive another progress
      // notification.
      //
      // We only retain the information about progress that the play view
      // has occasion to show.
      //
      return {state:   {...s,
                        phase: {...p,
                                progress: {done:  e.progress.done,
                                           total: e.progress.total}}},
              effects: []};
    }

    case "guard":
    case "token":
    case "tick":
    {
      // There is no operation in play mode that initiates a Steam sign-in
      // and we don't schedule any events here.
      //
      // Getting one of these events would suggest that we have started
      // an operation that doesn't belong in this machine or that the
      // runtime has somehow carried over something from another run of
      // a machine.
      //
      // Treat this as a violation of the contract between the machine
      // and the runtime so that we have a chance of finding out how it
      // happened.
      //
      throw new contract_error (`${e.kind} in play mode`);
    }

    default:
      return unreachable (e);
  }
}

// Construct the renderer view corresponding to the current state of the
// play machine.
//
export function
play_present (s: play_state): view | null
{
  const p = s.phase;
  const client = s.client;

  // As in the main machine, we construct the view explicitly from the
  // information the renderer needs for the phase in question. The rest
  // of the machine's state remains private to the main process.
  //
  // Note that there needn't be a one-to-one correspondence between the
  // machine's phases and the views we show. Some distinctions we make
  // internally are of little interest to the user.
  //
  switch (p.kind)
  {
    case "play_loading":
    case "play_checking":
    {
      // From the user's perspective we are checking whether the game is
      // ready to be started. This encompasses loading the installation
      // record and establishing whether we have the appropriate builds
      // installed.
      //
      // There is little to be gained from showing a separate view for
      // loading the record, which will normally finish in a short time.
      //
      // Note that the two phases still have separate generations even
      // though the views we construct for them have the same kind.
      //
      return {kind: "play_checking", client};
    }

    case "play_updating":
    {
      // We may initially have no progress information for the update.
      // Preserve that distinction in the view so that the renderer can
      // show indeterminate progress until the operation gives us
      // something more useful to show.
      //
      return {kind: "play_updating", client, progress: p.progress};
    }

    case "launching":
      return {kind: "launching", client};

    case "play_failed":
    {
      // The renderer needn't know which operation we will repeat if the
      // user chooses to retry. We have retained that information in the
      // phase and will deal with it when handling the intent.
      //
      // Similarly, whether we are still loading the record following a
      // failed update is an implementation detail. As far as the renderer
      // is concerned, the additional choice becomes available once we
      // have established that the game can still be started.
      //
      return {kind:        "play_failed",
              client,
              failure:     p.failure,
              play_anyway: p.play_anyway};
    }

    case "play_closing":
      return {kind: "play_closing", client};

    case "onboarding":
    {
      // We are about to hand things over to the main machine. There is no
      // view for this phase since the next thing the user needs to see is
      // for that machine to decide.
      //
      return null;
    }

    default:
      return unreachable (p);
  }
}

// The play machine as seen by the runtime.
//
// The runtime is parameterized with the machine it is to run and needn't
// know anything about the state particular to play mode. We provide it
// with the same interface as the main machine.
//
export const play_machine: machine<play_state> = {
  step:       play_step,
  present:    play_present,
  generation: (x) => x.counters.generation,

  // Construct the view to show if something goes wrong with the running
  // of the machine itself.
  //
  // Note that an ordinary failure of an operation is handled as part of
  // the machine's transitions and doesn't end up here. At this point we
  // may no longer be able to rely on the machine proceeding according to
  // its usual rules.
  //
  // In particular, we cannot make any promises about the state of the
  // installation, so don't offer to play it.
  //
  fault:      (x) => ({kind:        "play_failed",
                       client:      x.client,
                       failure:     {code: "XI-0001", class: "other"},
                       play_anyway: false}),
};
