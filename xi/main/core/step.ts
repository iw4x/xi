import {
  contract_error,
  expect,
  unreachable,
} from "../../shared/contract-error";

import {
  make_drive_id,
  make_release_id,
} from "../../shared/intent";

import {
  make_generation,
} from "../../shared/message";

import {
  make_op_id,
} from "./contract";

import {
  operation_classes,
} from "./effect";

import type {
  channel,
} from "../../shared/intent";

import type {
  failure,
  shortcut_choice,
  sign_in_failure,
} from "../../shared/view";

import type {
  download_progress,
  installation,
  internal_failure,
  load_value,
  op_id,
  operation_class,
  outcome,
  plan_value,
  resolve_input,
  resolve_value,
  session_id,
  sign_in_value,
  survey_value,
} from "./contract";

import type {
  effect,
  operation_name,
  request,
} from "./effect";

import type {
  event,
  outcome_map,
  result,
  result_of,
  secured_intent,
} from "./event";

import type {
  close_after,
  counters,
  offered_drive,
  offered_release,
  phase,
  planned,
  ready_fields,
  retry,
  state,
  steam_access,
} from "./state";

// The implementation of the machine.
//
// The idea here is that we should be able to determine what Xi does next
// from its current state and the event that caused it to do something.
// Any work that involves the outside world is described in terms of
// effects which the runtime carries out once it has adopted the new
// state.
//
// Note that the distinction between an event that we are no longer
// interested in and an event that could not have been produced by a
// correctly functioning runtime is fairly significant here. For example,
// we can quite legitimately get the outcome of a sign-in that we have
// abandoned in the meantime. Getting the outcome of a download under the
// id of the sign-in that we are still waiting for, on the other hand,
// would indicate a bug.
//
// We deal with the former by returning the state as it was and with the
// latter by throwing contract_error. In particular, a failure to carry
// out an operation is something we expect to get as an event and to deal
// with as part of the normal operation of the machine.
//
export interface transition
{
  // The state the runtime is to adopt before carrying out any of the
  // effects below. This ordering is significant since an effect may
  // start an operation whose events refer to the new state's operation
  // id.
  //
  readonly state: state;

  // The work the runtime is to carry out upon adopting the state. An
  // empty sequence is quite common since some transitions merely change
  // what is shown to the user.
  //
  readonly effects: readonly effect[];
}

// How the current instance of Xi came to be running.
//
// This is something the composition root establishes before starting the
// machine. In particular, on Linux we may be running from an AppImage
// which the user has just downloaded. In this case there may already be
// an installed copy of Xi which is in a better position to manage the
// installation.
//
export type boot_mode =
  // We are running the installed copy and can proceed with loading its
  // state.
  //
  | {readonly kind: "installed"}

  // There is no installed copy of Xi. The destination is where we would
  // install it should the user agree to do so.
  //
  | {readonly kind: "install_xi"; readonly destination: string}

  // There is an installed copy which should take over from this instance.
  //
  | {readonly kind: "hand_over"};

// Return the initial state of the machine together with whatever work
// needs to be done before we can proceed.
//
export function
boot (b: boot_mode): transition
{
  // Start all the counters afresh. Their values identify things in the
  // context of this running instance of the machine and there is no
  // reason to preserve them across invocations of Xi.
  //
  const cs: counters = {
    next_op:     0,
    generation:  make_generation (0),
    next_choice: 0,
  };

  switch (b.kind)
  {
    case "installed":
    {
      // At this point we don't yet know whether there is an installation
      // to manage. The load operation will tell us what was left by the
      // previous invocation, if any, and we will decide where to go from
      // there (see settle_load()).
      //
      const started = launch (cs, "disposable", {operation: "load"});

      return {state:   {counters: started.counters,
                        phase:    {kind: "starting", op: started.op}},
              effects: [started.effect]};
    }
    case "install_xi":
    {
      // There is nothing to do until the user agrees to install Xi.
      // In particular, starting the machine in this mode shouldn't
      // result in us making any changes to the user's system.
      //
      return {state:   {counters: cs,
                        phase:    {kind:        "install_xi",
                                   destination: b.destination}},
              effects: []};
    }
    case "hand_over":
    {
      // We can go ahead with the handover without involving the user
      // since there is already an installed copy.
      //
      // Note that we treat this as a mutating operation. We want to know
      // whether the other instance was successfully started before
      // allowing this one to go away.
      //
      const started = launch (cs, "mutating", {operation: "hand_over"});

      return {state:   {counters: started.counters,
                        phase:    {kind: "handing_over", op: started.op}},
              effects: [started.effect]};
    }
    default:
      return unreachable (b);
  }
}

// Process one event.
//
// We dispatch on the kind of event here since the rules for accepting an
// event depend to a large extent on where it came from. See the respective
// functions for the details.
//
export function
step (s: state, e: event): transition
{
  switch (e.kind)
  {
    case "intent":          return step_intent (s, e);
    case "outcome":         return step_outcome (s, e);
    case "progress":        return step_progress (s, e);
    case "guard":           return step_guard (s, e);
    case "token":           return step_token (s, e);
    case "qr":              return step_qr (s, e);
    case "tick":            return step_tick (s, e);

    // A close originating from the runtime is independent of what we are
    // currently showing in the window. In particular, we may receive
    // one before there is a view from which the user could request it.
    //
    case "close":           return close (s, {kind: "quit"});

    // We are the instance that is already running. Bring its window up
    // and carry on with whatever we were doing.
    //
    case "second_instance": return {state: s, effects: [{kind: "focus"}]};

    default:                return unreachable (e);
  }
}

// Return a transition that leaves everything as it was.
//
// We use this quite liberally for events that are perfectly legitimate
// in themselves but which have no meaning in the current state. Note
// that we preserve the state object here, including its counters.
//
function
stay (s: state): transition
{
  return {state: s, effects: []};
}

// Go to the specified phase using the supplied counters.
//
// The counters may already have been advanced in the process of preparing
// the effects, for example, by claiming an operation id with launch().
//
function
go (s: state,
    cs: counters,
    p: phase,
    fx: readonly effect[]): transition
{
  // A change of phase normally means that the user is now being asked
  // to do something different. There may still be an intent on its way
  // from the previous view and we need some way of telling it apart
  // from an intent originating from the new one.
  //
  // Note that the converse doesn't quite hold: we can change what the
  // user is being offered without changing the kind of phase. The code
  // responsible for such a change calls advance() explicitly.
  //
  // In particular, there is no need to invalidate a view every time we
  // update some information shown in it (download progress being the
  // obvious example).
  //
  return {
    state:   {counters: p.kind === s.phase.kind ? cs : advance (cs), phase: p},
    effects: fx,
  };
}

// Invalidate intents originating from the current generation of the view.
//
// This is useful when we stay in the same kind of phase but change the
// choices available to the user. For example, having fetched the release
// history, we now have some releases which the user can choose.
//
export function
advance (cs: counters): counters
{
  // Preserve the other counters. Their advancement is independent of the
  // lifetime of a particular view.
  //
  return {...cs, generation: make_generation (cs.generation + 1)};
}

// The result of preparing an operation to be started by the runtime.
//
export interface launch<c extends operation_class>
{
  // The id which the new phase will use to refer to the operation.
  //
  readonly op: op_id<c>;

  // The counters after claiming the id. Use these when preparing any
  // subsequent operations as part of the same transition.
  //
  readonly counters: counters;

  // The effect which actually asks the runtime to start the operation.
  //
  readonly effect: effect;
}

// Prepare an operation.
//
// Note that there is no operation running as a result of calling this
// function. It is only when the runtime processes the returned effect
// that the operation comes into existence outside the machine.
//
export function
launch<c extends operation_class> (cs: counters,
                                   c: c,
                                   rq: request): launch<c>
{
  // The class of an operation determines what we are allowed to do with
  // it when we are no longer interested in its outcome.
  //
  // For example, we can abandon a request for the release history and
  // get on with something else immediately. Doing the same with an
  // operation that is in the process of changing the installation
  // could leave us with two such operations running concurrently.
  //
  // Since the caller supplies the class separately from the request,
  // make sure the two agree before giving the caller a suitably typed
  // operation id.
  //
  expect (operation_classes[rq.operation] === c,
          `${rq.operation} is a ${c} operation`);

  // Operation ids are never reused during the lifetime of the machine.
  // This lets us drop an event from an abandoned operation without
  // running the risk of mistaking it for an event from a subsequent
  // invocation of the same operation.
  //
  const op = make_op_id<c> (cs.next_op);

  // The caller is expected to put op in the new state and to return the
  // effect along with it. The runtime will adopt that state before
  // starting the operation, so by the time it can produce any events
  // we already know which phase owns it.
  //
  return {
    op,
    counters: {...cs, next_op: cs.next_op + 1},
    effect:   {kind: "start", op, request: rq},
  };
}

// Return the failure in the form in which it can be shown to the user.
//
export function
to_failure (f: failure | internal_failure): failure
{
  // An internal failure is something for which the runtime couldn't
  // produce an ordinary operation failure. At this level there is
  // little we can do with the details of what went wrong, so give it
  // the generic internal failure code.
  //
  // An ordinary failure already has the information the view needs.
  //
  return "kind" in f ? {code: "XI-0002", class: "other"} : f;
}

function
to_sign_in_failure (f: sign_in_failure | internal_failure): sign_in_failure
{
  // The sign-in form makes use of the more detailed account of why an
  // attempt failed. For an internal failure we don't know enough to
  // suggest that there is anything wrong with the supplied credentials.
  //
  return "kind" in f
    ? {reason: "other", failure: to_failure (f)}
    : f;
}

// Establish that the result belongs to an operation of the specified
// kind. This gives outcome_of() the narrowing necessary to return the
// corresponding outcome type.
//
function
reports<n extends operation_name> (r: result,
                                   n: n): r is result & result_of<n>
{
  return r.operation === n;
}

// Get the outcome of the operation which the caller knows to have been
// started under this id.
//
export function
outcome_of<n extends operation_name> (r: result,
                                      n: n): outcome_map[n]
{
  // Note that by the time we get here the caller has established that
  // the id in the event is one that the current phase owns.
  //
  // The runtime remembers the request associated with an operation id
  // and reports its outcome accordingly. If the kind of operation
  // doesn't match, then either the phase is keeping the wrong id or the
  // runtime has associated the result with the wrong operation. There
  // is no sensible way for the machine to proceed in either case.
  //
  if (!reports (r, n))
    throw new contract_error (`${n} outcome instead of ${r.operation}`);

  return r.outcome;
}

// Process an intent originating from a view of the machine.
//
function
step_intent (s: state, e: Extract<event, {kind: "intent"}>): transition
{
  const p  = s.phase;
  const it = e.intent;

  // Before looking at what the user is asking us to do, establish that
  // the intent originated from the view in which we are currently
  // prepared to accept it.
  //
  // Consider, for example, two clicks on the button that starts a
  // download. By the time we get to the second click we may already
  // have started the download and be showing something quite different
  // in the window.
  //
  // Note that starting has no view from which an intent could
  // originate. Once we have started closing, the only events of
  // interest to us are those that allow us to finish closing.
  //
  if (p.kind === "starting"            ||
      p.kind === "closing"             ||
      e.generation !== s.counters.generation)
    return stay (s);

  // Closing is common to the views and we deal with it here to avoid
  // having to repeat it in each phase's handling of intents. Whether
  // we can actually close immediately depends on the operations the
  // phase owns (see close()).
  //
  if (it.kind === "request_close")
    return close (s, {kind: "quit"});

  if (it.kind === "restart_xi")
    return p.kind === "removing" ? stay (s) : close (s, {kind: "restart"});

  // The generation check above establishes which view the intent
  // refers to. We still need to establish whether the requested action
  // makes sense in that view.
  //
  // In particular, the renderer cannot authorize an action simply by
  // constructing an intent that describes it.
  //
  switch (p.kind)
  {
    case "unreadable":
    {
      // We couldn't establish what was left by the previous invocation
      // of Xi. The user may have rectified whatever prevented us from
      // reading it, so offer to try loading it again.
      //
      if (it.kind !== "retry")
        return stay (s);

      return load (s);
    }
    case "damaged":
    {
      if (it.kind !== "start_over")
        return stay (s);

      // By the time the store reports a damaged record it has already
      // set the file aside. There is consequently nothing further to
      // do with the old record as part of starting over.
      //
      // Note that the Steam credentials are independent of the
      // installation record. We may still have a usable saved token
      // even though we couldn't make sense of the installation.
      //
      return go (s, s.counters, {kind: "welcome", saved: p.saved}, []);
    }
    case "welcome":
    {
      if (it.kind !== "begin")
        return stay (s);

      // If we have a token saved from a previous invocation, see if
      // we can sign in with it before asking the user for credentials
      // again.
      //
      // Note that the account here is the account associated with the
      // saved token. The token itself is dealt with by the service and
      // doesn't need to become part of the machine's state.
      //
      // Should Steam refuse the token, settle_sign_in() will take us
      // to the sign-in form with the account already filled in.
      //
      if (p.saved !== null)
      {
        const started = launch (s.counters, "disposable", {
          operation: "sign_in",
          input:     {kind: "token"},
        });

        return go (s, started.counters, {kind:    "signing_in",
                                         op:      started.op,
                                         account: p.saved,
                                         resume:  null}, [started.effect]);
      }

      // This appears to be a first sign-in. There is no account to
      // suggest and no previous failure to explain to the user.
      //
      return go (s, s.counters, {kind:             "sign_in",
                                 account:          null,
                                 previous_failure: null,
                                 resume:           null}, []);
    }
    case "sign_in":
    {
      // The decoding of the intent has established that we have a
      // non-empty account name and password. Whether the credentials
      // are any good is, of course, something Steam will have to tell
      // us.
      //
      if (it.kind === "sign_in")
      {
        const started = launch (s.counters, "disposable", {
          operation: "sign_in",
          input:     {kind:     "password",
                      account:  it.account,
                      password: it.password},
        });

        // Keep the account around in case we need to show the form
        // again. The password is passed to the operation in the
        // request and we have no further use for it here.
        //
        // Note that we may be signing in to continue an installation
        // that was interrupted. Carry resume forward so that upon
        // signing in we know whether there is an existing installation
        // to continue with.
        //
        return go (s, started.counters, {kind:    "signing_in",
                                         op:      started.op,
                                         account: it.account,
                                         resume:  p.resume}, [started.effect]);
      }

      // Let the user switch to QR authentication, retaining whatever
      // information brought us to the sign-in page. In particular, if we
      // are here as part of resuming an installation, we will still need
      // to resume that same installation once the sign-in completes.
      //
      if (it.kind === "sign_in_qr")
        return sign_in_qr (s, p.account, p.resume);

      // If we have ended up on the sign-in page after trying a saved token
      // and the user now goes back to the welcome page, presumably they
      // want to choose the account themselves.
      //
      // In this case we should forget about the saved account as far as
      // the welcome page is concerned. Otherwise, pressing Begin would
      // get us back to trying the same token and potentially back to the
      // same sign-in page.
      //
      // We only allow this during the initial installation. If we are
      // resuming an installation, there is already an installation record
      // associated with the operation and we have to get back to dealing
      // with it once we have authenticated.
      //
      if (it.kind === "go_back" && p.resume === null)
        return go (s, s.counters, {kind: "welcome", saved: null}, []);

      return stay (s);
    }
    case "signing_in_qr":
    {
      // At this point we have a QR authentication operation in progress.
      // There is nothing for the user to do on our side to advance it
      // since the remaining interaction takes place in the Steam app.
      //
      // The one thing they can still do here is change their mind about
      // authenticating with a QR code and go back to the regular sign-in
      // page.
      //
      if (it.kind !== "go_back")
        return stay (s);

      // Note that going back from this page means abandoning the current
      // authentication operation. The user may already have scanned the
      // challenge and could conceivably approve it after we have returned
      // to the sign-in page.
      //
      // So abandon the operation as part of the transition. We retain the
      // account information we had before initiating QR authentication
      // since this is what we would have presented to the user had they
      // stayed on the sign-in page in the first place.
      //
      // There is no previous failure to report here. As far as we know,
      // nothing went wrong with the authentication; the user simply chose
      // to discontinue it.
      //
      return go (s, s.counters, {kind:             "sign_in",
                                 account:          p.account,
                                 previous_failure: null,
                                 resume:           p.resume},
                 [{kind: "abandon", op: p.op}]);
    }
    case "qr_failed":
    {
      // Regardless of how we got here (an expired challenge, a declined
      // sign-in, etc), trying again amounts to starting another QR
      // authentication operation.
      //
      // Note that there is no attempt to recover the previous challenge.
      // We go through the same process of establishing an authentication
      // session and obtaining a challenge as we did initially.
      //
      if (it.kind === "retry")
        return sign_in_qr (s, p.account, p.resume);

      // This is similar to going back from signing_in_qr above except
      // that the authentication operation has already completed with a
      // failure, so there is no outstanding operation for us to abandon
      // here.
      //
      // We don't carry the failure over to the regular sign-in page since
      // it pertains to the QR authentication which the user has now
      // decided to give up on. The credentials they are about to specify
      // have yet to be tried.
      //
      if (it.kind === "go_back")
        return go (s, s.counters, {kind:             "sign_in",
                                   account:          p.account,
                                   previous_failure: null,
                                   resume:           p.resume}, []);

      return stay (s);
    }
    case "steam_guard":
    {
      // A Steam Guard challenge is part of the sign-in operation
      // that is already running. In particular, submitting the code
      // doesn't constitute another sign-in attempt as far as the
      // machine is concerned.
      //
      // Go back to waiting for the outcome of the same operation. If
      // Steam refuses the code, the operation can ask us for another
      // one (see step_guard()).
      //
      if (it.kind === "submit_code")
        return go (s, s.counters, {kind:    "signing_in",
                                   op:      p.op,
                                   account: p.account,
                                   resume:  p.resume},
                   [{kind: "submit_code", op: p.op, code: it.code}]);

      // The user can change their mind about signing in at this point.
      // Since the sign-in is disposable, we can show the form again
      // immediately and let the runtime deal with bringing the old
      // operation to an end.
      //
      // Any subsequent events from that operation will no longer
      // belong to a phase that is interested in them.
      //
      if (it.kind === "go_back")
        return go (s, s.counters, {kind:             "sign_in",
                                   account:          p.account,
                                   previous_failure: null,
                                   resume:           p.resume},
                   [{kind: "abandon", op: p.op}]);

      return stay (s);
    }
    case "no_game":
    {
      // We have established that this account doesn't own the game
      // and are in the process of abandoning it.
      //
      // Wait for the abandonment to settle before allowing the user
      // to sign in with another account. Otherwise the work involved
      // in disposing of the old session could interfere with the new
      // sign-in.
      //
      // Once the operation has settled successfully, step_outcome()
      // clears the id and makes going back available in the view.
      //
      if (it.kind !== "go_back" || p.op !== null)
        return stay (s);

      return go (s, s.counters, {kind:             "sign_in",
                                 account:          null,
                                 previous_failure: null,
                                 resume:           null}, []);
    }
    case "channel":
    {
      // Now that we know what Steam is going to let us download, we
      // can work out what will constitute the IW4x part of the
      // installation for the channel the user selected.
      //
      if (it.kind === "choose_channel")
        return resolve (s, to_planned (p), it.channel);

      // There is nothing that requires us to dispose of the session
      // just yet. If the user chooses to sign in again, the service
      // will bring the previous session to an end as part of that
      // sign-in.
      //
      if (it.kind === "go_back")
        return go (s, s.counters, {kind:             "sign_in",
                                   account:          p.account,
                                   previous_failure: null,
                                   resume:           null}, []);

      return stay (s);
    }
    case "resolving":
    {
      if (it.kind !== "go_back")
        return stay (s);

      // We may have started resolving the target and surveying the
      // drives concurrently. By the time the user asks to go back
      // either of these operations may already have settled.
      //
      // Abandon whichever ones we are still waiting for and return
      // to the channel selection with the channel we were resolving
      // still selected.
      //
      return go (s, s.counters, {kind:     "channel",
                                 selected: p.channel,
                                 ...to_planned (p)}, abandon_resolving (p));
    }
    case "location":
    {
      if (it.kind === "choose_location")
      {
        // The drive id refers to one of the drives we offered in the
        // current view. Recover the drive from the phase so that the
        // installation path is established entirely on this side of
        // the IPC boundary.
        //
        const d = p.drives.find ((d) => d.id === it.drive);

        // A drive may have been shown to the user for informational
        // purposes without being a usable installation destination.
        // We should refuse such a choice here regardless of how the
        // renderer presented it.
        //
        // Note that enough describes the situation at the time of
        // the survey. The amount of free space can change before we
        // get around to using the drive.
        //
        if (d === undefined || !d.enough)
          return stay (s);

        // We now have a prospective installation destination. There
        // is still nothing committed at this point and the user is
        // free to go back and choose another one.
        //
        return go (s, s.counters, {
          kind:            "shortcuts",
          channel:         p.channel,
          resolved:        p.resolved,
          steam_installed: p.steam_installed,
          drive:           d,
          choice:          default_choice (p.steam_installed),
          ...to_planned (p),
        }, []);
      }

      // Going back as far as the channel selection discards the
      // resolved target. We will resolve whatever channel the user
      // chooses next and obtain a fresh survey at that point.
      //
      if (it.kind === "go_back")
        return go (s, s.counters, {kind:     "channel",
                                   selected: p.channel,
                                   ...to_planned (p)}, []);

      return stay (s);
    }
    case "shortcuts":
    {
      if (it.kind === "choose_shortcuts")
      {
        // We shouldn't get a request to create Steam shortcuts if
        // the survey found no Steam installation. Treat such a
        // request in the same way as choosing an unavailable drive.
        //
        if (it.steam && !p.steam_installed)
          return stay (s);

        // This is the point at which the user authorizes the
        // installation. Up to here we have been accumulating the
        // information necessary to describe it without committing
        // ourselves to performing it.
        //
        return commit (s, p, {desktop: it.desktop,
                              menu:    it.menu,
                              steam:   it.steam});
      }

      // If the user goes back to the location selection, the
      // resolved target is still good for the channel we have.
      // The survey, though, is something we might as well repeat
      // since the available drives and their free space may have
      // changed.
      //
      if (it.kind === "go_back")
      {
        const started = launch (s.counters, "disposable", {
          operation: "survey",
        });

        // Reuse the resolving phase with one half of its work
        // already done.
        //
        // Note that we remember the previously chosen drive by
        // its mount. The ids with which we offer the drives belong
        // to a particular survey and will be allocated afresh
        // when the new survey comes in.
        //
        return go (s, started.counters, {kind:     "resolving",
                                         channel:  p.channel,
                                         resolve:  null,
                                         survey:   started.op,
                                         resolved: p.resolved,
                                         surveyed: null,
                                         mount:    p.drive.mount,
                                         ...to_planned (p)}, [started.effect]);
      }

      return stay (s);
    }
    case "downloading":
    {
      if (it.kind !== "pause")
        return stay (s);

      // Pausing a download is a request for the operation to bring
      // itself to an end at a point from which it can be resumed.
      // We don't yet know when it will be able to do so.
      //
      // Keep ownership of the operation and continue accepting its
      // progress events until it settles. The user will be able to
      // resume once we have the outcome which confirms that it has
      // stopped.
      //
      return go (s, s.counters, {kind:         "pausing",
                                 op:           p.op,
                                 session:      p.session,
                                 installation: p.installation,
                                 progress:     p.progress},
                 [{kind: "cancel", op: p.op}]);
    }
    case "paused":
    {
      if (it.kind !== "resume")
        return stay (s);

      // We have already waited for the old download operation to
      // settle. It is now safe to start another one using the same
      // installation and Steam session.
      //
      // Working out how much of the download can be reused is the
      // responsibility of the operation itself.
      //
      return download (s, p.installation, p.session, p.progress);
    }
    case "repairing":
    {
      if (it.kind !== "pause")
        return stay (s);

      // As with pausing the initial download, we need to give the operation
      // a chance to finish what it is doing and leave things in a state from
      // which we can carry on. So we move to repair_pausing and retain the
      // operation there, where we can still account for any progress it
      // reports before it stops.
      //
      return go (s, s.counters, {kind:         "repair_pausing",
                                 op:           p.op,
                                 installation: p.installation,
                                 progress:     p.progress},
                 [{kind: "cancel", op: p.op}]);
    }
    case "repair_paused":
    {
      if (it.kind !== "resume")
        return stay (s);

      // Start another verify operation on the installation. The operation
      // will establish anew what needs to be downloaded, taking into account
      // what the previous operation managed to download into the staging
      // area before we stopped it.
      //
      // From the user's point of view, though, we are carrying on with the
      // repair that they paused. So keep showing the progress we had when
      // we paused until the new operation starts reporting its own. It would
      // be rather odd to go back to showing that we are checking the
      // installation every time the user resumes the download.
      //
      const started = launch (s.counters, "mutating", {
        operation:    "verify",
        installation: p.installation,
      });

      return go (s, started.counters, {kind:         "repairing",
                                       op:           started.op,
                                       installation: p.installation,
                                       progress:     p.progress},
                 [started.effect]);
    }
    case "failed":
    case "no_space":
    {
      // The state contains enough information to reconstruct the
      // operation which failed. There is no need to ask the renderer
      // to remember any of it.
      //
      return it.kind === "retry" ? retry (s, p.retry) : stay (s);
    }
    case "rate_limited":
    {
      // Steam may have told us how long to wait before making
      // another attempt. In this case the runtime delivers a tick
      // when that time has come and step_tick() enables retry.
      //
      // The fact that the renderer can construct the retry intent
      // shouldn't allow it to circumvent this wait.
      //
      if (it.kind !== "retry" || !p.retry_available)
        return stay (s);

      return retry (s, p.retry);
    }
    case "install_xi":
    case "handover_failed":
    {
      // From the point of view of the operation, installing Xi for
      // the first time and replacing an installed copy which we
      // couldn't start amount to much the same thing.
      //
      // We distinguish them in the view since the user is being
      // asked to authorize somewhat different actions.
      //
      if (it.kind !== (p.kind === "install_xi" ? "install_xi" : "repair_xi"))
        return stay (s);

      const started = launch (s.counters, "mutating", {
        operation: "install_xi",
      });

      return go (s, started.counters, {kind: "installing_xi",
                                       op:   started.op}, [started.effect]);
    }
    case "ready":
      return step_ready (s, p, it);

    default:
      // The remaining phases are either waiting for something to
      // settle or have nothing further that the user can do in
      // them. We have already dealt with the request to close.
      //
      return stay (s);
  }
}

// Process an intent originating from the view of an installation that is
// ready.
//
// There may already be some background work going on when we get here.
// In particular, we needn't wait for the release history to arrive
// before allowing the user to remove the installation.
//
// The phases we go to below can continue to own this background work
// and deal with its outcomes in much the same way as ready does.
//
function
step_ready (s: state,
            p: Extract<phase, {kind: "ready"}>,
            it: secured_intent): transition
{
  const f  = to_ready_fields (p);
  const tg = p.installation.target;

  switch (it.kind)
  {
    case "switch_channel":
    {
      // Choosing the channel we are already following normally
      // amounts to doing nothing.
      //
      // There is one interesting case, which is when we are holding
      // a particular release of this channel. Choosing the channel
      // again in this case means that we wish to resume following
      // it, so we need to go through the update operation with the
      // hold cleared.
      //
      if (it.channel === tg.channel && tg.hold === null)
        return stay (s);

      return update (s, s.counters, f, [], {channel: it.channel, hold: null});
    }
    case "hold_release":
    {
      // We can only hold one of the releases we have offered to the
      // user. Until the history has been loaded we don't have any
      // such choices.
      //
      // The installed release is shown in the history where present,
      // with an id of its own so that we can recognize a request to
      // select it here.
      //
      if (p.history.kind !== "loaded" || it.release === p.installed)
        return stay (s);

      // Resolve the id to the history entry on this side of the
      // boundary. The entry we obtained from the CDN describes what
      // is to be installed when holding this release.
      //
      const rl = p.history.releases.find ((r) => r.id === it.release);

      if (rl === undefined)
        return stay (s);

      return update (s, s.counters, f, [], {channel: tg.channel,
                                            hold:    rl.entry});
    }
    case "change_shortcuts":
    {
      const c: shortcut_choice = {desktop: it.desktop,
                                  menu:    it.menu,
                                  steam:   it.steam};
      const w = p.installation.shortcuts.wanted;

      // There is one case in which asking for the shortcuts that we
      // already have configured is useful.
      //
      // The user may have removed one of the shortcuts outside Xi
      // and now wishes to put it back. The wanted choice in the
      // installation will still describe that shortcut as something
      // we should have, so comparing the choices alone would cause
      // us to refuse the request to restore it.
      //
      const same = c.desktop === w.desktop &&
                   c.menu    === w.menu    &&
                   c.steam   === w.steam;

      // Only allow the same choice if the check has established
      // that there is something missing. We need a Steam installation
      // to create Steam entries, irrespective of whether this is a
      // change of the existing choice or an attempt to restore it.
      //
      if ((same && p.missing.status !== "some") ||
          (c.steam && !p.steam_installed))
        return stay (s);

      return change_shortcuts (s, s.counters, f, [], c);
    }
    case "remove_xi":
      // The installation to remove is the one we are managing. The
      // only information we need from the user here is whether they
      // wish to remove their settings with it.
      //
      return remove (s, s.counters, f, [], it.settings);

    case "play":
      return close (s, {kind: "play", client: "iw4x"});

    case "retry":
    {
      // A failure to fetch the release history doesn't prevent the
      // installation from being ready. We keep the failure in the
      // history part of the phase and offer to retry that bit of
      // work independently.
      //
      if (p.history.kind !== "failed")
        return stay (s);

      const started = launch (s.counters, "disposable", {
        operation: "fetch_history",
        channel:   tg.channel,
      });

      // We stay in ready but the history retry is no longer offered
      // while the new request runs. Advance the generation explicitly
      // since there is no change of phase kind to do it for us.
      //
      return {
        state:   {counters: advance (started.counters),
                  phase:    {...p,
                             history: {kind: "loading", op: started.op}}},
        effects: [started.effect],
      };
    }
    default:
      return stay (s);
  }
}

// Start loading the persistent state of Xi and the saved Steam
// credentials.
//
// This is also used when retrying a load which previously failed.
//
function
load (s: state): transition
{
  // Allocate another operation id. A retry is a new invocation of the
  // operation from the machine's point of view.
  //
  const started = launch (s.counters, "disposable", {operation: "load"});

  return go (s,
             started.counters,
             {kind: "starting", op: started.op},
             [started.effect]);
}

// Process the outcome of an operation.
//
// A phase keeps the ids of the operations whose outcomes it is interested
// in. We establish that the id belongs to one of these operations before
// doing anything with the result.
//
// Note that a disposable operation can still be running in the runtime
// after the machine has ceased to own it. There is no need for the
// machine to keep track of all such operations since their outcomes
// have no further bearing on its state.
//
// Mutating operations are a different matter. We retain ownership of
// them until they settle, transferring that ownership to closing if
// necessary.
//
function
step_outcome (s: state, e: Extract<event, {kind: "outcome"}>): transition
{
  const p = s.phase;

  switch (p.kind)
  {
    case "starting":
    {
      // The only operation of interest here is the load we started
      // upon entering this phase.
      //
      return e.op === p.op
        ? settle_load (s, outcome_of (e.result, "load"))
        : stay (s);
    }
    case "signing_in":
    case "steam_guard":
    case "signing_in_qr":
    case "restoring":
    {
      // A sign-in can settle at any point during the exchange with
      // Steam, including the time we are showing a Steam Guard
      // challenge to the user.
      //
      // Restoring a session involves much the same operation. We
      // distinguish it in the phase so that we know what to do with
      // the session once we have it.
      //
      return e.op === p.op
        ? settle_sign_in (s, p, outcome_of (e.result, "sign_in"))
        : stay (s);
    }
    case "checking_ownership":
    {
      return e.op === p.op
        ? settle_plan (s, p, outcome_of (e.result, "plan"))
        : stay (s);
    }
    case "no_game":
    {
      // We may still be disposing of the account which we have just
      // established doesn't own the game. Once that operation has
      // settled successfully there will be no operation owned by
      // this phase.
      //
      if (e.op !== p.op)
        return stay (s);

      const o = outcome_of (e.result, "abandon_session");

      switch (o.kind)
      {
        case "done":
          // The user can now go back and sign in with another
          // account.
          //
          // Note that this changes the actions available from the
          // view without changing its kind, so advance the generation
          // explicitly.
          //
          return {state: {counters: advance (s.counters),
                          phase:    {...p, op: null}},
                  effects: []};

        case "failed":
          // We couldn't finish disposing of the account. Retain
          // enough information to attempt this again before we allow
          // the user to proceed with another account.
          //
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind:    "abandon_session",
                      session: p.session,
                      account: p.account},
          }, []);

        case "cancelled":
          // The only place from which we can request cancellation
          // of this operation is close(). By the time the runtime
          // acts on that request, closing will have taken ownership
          // of the operation from us.
          //
          throw new contract_error ("abandon_session cancelled by no_game");

        default:
          return unreachable (o);
      }
    }
    case "resolving":
    {
      // We can have two operations running here and there is no
      // particular order in which they are expected to settle.
      //
      // Each of the settle functions takes care of recording its
      // result and determining whether we have enough information
      // to proceed.
      //
      if (e.op === p.resolve)
        return settle_resolve (s, p, outcome_of (e.result, "resolve"));

      if (e.op === p.survey)
        return settle_survey (s, p, outcome_of (e.result, "survey"));

      return stay (s);
    }
    case "committing":
    {
      return e.op === p.op
        ? settle_commit (s, p, outcome_of (e.result, "commit_installation"))
        : stay (s);
    }
    case "downloading":
    case "pausing":
    {
      // Pausing still owns the download which was running when the
      // user requested the pause.
      //
      // In particular, the download may have finished of its own
      // accord before it got around to acting on the cancellation
      // request. We need to deal with its actual outcome in either
      // phase.
      //
      return e.op === p.op
        ? settle_download (s, p, outcome_of (e.result, "download"))
        : stay (s);
    }
    case "verifying":
    case "repairing":
    case "repair_pausing":
    {
      // The check started in verifying settles in whichever of these
      // phases its progress and the user have taken us to.
      //
      return e.op === p.op
        ? settle_verify (s, p, outcome_of (e.result, "verify"))
        : stay (s);
    }
    case "finishing":
    case "recovering":
    {
      // These phases have much the same arrangement as far as the
      // machine is concerned. Each owns one operation on an existing
      // installation and expects to get the installation back from
      // that operation upon success.
      //
      if (e.op !== p.op)
        return stay (s);

      const o = outcome_of (e.result, runs[p.kind]);

      switch (o.kind)
      {
        case "done":
          // Having recovered an interrupted commit, we can now go
          // ahead and verify the resulting installation.
          //
          // Finishing has already done the work necessary for us to
          // consider the installation ready.
          // Note that we use the installation returned by the
          // operation since the one with which we started it may
          // no longer describe the installation as it is on disk.
          //
          return p.kind === "recovering"
            ? run (s, "verifying", o.value)
            : ready (s, o.value);

        case "failed":
          // Remember which bit of work we were doing and the
          // installation on which we were doing it. Retrying will
          // take us through the corresponding operation again.
          //
          // Any persistent changes already made by the operation
          // are something its subsequent invocation needs to be
          // prepared to deal with.
          //
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind: runs[p.kind], installation: p.installation},
          }, []);

        case "cancelled":
          // There is no provision for cancelling these operations
          // from their respective views. If we requested cancellation
          // as part of closing, then closing should be receiving
          // this outcome.
          //
          throw new contract_error (`${runs[p.kind]} cancelled`);

        default:
          return unreachable (o);
      }
    }
    case "installing_xi":
    case "handing_over":
    {
      // Both operations are expected to leave us with another
      // instance of Xi running which will take over from this one.
      //
      if (e.op !== p.op)
        return stay (s);

      const o = outcome_of (e.result,
                            p.kind === "installing_xi"
                              ? "install_xi"
                              : "hand_over");

      switch (o.kind)
      {
        case "done":
          // We have started the installed copy and there is nothing
          // further for this instance to do. Go through the normal
          // closing machinery to let the runtime finish up.
          //
          return wait (s, s.counters, [], null, {kind: "quit"}, []);

        case "failed":
          // Something prevented us from getting the installed copy
          // going. Offer to repair it, which amounts to installing
          // Xi again (see step_intent()).
          //
          return go (s, s.counters, {kind:    "handover_failed",
                                     failure: to_failure (o.failure)}, []);

        case "cancelled":
          throw new contract_error (`${p.kind} cancelled`);

        default:
          return unreachable (o);
      }
    }
    case "ready":
    case "updating":
    case "changing_shortcuts":
    case "removing":
      // The operations available from ready can keep some of ready's
      // background work going. Deal with their outcomes in one place
      // since the information associated with this work is common
      // to all four phases.
      //
      return settle_ready (s, p, e);

    case "closing":
    {
      // Closing is only interested in whether an operation we are
      // waiting for has settled. At this point we are committed to
      // leaving the process and have no use for the value returned
      // by the operation.
      //
      if (!p.live.includes (e.op))
        return stay (s);

      // Remove the operation from the set of operations we are
      // waiting for. We may now be in a position to disconnect
      // the Steam session or to ask the runtime to quit.
      //
      return wait (s,
                   s.counters,
                   p.live.filter ((op) => op !== e.op),
                   p.disconnect,
                   p.after,
                   []);
    }
    default:
      // There is no operation owned by the current phase whose
      // outcome we could be interested in.
      //
      return stay (s);
  }
}

// Decide what to do with the persistent state left by a previous
// invocation of Xi.
//
function
settle_load (s: state, o: outcome<load_value, failure>): transition
{
  switch (o.kind)
  {
    case "failed":
      // We couldn't establish the state of the installation. It
      // would be unsafe to proceed as if there were no installation
      // since the failure may simply be preventing us from seeing
      // one that is already there.
      //
      return go (s, s.counters, {kind:    "unreadable",
                                 failure: to_failure (o.failure)}, []);

    case "cancelled":
      // We can abandon the load when closing, in which case the
      // machine no longer owns it and its outcome wouldn't get
      // here.
      //
      throw new contract_error ("load cancelled without a request");

    case "done":
      break;

    default:
      return unreachable (o);
  }

  // The load operation itself succeeded. What it found on disk is
  // another matter and we still need to decide what we can do with
  // it.
  //
  const v = o.value;
  const status = v.record;

  // Keep the account name associated with the saved token, if any.
  // This is sufficient for the machine to decide whether to attempt
  // a sign-in with the token and what account to show in the view.
  //
  const saved = v.token === null ? null : v.token.account;

  switch (status.kind)
  {
    // There has been no installation committed by this copy of Xi
    // yet, so proceed with the initial installation flow.
    //
    case "missing": return go (s, s.counters, {kind: "welcome", saved}, []);

    // A newer version of Xi has written something which this version
    // doesn't know how to interpret. We need to leave it alone so that
    // it can still be used by the newer version.
    //
    case "newer":   return go (s, s.counters, {kind: "unsupported"}, []);

    // The store has preserved the damaged record somewhere where the
    // user can get at it. Let the user decide whether to start over
    // and show them where the old record was kept.
    //
    case "damaged": return go (s, s.counters, {kind:  "damaged",
                                               kept:  status.kept,
                                               saved}, []);

    case "loaded":  break;
    default:        return unreachable (status);
  }

  const i = status.record.installation;

  // We can have a perfectly good record without an installation in
  // it. From the point of view of deciding what to do next, this is
  // much the same situation as having no record at all.
  //
  if (i === null)
    return go (s, s.counters, {kind: "welcome", saved}, []);

  // An installing record describes an installation which the user
  // has already authorized but which didn't make it to completion.
  // We have enough information in the record to continue with it
  // without going through the installation choices again.
  //
  if (i.phase === "installing")
  {
    // The session from the previous invocation is gone. The best we
    // can hope for is that we have a token with which to establish
    // another one.
    //
    const access: steam_access = v.token === null
      ? {kind: "none"}
      : {kind: "token", account: v.token.account};

    // We may have stopped in the middle of a wait imposed by Steam.
    // Honor that wait across invocations of Xi so that restarting
    // the application doesn't immediately result in another attempt
    // to download the depots.
    //
    // Note that the time may already have passed by the time we
    // get here. The runtime is responsible for delivering a tick
    // immediately in this case. This way the machine doesn't need
    // to consult the clock as part of processing the load outcome.
    //
    if (i.retry_at_ms !== null)
      return go (s, s.counters, {kind:            "rate_limited",
                                 retry:           {kind:         "download",
                                                   installation: i,
                                                   access},
                                 retry_at_ms:     i.retry_at_ms,
                                 retry_available: false},
                 [{kind: "schedule", at_ms: i.retry_at_ms}]);

    return resume (s, i, access);
  }

  // We have an installation which is recorded as being in place.
  // There may still be some work left from the previous invocation
  // which we need to take care of before presenting it as ready.
  //
  // In particular, if there is a journal, we don't yet know whether
  // the installation on disk corresponds to the installation in
  // the record. Recover the interrupted transaction first.
  //
  // With no journal to deal with, a pending shortcut change can be
  // finished directly. Otherwise we can go ahead with checking the
  // installation.
  //
  const k: run_kind = v.journal
    ? "recovering"
    : i.shortcuts.pending ? "finishing" : "verifying";

  return run (s, k, i);
}

// Continue an installation once we have the Steam access necessary to
// download its depots.
//
// We can get here from a load of the store or from a retry of a download,
// and the difference between the two is largely in what Steam access we
// have left.
//
function
resume (s: state, i: installation, a: steam_access): transition
{
  switch (a.kind)
  {
    case "session":
      // We still have a session from an earlier attempt in this
      // invocation of Xi. Let the download operation make use of it.
      //
      return download (s, i, a.session);

    case "token":
    {
      // We have the means to attempt to establish a session without
      // involving the user. If the token is no longer usable,
      // settle_sign_in() will fall back to asking for credentials.
      //
      const started = launch (s.counters, "disposable", {
        operation: "sign_in",
        input:     {kind: "token"},
      });

      // Keep the installation in the restoring phase so that we
      // can resume with it once we have signed in. We are past the
      // point of establishing what the prospective installation
      // will look like.
      //
      return go (s, started.counters, {kind:         "restoring",
                                       op:           started.op,
                                       account:      a.account,
                                       installation: i}, [started.effect]);
    }

    case "none":
      // There is no way for us to establish a session with the
      // information we currently have. The user will have to sign
      // in again.
      //
      // The resume field distinguishes this use of the sign-in
      // form from the one we show during a first installation.
      //
      return go (s, s.counters, {kind:             "sign_in",
                                 account:          null,
                                 previous_failure: null,
                                 resume:           i}, []);

    default:
      return unreachable (a);
  }
}

// Start the download operation for the specified installation.
//
// We also use this function to resume a download that we have
// previously paused. In this case the caller supplies the last
// progress value that we had for the download.
//
function
download (s: state,
          i: installation,
          ss: session_id,
          progress: download_progress | null = null): transition
{
  // From the operation's point of view, resuming a download is
  // much the same as starting one. In either case we tell it what
  // we would like to have on disk (the installation) and give it
  // access to the Steam depots needed to get there (the session).
  //
  // It is up to the operation to establish how much of the
  // installation is already in place. Note that even when starting
  // a download for the first time as far as this machine is
  // concerned, there may already be a fair amount of the
  // installation on disk.
  //
  const started = launch (s.counters, "mutating", {
    operation: "download",
    input:     {installation: i, session: ss},
  });

  // There is a small complication with the progress when resuming
  // a download. As far as the user is concerned, we are carrying
  // on from where we left off. The operation, on the other hand,
  // has to establish how much of the installation we have before
  // it can carry on downloading. And its progress during this
  // part of the operation is counted from zero.
  //
  // It would be rather odd for the user to see the progress bar
  // go back to zero upon resuming and then spend some time getting
  // back to where it was when they paused the download. So we
  // carry over the progress from the paused state and keep showing
  // it until the operation has caught up with it (see step_progress()).
  //
  // Note that we arrange for the operation to write out its
  // journal before it finishes pausing. So under normal
  // circumstances the work accounted for by the progress we
  // carry over here should still be on disk when the next
  // invocation of the operation goes looking for it.
  //
  return go (s, started.counters, {kind:         "downloading",
                                   op:           started.op,
                                   session:      ss,
                                   installation: i,
                                   progress},    [started.effect]);
}

// The additional space we allow for an installation on top of the space
// occupied by the files of MW2 and the IW4x target.
//
// Some of the work involved in getting the files into place requires
// temporary space. We should leave some room for it when deciding
// whether a drive is a suitable installation destination.
//
// @@ For now we use a fairly arbitrary figure of 1 GiB. We should
//    measure how much additional space is actually occupied over the
//    course of an installation and see if we can come up with a more
//    meaningful estimate here.
//
const margin_size = 1024 * 1024 * 1024;

// The initial shortcut choice offered to the user.
//
function
default_choice (steam_installed: boolean): shortcut_choice
{
  // Suggest all the shortcuts that we have the means to create.
  // The Steam entries depend on Steam being installed, which we
  // established as part of surveying the system.
  //
  return {desktop: true, menu: true, steam: steam_installed};
}

// Extract the part of a phase that describes the planned Steam
// installation.
//
function
to_planned (p: planned): planned
{
  // Note that a value of a type derived from planned will normally
  // contain some additional fields. Returning p as a planned would
  // only hide these fields from the type system and they would still
  // be there if the caller spread the returned value into another
  // phase.
  //
  // Construct a value containing exactly the information we wish to
  // carry forward. In particular, the caller shouldn't inadvertently
  // inherit the kind of the phase from which we obtained the plan.
  //
  return {
    session:    p.session,
    account:    p.account,
    depots:     p.depots,
    depot_size: p.depot_size,
  };
}

// Resolve the contents of the selected IW4x channel and obtain a survey
// of the available installation destinations.
//
function
resolve (s: state, pl: planned, c: channel): transition
{
  // We already know the size of the Steam part of the installation
  // but need to work out what the chosen IW4x channel will add to it
  // before we can decide which drives have enough space.
  //
  // There is no need to wait for the target to be resolved before
  // starting the survey, though. The survey can get on with obtaining
  // information about the system independently.
  //
  const rs = launch (s.counters, "disposable", {
    operation: "resolve",
    input:     {channel: c, hold: null},
  });

  // Note that we use the counters returned by the first launch()
  // here. Both operations will belong to the same phase and must
  // have different ids.
  //
  const sv = launch (rs.counters, "disposable", {operation: "survey"});

  // Neither result is available yet. As the operations settle, we
  // replace their ids with the values they produced (see
  // settle_resolve() and settle_survey()).
  //
  // There is no previously selected drive when resolving a channel
  // from scratch, which is what the null mount signifies.
  //
  return go (s, sv.counters, {kind:     "resolving",
                              channel:  c,
                              resolve:  rs.op,
                              survey:   sv.op,
                              resolved: null,
                              surveyed: null,
                              mount:    null,
                              ...pl}, [rs.effect, sv.effect]);
}

// Prepare the effects necessary to abandon the work still outstanding
// in resolving.
//
function
abandon_resolving (p: Extract<phase, {kind: "resolving"}>): effect[]
{
  const fx: effect[] = [];

  // By the time we get here one of the operations may already have
  // settled. We clear its id upon processing its outcome, so there
  // is no need to keep any additional information about which
  // operations are still outstanding.
  //
  if (p.resolve !== null)
    fx.push ({kind: "abandon", op: p.resolve});

  if (p.survey !== null)
    fx.push ({kind: "abandon", op: p.survey});

  return fx;
}

// Deal with the result of establishing the Steam part of the
// installation.
//
// The plan tells us whether the account can obtain MW2 and, if it can,
// what we are going to need from Steam in order to install it.
//
function
settle_plan (s: state,
             p: Extract<phase, {kind: "checking_ownership"}>,
             o: outcome<plan_value, failure>): transition
{
  // The session continues to exist after the plan operation settles.
  // Most of the places we can go from here will need to carry it
  // forward, including the case where the plan failed and we wish
  // to retry it.
  //
  const si = {session: p.session, account: p.account};

  switch (o.kind)
  {
    case "done":
      break;

    case "failed":
      // A failure to obtain the plan tells us nothing about whether
      // the account owns the game. Preserve the session so that we
      // can attempt to establish that again.
      //
      return go (s, s.counters, {kind:    "failed",
                                 failure: to_failure (o.failure),
                                 retry:   {kind: "plan", ...si}}, []);

    case "cancelled":
      // There is no action available to the user which abandons the
      // plan while leaving us in checking_ownership.
      //
      throw new contract_error ("plan cancelled without a request");

    default:
      return unreachable (o);
  }

  const v = o.value;

  switch (v.kind)
  {
    case "owned":
      // We can proceed with establishing the IW4x part of the
      // installation. Carry the depot information forward so that
      // we have a complete description of what needs to be obtained
      // when we get to committing the installation.
      //
      return go (s, s.counters, {kind:       "channel",
                                 selected:   null,
                                 depots:     v.depots,
                                 depot_size: v.size,
                                 ...si}, []);

    case "not_owned":
    {
      // This account cannot be used to install MW2. There is little
      // point in retaining its session or a token that would cause
      // us to sign in with the same account again upon restarting
      // Xi.
      //
      // Dispose of the account before allowing another sign-in.
      // This may involve changing the persistent credentials, so we
      // own the operation until it has settled.
      //
      const started = launch (s.counters, "mutating", {
        operation: "abandon_session",
        session:   p.session,
      });

      // We can already tell the user why we cannot proceed. Going
      // back from this view will become available once the
      // abandonment has finished.
      //
      return go (s, started.counters, {kind:    "no_game",
                                       op:      started.op,
                                       ...si}, [started.effect]);
    }

    case "rate_limited":
      // Steam may give us a time after which we can attempt to obtain
      // the plan again. If it does, wait for the runtime to tell us
      // that the time has come before offering retry.
      //
      // With no time supplied by Steam there is no particular point
      // at which we know another attempt will succeed. Leave the
      // decision of when to try again to the user in this case.
      //
      return go (s, s.counters, {
        kind:            "rate_limited",
        retry:           {kind: "plan", ...si},
        retry_at_ms:     v.retry_at_ms,
        retry_available: v.retry_at_ms === null,
      }, v.retry_at_ms === null
        ? []
        : [{kind: "schedule", at_ms: v.retry_at_ms}]);

    default:
      return unreachable (v);
  }
}

// The resolution of the IW4x target settled.
//
// At this point the operation that produced the outcome has finished.
// Clear its id before passing the phase on to the code that deals with
// the rest of the work outstanding in resolving.
//
function
settle_resolve (s: state,
                p: Extract<phase, {kind: "resolving"}>,
                o: outcome<resolve_value, failure>): transition
{
  switch (o.kind)
  {
    case "done":
      // We may already have the drive survey, in which case this
      // will take us straight to the location selection. Otherwise
      // it will leave us in resolving with the target available.
      //
      return offer_drives (s, {...p, resolve: null, resolved: o.value});

    case "failed":
      // There is no longer any use for a survey obtained as part
      // of this attempt. The phase passed to fail_resolving() only
      // refers to the survey if it is still running.
      //
      return fail_resolving (s, {...p, resolve: null}, o.failure);

    case "cancelled":
      // We abandon the resolution when leaving the phase. We
      // shouldn't be receiving a cancellation for an operation
      // that the phase still owns.
      //
      throw new contract_error ("resolve cancelled without a request");

    default:
      return unreachable (o);
  }
}

// The survey settled. Much the same reasoning as in settle_resolve()
// applies here, with the survey and resolution exchanging roles.
//
function
settle_survey (s: state,
               p: Extract<phase, {kind: "resolving"}>,
               o: outcome<survey_value, failure>): transition
{
  switch (o.kind)
  {
    case "done":
      // Having the survey is sufficient to proceed if the target
      // is already available. This will be the case, for example,
      // when the user goes back from the shortcut selection.
      //
      return offer_drives (s, {...p, survey: null, surveyed: o.value});

    case "failed":
      return fail_resolving (s, {...p, survey: null}, o.failure);

    case "cancelled":
      throw new contract_error ("survey cancelled without a request");

    default:
      return unreachable (o);
  }
}

// One of the operations we need for the location selection failed.
//
function
fail_resolving (s: state,
                p: Extract<phase, {kind: "resolving"}>,
                f: failure | internal_failure): transition
{
  // We cannot make use of a partial result at this point. Abandon
  // whatever is still running and retain the information with which
  // we started resolving so that the user can attempt it again.
  //
  // Note that a retry starts both operations afresh. Among other
  // things, this means we will obtain an up-to-date survey at the
  // time of the retry.
  //
  return go (s, s.counters, {
    kind:    "failed",
    failure: to_failure (f),
    retry:   {kind: "resolve", channel: p.channel, ...to_planned (p)},
  }, abandon_resolving (p));
}

// Offer the drives to the user once we have enough information to
// establish which of them can accommodate the installation.
//
function
offer_drives (s: state, p: Extract<phase, {kind: "resolving"}>): transition
{
  // It is quite possible that only one of the operations has
  // settled by the time we get here. Keep its result in the phase
  // and wait for the other one.
  //
  // There is no change to what the user is being offered in this
  // case, so there is no reason to advance the generation.
  //
  if (p.resolved === null || p.surveyed === null)
    return {state: {...s, phase: p}, effects: []};

  // Account for the files of both MW2 and IW4x together with the
  // additional space we expect to need over the course of the
  // installation.
  //
  // @@ For now this assumes a fresh installation. We could come
  //    up with a better estimate for a destination that already
  //    contains some of the files we need, should we eventually
  //    support selecting such a destination.
  //
  const required = p.depot_size + p.resolved.size + margin_size;

  let n = s.counters.next_choice;

  // Assign an id to every drive we are going to show. The renderer
  // can refer back to a drive by this id without having to tell us
  // anything about where it is mounted or where the installation
  // would go on it.
  //
  // Keep the drives which don't have enough space in the offer.
  // Showing them allows the user to see why they cannot choose
  // a particular destination.
  //
  const drives: offered_drive[] = p.surveyed.drives.map ((d) => ({
    id:        make_drive_id (n++),
    label:     d.label,
    mount:     d.mount,
    root:      d.root,
    free_size: d.free_size,
    enough:    d.free_size >= required,
  }));

  // Note that the drive ids we have just allocated are only meaningful
  // for the duration of this offer. In particular, if we got here by
  // going back from the shortcut selection, the id of the drive the user
  // picked the first time around is no longer of any use to us. We can,
  // however, try to find the same drive by its mount point and use the
  // id we have allocated for it this time around.
  //
  // We may well find the drive with less free space than it had the first
  // time around and with no longer enough space to install the game. We
  // would still like the user to see their previous choice in this case.
  // The renderer will show that there is insufficient space on the drive
  // and step_intent() will refuse an attempt to select it.
  //
  // As for the recommendation, normally we would like to install the game
  // on the drive where the user keeps their files, which is the first
  // drive in the list. On Windows this is normally the system drive and
  // where Steam would have installed the game had the user installed it
  // through Steam without changing the library location.
  //
  // If there isn't enough space on this drive, then we don't have much
  // to go on in deciding which of the other drives the user would prefer.
  // For now recommend the one that would have the most free space left
  // after installing the game.
  //
  const [first] = drives;
  const fitting = drives.filter ((d) => d.enough);
  const recommended = first !== undefined && first.enough
    ? first
    : fitting.reduce<offered_drive | undefined> (
      (r, d) => r === undefined || d.free_size > r.free_size ? d : r,
      undefined);

  return go (s, {...s.counters, next_choice: n}, {
    kind:            "location",
    channel:         p.channel,
    resolved:        p.resolved,
    steam_installed: p.surveyed.steam_installed,
    drives,
    required_size:   required,
    selected:        drives.find ((d) => d.mount === p.mount)?.id ?? null,
    recommended:     recommended?.id ?? null,
    ...to_planned (p),
  }, []);
}

// Commit the installation which the user has authorized.
//
// Up to this point the prospective installation has only existed as
// part of the machine's state. We are now going to make a persistent
// record of it so that we can continue with the same installation if
// Xi is interrupted.
//
function
commit (s: state,
        p: Extract<phase, {kind: "shortcuts"}>,
        c: shortcut_choice): transition
{
  // Describe the installation as it will be when we start working
  // on it.
  //
  // Note that having a resolved target doesn't mean we have that
  // target installed. The installed field remains null until the
  // work necessary to put the target in place has been done.
  //
  // Record the user's choice of shortcuts now and mark it pending
  // so that finishing the installation can make the shortcuts
  // correspond to the choice even if we have to restart Xi in
  // the meantime.
  //
  const i: installation = {
    root:        p.drive.root,
    target:      p.resolved.target,
    depots:      p.depots,
    phase:       "installing",
    retry_at_ms: null,
    installed:   null,
    shortcuts:   {wanted: c, pending: true},
  };

  // As part of committing the record we save the token associated
  // with the Steam session. We will need some means of getting
  // back into Steam if the installation has to be resumed by
  // another invocation of Xi.
  //
  const started = launch (s.counters, "mutating", {
    operation: "commit_installation",
    record:    {version: 2, installation: i},
    session:   p.session,
  });

  // Wait for confirmation that the installation has been committed
  // before starting work on its files.
  //
  // Keep the proposed installation in the phase so that if the
  // commit fails we can attempt to commit exactly the same
  // installation again.
  //
  return go (s, started.counters, {kind:         "committing",
                                   op:           started.op,
                                   installation: i,
                                   ...to_planned (p)}, [started.effect]);
}

// The attempt to commit the installation settled.
//
function
settle_commit (s: state,
               p: Extract<phase, {kind: "committing"}>,
               o: outcome<null, failure>): transition
{
  switch (o.kind)
  {
    case "done":
      // There is now a persistent record describing the work we
      // are about to do. If we are interrupted from here on, the
      // next invocation will know which installation to resume.
      //
      return download (s, p.installation, p.session);

    case "failed":
      // We haven't been told that the commit succeeded and so
      // cannot proceed with the download.
      //
      // Retrying the commit will use the choices the user already
      // authorized. There is no need to put them through the
      // installation selection again.
      //
      return go (s, s.counters, {
        kind:    "failed",
        failure: to_failure (o.failure),
        retry:   {kind:         "commit_installation",
                  installation: p.installation,
                  ...to_planned (p)},
      }, []);

    case "cancelled":
      // A commit of the store cannot be cancelled. We need to let
      // it establish the outcome of the transaction.
      //
      throw new contract_error ("commit_installation cancelled");

    default:
      return unreachable (o);
  }
}

// The phases that run an operation on an existing installation and
// arrive at an installation ready for use (possibly after some further
// work in the case of recovering).
//
type run_kind = "finishing" | "recovering" | "verifying";

// The operation associated with each of the above phases.
//
// Keep the correspondence here so that the code starting the operation
// and the code interpreting its outcome agree on what operation the
// phase owns.
//
const runs: {
  readonly finishing:  "finish";
  readonly recovering: "recover";
  readonly verifying:  "verify";
} = {
  finishing:  "finish",
  recovering: "recover",
  verifying:  "verify",
};

// Run one of the above operations.
//
function
run (s: state, k: run_kind, i: installation): transition
{
  // These operations are all allowed to change the installation.
  // Even verification may need to do some work to leave us with
  // an installation ready for use.
  //
  const started = launch (s.counters, "mutating", {operation:    runs[k],
                                                   installation: i});

  // Keep the installation with which we started the operation
  // around. If the operation fails, we will need it to reconstruct
  // the request when retrying.
  //
  return go (s, started.counters, {kind:         k,
                                   op:           started.op,
                                   installation: i}, [started.effect]);
}

// Deal with the outcome of the check at start.
//
// The check may have settled in verifying (it found nothing to download),
// in repairing (it got everything), or in repair_pausing, where the user
// asked it to stop but it may have finished first.
//
function
settle_verify (s: state,
               p: Extract<phase, {kind: "verifying" | "repairing" |
                                        "repair_pausing"}>,
               o: outcome_map["verify"]): transition
{
  switch (o.kind)
  {
    case "done":
    {
      const v = o.value;

      // Normally the check leaves us with an installation ready for use.
      //
      // If the game's own files are missing, the check has committed the
      // installation back to installing, and we carry on as we would on
      // starting with such a record: sign in and download what's missing
      // (the download skips what is still there). Note that the access we
      // have is the saved token, if any: the check has no session.
      //
      if (v.kind === "verified")
        return ready (s, v.installation);

      return resume (s, v.installation, v.account === null
        ? {kind: "none"}
        : {kind: "token", account: v.account});
    }

    case "failed":
      // Retrying runs the check again with the installation we started
      // it with. Whatever it had already put in place is something the
      // next check will find.
      //
      return go (s, s.counters, {
        kind:    "failed",
        failure: to_failure (o.failure),
        retry:   {kind: "verify", installation: p.installation},
      }, []);

    case "cancelled":
    {
      // We only ask the check to cancel when the user pauses the repair.
      // A cancellation requested by closing is received by closing.
      //
      if (p.kind !== "repair_pausing")
        throw new contract_error ("verify cancelled");

      return go (s, s.counters, {kind:         "repair_paused",
                                 installation: p.installation,
                                 progress:     p.progress}, []);
    }

    default:
      return unreachable (o);
  }
}

// Deal with the outcome of a download.
//
// We can get here either from downloading or from pausing. Note that
// asking the download to pause doesn't guarantee that it will settle
// with a cancellation: it may have got to the end or encountered a
// failure before acting on the request.
//
function
settle_download (s: state,
                 p: Extract<phase, {kind: "downloading" | "pausing"}>,
                 o: outcome_map["download"]): transition
{
  // Several of the possible outcomes leave us in a situation where
  // we need to attempt the download again.
  //
  // We still have the session with which we started this attempt.
  // Pass it along with the installation so that resume() can get
  // going without establishing another session unnecessarily.
  //
  const again: retry = {
    kind:         "download",
    installation: p.installation,
    access:       {kind: "session", session: p.session},
  };

  switch (o.kind)
  {
    case "done":
      // The operation managed to establish an outcome for the
      // download. Whether we actually have all the files in place
      // is something the returned value will tell us below.
      //
      break;

    case "failed":
      return go (s, s.counters, {kind:    "failed",
                                 failure: to_failure (o.failure),
                                 retry:   again}, []);

    case "cancelled":
    {
      // A cancellation received in pausing tells us that the
      // operation has stopped at a point from which a subsequent
      // invocation can resume.
      //
      // The only other request to cancel the download comes from
      // closing, which would have taken ownership of it before
      // the cancellation could be delivered to us.
      //
      if (p.kind !== "pausing")
        throw new contract_error ("download cancelled while downloading");

      // There is now no download operation running. We can offer
      // to resume the installation while retaining the last
      // reported progress for the benefit of the user.
      //
      // Note that this progress is informational. The next download
      // operation will work out for itself what needs to be done.
      //
      return go (s, s.counters, {kind:         "paused",
                                 session:      p.session,
                                 installation: p.installation,
                                 progress:     p.progress}, []);
    }

    default:
      return unreachable (o);
  }

  const v = o.value;

  switch (v.kind)
  {
    case "done":
      // The operation has put the files of the installation in
      // place and returned the resulting installation.
      //
      // There is still the finishing work which we do as a separate
      // operation. Keeping it separate allows us to finish an
      // installation upon a subsequent invocation without going
      // through the download again.
      //
      return run (s, "finishing", v.installation);

    case "rate_limited":
      // Much the same arrangement as in settle_plan(). The
      // installation and the means of getting Steam access are
      // kept in again so that the user can retry once the wait
      // imposed by Steam has elapsed.
      //
      return go (s, s.counters, {
        kind:            "rate_limited",
        retry:           again,
        retry_at_ms:     v.retry_at_ms,
        retry_available: v.retry_at_ms === null,
      }, v.retry_at_ms === null
        ? []
        : [{kind: "schedule", at_ms: v.retry_at_ms}]);

    case "no_space":
      // The survey we used when offering the drives only described
      // the amount of free space at that point in time. We can
      // legitimately run out of space after having started the
      // installation.
      //
      // Give the user the information necessary to make some room
      // on the affected drive. Once they have done so we can retry
      // the download with the same installation.
      //
      return go (s, s.counters, {kind:          "no_space",
                                 retry:         again,
                                 location:      v.location,
                                 free_size:     v.free_size,
                                 required_size: v.required_size}, []);

    default:
      return unreachable (v);
  }
}

// The information we need to enter ready or one of the phases that
// performs an operation on a ready installation.
//
// We prepare this separately from constructing the phase since we can
// enter one of those phases directly when retrying an operation.
//
interface ready_entry
{
  // The counters after preparing the background operations and
  // allocating the id with which we refer to the installed release.
  //
  readonly counters: counters;

  // The information common to ready and the phases of its operations.
  //
  readonly fields: ready_fields;

  // The effects which start the background operations referred to
  // by the above fields.
  //
  readonly effects: readonly effect[];
}

// Prepare the common part of the phase for an installation that is
// ready.
//
// There is some additional information we would like to have about the
// installation but which needn't prevent the user from using it while
// we are obtaining it.
//
function
enter_ready (cs: counters,
             i: installation,
             steam_installed: boolean,
             check = true): ready_entry
{
  // Obtain the history of the channel to which the installation
  // belongs. Note that if we are holding a particular release of
  // the channel, we still want to show the channel's history so
  // that the user can choose another release from it.
  //
  const h = launch (cs, "disposable", {operation: "fetch_history",
                                       channel:   i.target.channel});

  // We would also like to establish whether the shortcuts the user
  // expects to have are still there. The fact that we recorded the
  // desired shortcuts in the installation doesn't tell us whether
  // they have since been removed outside Xi.
  //
  // There is little point in doing the check if we are about to
  // change the desired shortcuts, which is the case when retrying
  // a shortcut change. The caller can suppress it in this case.
  //
  const m = check
    ? launch (h.counters, "disposable", {operation: "find_missing",
                                         choice:    i.shortcuts.wanted})
    : null;

  // Make sure we use the counters after the last operation we
  // actually prepared.
  //
  const c = m === null ? h.counters : m.counters;
  const n = c.next_choice;

  // Assign an id to the installed release before obtaining the
  // history.
  //
  // The installed release may not occur in the history returned
  // by the CDN (for example, it may have fallen out of whatever
  // portion of the history we are keeping). We still need a way
  // to identify the release we are showing as installed.
  //
  // If the release does occur in the history, settle_history()
  // will use this same id for its entry.
  //
  return {
    counters: {...c, next_choice: n + 1},
    fields:   {installation:    i,
               installed:       make_release_id (n),
               history:         {kind: "loading", op: h.op},
               missing:         {status: "unknown",
                                 op:     m === null ? null : m.op},
               steam_installed},
    effects:  m === null ? [h.effect] : [h.effect, m.effect],
  };
}

// Go to ready with the specified installation.
//
// The caller may have some effects associated with leaving the previous
// phase which need to be carried out before we start the background work
// associated with the new one.
//
function
ready (s: state,
       i: installation,
       steam_installed = false,
       fx: readonly effect[] = []): transition
{
  // Prepare a fresh set of information about the installation.
  // In particular, if we got here after updating the installation
  // then the history we were showing previously may be the history
  // of another channel.
  //
  const en = enter_ready (s.counters, i, steam_installed);

  // Carry out the effects supplied by the caller first. Typically
  // these will abandon some outstanding work associated with the
  // previous installation before starting the corresponding work
  // for the new one.
  //
  return go (s, en.counters, {kind: "ready", ...en.fields},
             [...fx, ...en.effects]);
}

// Extract the part of a phase that describes a ready installation.
//
function
to_ready_fields (f: ready_fields): ready_fields
{
  // Much like to_planned(), we construct the result explicitly
  // since the value passed to us will normally have some additional
  // fields associated with the phase from which it came.
  //
  // Note that this also preserves any operations associated with
  // the history and the shortcut check. A change of phase needn't
  // interrupt these operations if the new phase can make use of
  // their results.
  //
  return {
    installation:    f.installation,
    installed:       f.installed,
    history:         f.history,
    missing:         f.missing,
    steam_installed: f.steam_installed,
  };
}

// Prepare the effects necessary to abandon the background work
// associated with a ready installation.
//
function
abandon_ready (f: ready_fields): effect[]
{
  const fx: effect[] = [];

  // We keep the history operation's id only for as long as we are
  // waiting for it. Once we have the history (or a failure to obtain
  // it), there is no operation left to abandon.
  //
  if (f.history.kind === "loading")
    fx.push ({kind: "abandon", op: f.history.op});

  // The shortcut check is represented somewhat differently since
  // its status is kept separately from the operation id. In
  // particular, the status can be unknown without there being an
  // operation running to establish it.
  //
  if (f.missing.op !== null)
    fx.push ({kind: "abandon", op: f.missing.op});

  return fx;
}

// Start an update of the installation to the specified target.
//
// We can get here directly from ready or from retrying a failed update.
// In the latter case the caller has prepared the common part of the
// phase and the effects necessary to start its background operations.
//
function
update (s: state,
        cs: counters,
        f: ready_fields,
        fx: readonly effect[],
        to: resolve_input): transition
{
  // The installation describes what we have at the moment and to
  // describes what we wish to arrive at. It is up to the operation
  // to resolve the target and work out what changes to the
  // installation are necessary.
  //
  const started = launch (cs, "mutating", {operation:    "update",
                                           installation: f.installation,
                                           to});

  // Keep showing the information about the current installation
  // while the update is in progress. We cannot describe the new
  // installation as installed until the operation has finished
  // putting it in place.
  //
  // Note that we retain to in the phase so that in the case of a
  // failure we can retry the update the user originally requested.
  // The installation may still be following its previous channel
  // at that point.
  //
  // Any background work associated with the common fields can
  // continue since the phase will still be in a position to
  // receive its outcomes.
  //
  return go (s, started.counters, {kind:     "updating",
                                   op:       started.op,
                                   to,
                                   progress: null,
                                   ...f}, [...fx, started.effect]);
}

// Start changing the shortcuts associated with the installation.
//
function
change_shortcuts (s: state,
                  cs: counters,
                  f: ready_fields,
                  fx: readonly effect[],
                  c: shortcut_choice): transition
{
  // The operation gets the current installation and the choice
  // the user wants us to apply to it. Keep the installation in
  // the phase as it was until we know that the operation has
  // successfully changed it.
  //
  const started = launch (cs, "mutating", {operation:    "change_shortcuts",
                                           installation: f.installation,
                                           choice:       c});

  // There may be a shortcut check running which is looking for
  // the shortcuts from the current installation's choice.
  //
  // Its result will be of little use once we start changing
  // those shortcuts. In particular, the operation could observe
  // a partially applied change and report a misleading result.
  //
  // Abandon the check before asking the runtime to start the
  // change.
  //
  const abandon: effect[] = f.missing.op === null
    ? []
    : [{kind: "abandon", op: f.missing.op}];

  // Note that we reset the missing status even if there was no
  // check running. A previously established status describes the
  // shortcuts as they were and we are about to invalidate it.
  //
  // The next check will be started upon entering ready with the
  // installation returned by the operation.
  //
  return go (s, started.counters, {
    kind:    "changing_shortcuts",
    op:      started.op,
    choice:  c,
    ...f,
    missing: {status: "unknown", op: null},
  }, [...fx, ...abandon, started.effect]);
}

// Start removing the installation and Xi itself.
//
function
remove (s: state,
        cs: counters,
        f: ready_fields,
        fx: readonly effect[],
        settings: boolean): transition
{
  // Pass the installation we are managing along with the user's
  // choice as to whether their settings are to be removed.
  //
  // Removing an installation can take some time and we must retain
  // ownership of the operation until it has established its
  // outcome.
  //
  const started = launch (cs, "mutating", {operation:    "remove",
                                           installation: f.installation,
                                           settings});

  // Keep enough information about the installation to continue
  // showing the removal view. We also retain the settings choice
  // so that if the operation fails the user can retry the removal
  // with the same choice.
  //
  // @@ There is little use for the history and the shortcut check
  //    once we have started removing the installation. For now we
  //    let them settle in the same way as we do during an update.
  //    Perhaps we should abandon them upon entering removing.
  //
  return go (s, started.counters, {kind: "removing",
                                   op:   started.op,
                                   settings,
                                   ...f}, [...fx, started.effect]);
}

// Deal with the outcome of an operation owned by ready or by one of
// the phases that operates on a ready installation.
//
// Note that the information common to these phases can itself refer
// to operations. This means that we may receive outcomes that have
// nothing to do with the operation for which the current phase was
// entered.
//
function
settle_ready (s: state,
              p: Extract<phase, {kind: "ready"              |
                                       "updating"           |
                                       "changing_shortcuts" |
                                       "removing"}>,
              e: Extract<event, {kind: "outcome"}>): transition
{
  // Deal with the background operations first. The result of
  // either operation can be incorporated into the common part
  // of the phase without interfering with whatever else the
  // phase may be doing.
  //
  if (p.history.kind === "loading" && e.op === p.history.op)
    return settle_history (s, p, outcome_of (e.result, "fetch_history"));

  if (e.op === p.missing.op)
    return settle_missing (s, p, outcome_of (e.result, "find_missing"));

  // There are no other operations owned by ready itself. In the
  // other phases we are still only interested in the outcome if
  // it belongs to the operation which that phase was entered to
  // perform.
  //
  if (p.kind === "ready" || e.op !== p.op)
    return stay (s);

  switch (p.kind)
  {
    case "updating":
    {
      const o = outcome_of (e.result, "update");

      switch (o.kind)
      {
        case "done":
          // The operation has returned the installation as it is
          // after the update. The target may now belong to another
          // channel and the information we had about the previous
          // installation may no longer be applicable.
          //
          // Abandon whatever background work is still outstanding
          // and enter ready with a fresh set of information about
          // the resulting installation.
          //
          return ready (s, o.value, p.steam_installed, abandon_ready (p));

        case "failed":
          // We need to leave the ready family of phases to deal
          // with the failure. None of the background operations
          // will have an owner in the failed phase, so abandon
          // them as part of the transition.
          //
          // Retain the installation and the originally requested
          // target to reconstruct the update when retrying.
          //
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind:         "update",
                      installation: p.installation,
                      to:           p.to},
          }, abandon_ready (p));

        case "cancelled":
          // We only request cancellation of an update when
          // closing. The closing phase should have taken ownership
          // of it by the time we receive the outcome.
          //
          throw new contract_error ("update cancelled in updating");

        default:
          return unreachable (o);
      }
    }
    case "changing_shortcuts":
    {
      const o = outcome_of (e.result, "change_shortcuts");

      switch (o.kind)
      {
        case "done":
          // The installation returned by the operation describes
          // the newly applied shortcut choice.
          //
          // Entering ready will start a check for missing shortcuts
          // with that choice. We can then establish whether the
          // shortcuts on the system correspond to what we now have
          // recorded in the installation.
          //
          // @@ We could preserve the history in this case since
          //    changing the shortcuts has no effect on the
          //    installation's target. For now we go through the
          //    usual ready entry machinery.
          //
          return ready (s, o.value, p.steam_installed, abandon_ready (p));

        case "failed":
          // Retain the choice the user was trying to apply. The
          // operation may have managed to do some of the work
          // before encountering the failure and its implementation
          // needs to account for this upon retrying.
          //
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind:         "change_shortcuts",
                      installation: p.installation,
                      choice:       p.choice},
          }, abandon_ready (p));

        case "cancelled":
          throw new contract_error ("change_shortcuts cancelled");

        default:
          return unreachable (o);
      }
    }
    case "removing":
    {
      const o = outcome_of (e.result, "remove");

      switch (o.kind)
      {
        case "done":
          // We have successfully removed the installation and
          // Xi. There is nothing further for this instance to do
          // apart from finishing up any outstanding work and
          // leaving the process.
          //
          return wait (s, s.counters, [], null, {kind: "quit"},
                       abandon_ready (p));

        case "failed":
          // We couldn't finish the removal. Give the user an
          // opportunity to attempt it again with the installation
          // and settings choice they originally specified.
          //
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind:         "remove",
                      installation: p.installation,
                      settings:     p.settings},
          }, abandon_ready (p));

        case "cancelled":
          throw new contract_error ("remove cancelled");

        default:
          return unreachable (o);
      }
    }
    default:
      return unreachable (p);
  }
}

// The attempt to obtain the history of the installed channel settled.
//
// We preserve the rest of the phase since the history is maintained
// independently of any operation that may be running on the installation.
//
function
settle_history (s: state,
                p: Extract<phase, {kind: "ready"              |
                                         "updating"           |
                                         "changing_shortcuts" |
                                         "removing"}>,
                o: outcome_map["fetch_history"]): transition
{
  switch (o.kind)
  {
    case "done":
    {
      // The public release of IW4x corresponds to the build of the
      // client component. This is the component whose history we
      // use when presenting releases to the user.
      //
      // Work out which build of this component is in the target of
      // the installed release so that we can recognize its entry
      // in the history.
      //
      // Note that the same build may have been published under
      // different versions over the course of the channel's
      // history. The build id is what we are interested in here.
      //
      const b = p.installation.target.builds.find (
        (t) => t.component === "client")?.build;

      let n = s.counters.next_choice;

      // We assigned an id to the installed release when entering
      // ready, before we had the history (see enter_ready()).
      //
      // Reuse that id for the corresponding entry in the history
      // so that the renderer and the machine have a common way of
      // referring to the installed release irrespective of whether
      // it occurs in the history.
      //
      // Assign fresh ids to the other entries. The renderer can
      // use these to request a particular release without having
      // to send us back the corresponding history entry.
      //
      // @@ If the history can contain multiple entries for the
      //    installed build, then several entries here will get
      //    the installed release's id. Check whether the history
      //    format guarantees a single entry per build and what
      //    we wish to show in the case of repeated promotions.
      //
      const releases: offered_release[] = o.value.entries.map ((en) => ({
        id:    en.build === b ? p.installed : make_release_id (n++),
        entry: en,
      }));

      // We now have some releases which can be offered to the user.
      // Advance the generation explicitly since the kind of phase
      // remains the same.
      //
      // Replacing the loading history with the loaded one also
      // drops ownership of the operation which has just settled.
      //
      return {
        state:   {counters: advance ({...s.counters, next_choice: n}),
                  phase:    {...p, history: {kind: "loaded", releases}}},
        effects: [],
      };
    }

    case "failed":
      // We still have an installation that we can manage. Record
      // the failure in the history part of the phase so that we
      // can offer to fetch it again once we are in ready.
      //
      // This changes what can be offered by the view, so advance
      // the generation here as well.
      //
      return {
        state:   {counters: advance (s.counters),
                  phase:    {...p,
                             history: {kind:    "failed",
                                       failure: to_failure (o.failure)}}},
        effects: [],
      };

    case "cancelled":
      // When abandoning the history operation we either leave the
      // ready family of phases or replace its history with a newly
      // started request. In either case this outcome should have
      // been dropped before getting here.
      //
      throw new contract_error ("fetch_history cancelled without a request");

    default:
      return unreachable (o);
  }
}

// The check for missing shortcuts settled.
//
function
settle_missing (s: state,
                p: Extract<phase, {kind: "ready"              |
                                         "updating"           |
                                         "changing_shortcuts" |
                                         "removing"}>,
                o: outcome_map["find_missing"]): transition
{
  switch (o.kind)
  {
    case "done":
      // We now know whether the shortcuts described by the
      // installation are present on the system.
      //
      // This can affect which shortcut changes we are prepared to
      // accept from the user. For example, if we discover that a
      // shortcut is missing, the user can ask us to apply the
      // current choice again to put it back.
      //
      // The check also establishes whether Steam is installed,
      // which affects whether we can offer to create Steam
      // shortcuts.
      //
      // Advance the generation since the result of the check can
      // change what the user is being offered.
      //
      return {
        state:   {counters: advance (s.counters),
                  phase:    {...p,
                             missing:         {status: o.value.missing,
                                               op:     null},
                             steam_installed: o.value.steam_installed}},
        effects: [],
      };

    case "failed":
      // We couldn't establish the presence of the shortcuts. Leave
      // their status unknown, which is the most we can say about
      // them in this case.
      //
      // In particular, we mustn't infer from the failure that the
      // shortcuts are either present or missing. Keep the previous
      // information about Steam as well.
      //
      // Note that the check has nevertheless settled and there is
      // no operation left for this phase to own.
      //
      return {
        state:   {counters: advance (s.counters),
                  phase:    {...p, missing: {status: "unknown", op: null}}},
        effects: [],
      };

    case "cancelled":
      // An abandoned check will have had its id cleared (or the
      // whole phase replaced) by the time its outcome arrives.
      //
      throw new contract_error ("find_missing cancelled without a request");

    default:
      return unreachable (o);
  }
}

// Retry the work described by a failed phase.
//
// The retry value contains the information we need to reconstruct the
// operation which failed. We have deliberately retained this information
// in the machine so that there is no need for the renderer to remember
// how we arrived at the failure.
//
// Note that retrying an operation always gives us another operation id.
// Any events from the earlier attempt will still refer to the earlier
// id and will be dropped if they arrive in the meantime.
//
function
retry (s: state, r: retry): transition
{
  switch (r.kind)
  {
    case "plan":
    {
      // The attempt to obtain the plan failed but we still have
      // the session with which we attempted it. Use the same
      // session to ask Steam for the plan again.
      //
      const started = launch (s.counters, "disposable", {
        operation: "plan",
        session:   r.session,
      });

      return go (s, started.counters, {kind:    "checking_ownership",
                                       op:      started.op,
                                       session: r.session,
                                       account: r.account}, [started.effect]);
    }
    case "resolve":
      // Start the resolution and the survey afresh. In particular,
      // the amount of free space on the drives may have changed
      // since the previous attempt.
      //
      return resolve (s, to_planned (r), r.channel);

    case "abandon_session":
    {
      // We have already established that the account doesn't own
      // the game but couldn't finish disposing of the account.
      //
      // Return to no_game with another abandonment operation
      // outstanding. Going back to sign in with another account
      // becomes available once this operation has settled.
      //
      const started = launch (s.counters, "mutating", {
        operation: "abandon_session",
        session:   r.session,
      });

      return go (s, started.counters, {kind:    "no_game",
                                       op:      started.op,
                                       session: r.session,
                                       account: r.account}, [started.effect]);
    }
    case "commit_installation":
    {
      // Retry the commit of the installation that the user
      // authorized previously.
      //
      // Note that we have the complete installation here and
      // shouldn't attempt to reconstruct it from the current state
      // of the channel on the CDN or from another survey of the
      // drives. We are trying to commit the same installation.
      //
      const started = launch (s.counters, "mutating", {
        operation: "commit_installation",
        record:    {version: 2, installation: r.installation},
        session:   r.session,
      });

      return go (s, started.counters, {kind:         "committing",
                                       op:           started.op,
                                       installation: r.installation,
                                       ...to_planned (r)}, [started.effect]);
    }
    case "download":
      // Depending on how we arrived at the failure, we may or
      // may not already have a usable Steam session. Let resume()
      // deal with establishing the session if necessary.
      //
      return resume (s, r.installation, r.access);

    // These operations have all the information they need in the
    // installation. We use the same machinery as when we started
    // them originally.
    //
    case "finish":  return run (s, "finishing", r.installation);
    case "recover": return run (s, "recovering", r.installation);
    case "verify":  return run (s, "verifying", r.installation);

    case "update":
    {
      // We discarded the common part of the ready phase when we
      // went to failed, including any background work associated
      // with it.
      //
      // Prepare another such set of fields here so that we can
      // go directly to updating without having to enter ready
      // in between.
      //
      // For now we assume Steam isn't installed until we have
      // established otherwise with the shortcut check.
      //
      const en = enter_ready (s.counters, r.installation, false);

      return update (s, en.counters, en.fields, en.effects, r.to);
    }
    case "change_shortcuts":
    {
      // Much the same reasoning as in the update case except
      // that there is little point in starting a check for the
      // shortcuts we are about to change.
      //
      // In fact, change_shortcuts() would immediately produce an
      // effect to abandon such a check. Save the runtime from
      // having to start an operation we already know we won't
      // make use of.
      //
      const en = enter_ready (s.counters, r.installation, false, false);

      return change_shortcuts (s, en.counters, en.fields, en.effects, r.choice);
    }
    case "remove":
    {
      // Reconstruct the common fields for the removal view and
      // proceed with the removal using the original settings
      // choice.
      //
      // @@ See the comment in remove() about the usefulness of
      //    the background work in this phase. In the case of a
      //    retry we could avoid starting it altogether if we
      //    decide we have no use for its results.
      //
      const en = enter_ready (s.counters, r.installation, false);

      return remove (s, en.counters, en.fields, en.effects, r.settings);
    }
    default:
      return unreachable (r);
  }
}

// The sign-in operation settled.
//
// We use the operation id to refer to the Steam session established by
// a successful sign-in. The service retains the session after the
// operation has settled, so this id continues to have meaning even
// after the machine has ceased to own the sign-in operation.
//
function
settle_sign_in (s: state,
                p: Extract<phase, {kind: "signing_in" | "steam_guard" |
                                    "signing_in_qr" | "restoring"}>,
                o: outcome<sign_in_value, sign_in_failure>): transition
{
  // Normalize the information about an installation to resume.
  //
  // In restoring there is necessarily an installation to resume
  // since this is why we attempted to restore the session in the
  // first place. In the other phases we may be signing in either
  // to resume an installation or to establish a new one.
  //
  const resume = p.kind === "restoring" ? p.installation : p.resume;

  switch (o.kind)
  {
    case "done":
    {
      // If we have already committed an installation, then the
      // reason we needed to sign in was to get back the means of
      // downloading its Steam depots.
      //
      // We already have the description of the installation and
      // can let the download operation proceed with it.
      //
      // @@ If the user signed in with another account while
      //    resuming, we may wish to establish that this account
      //    can obtain the recorded depots before getting to the
      //    download itself. For now we leave dealing with access
      //    to the depots to the download operation.
      //
      if (resume !== null)
        return download (s, resume, p.op);

      // Otherwise this is a sign-in as part of establishing an
      // installation. Find out whether the account can obtain MW2
      // and what obtaining it will involve.
      //
      // Note that the plan gets an operation id of its own and
      // refers to the Steam session using the id of the sign-in
      // operation which established it.
      //
      const started = launch (s.counters, "disposable", {operation: "plan",
                                                         session:   p.op});

      // Use the account returned by the sign-in operation. This
      // is the account the service established the session for.
      //
      return go (s, started.counters, {kind:    "checking_ownership",
                                       op:      started.op,
                                       session: p.op,
                                       account: o.value.account},
                 [started.effect]);
    }

    case "failed":
      if (p.kind === "signing_in_qr")
        return go (s, s.counters, {kind:    "qr_failed",
                                   account: p.account,
                                   failure: to_sign_in_failure (o.failure),
                                   resume}, []);

      // We couldn't establish a session. Return to the form with
      // the account we attempted to sign in with and the reason
      // the attempt failed.
      //
      // In particular, if this was an attempt to sign in with a
      // saved token, the user now has the opportunity to supply
      // their credentials.
      //
      // Preserve the installation to resume, if any, across this
      // fallback to the sign-in form.
      //
      return go (s, s.counters, {
        kind:             "sign_in",
        account:          p.account,
        previous_failure: to_sign_in_failure (o.failure),
        resume,
      }, []);

    case "cancelled":
      // A cancelled sign-in leaves us without a session and there
      // is little we can do apart from offering the user another
      // attempt.
      //
      // We have no failure to explain in this case. Note that the
      // installation to resume still needs to be carried forward.
      //
      return go (s, s.counters, {kind:             "sign_in",
                                 account:          p.account,
                                 previous_failure: null,
                                 resume}, []);

    default:
      return unreachable (o);
  }
}

// The sign-in operation is asking for a Steam Guard code.
//
function
step_guard (s: state, e: Extract<event, {kind: "guard"}>): transition
{
  const p = s.phase;

  // We can only make use of a challenge if it comes from the
  // sign-in we are currently waiting for.
  //
  // In particular, the user may have gone back to the sign-in form
  // and started another sign-in in the meantime. A challenge from
  // the earlier attempt shouldn't be presented as a challenge
  // belonging to the new one.
  //
  // Note that after submitting a code we return to signing_in,
  // which allows the operation to ask for another code if the
  // previous one was refused.
  //
  // @@ We currently expect a sign-in using a saved token in
  //    restoring to either succeed or fail without asking for a
  //    Steam Guard code. Check that this is an invariant of the
  //    service.
  //
  if (p.kind !== "signing_in" || p.op !== e.op)
    return stay (s);

  // Retain ownership of the sign-in while waiting for the user
  // to supply the code. The challenge describes what we need to
  // ask of the user and the operation id tells us where the
  // submitted code will eventually have to go.
  //
  return go (s, s.counters, {kind:       "steam_guard",
                             op:         p.op,
                             account:    p.account,
                             challenge:  e.challenge,
                             wrong_code: e.wrong_code,
                             resume:     p.resume}, []);
}

function
sign_in_qr (s: state,
            account: string | null,
            resume: installation | null): transition
{
  // As with the other means of signing in, the authentication operation
  // is disposable. The user may decide to go back to the sign-in page
  // at any point, including after having scanned the challenge but before
  // approving the sign-in.
  //
  // Note that we don't pass the account to the operation. We retain it
  // for the purposes of reconstructing the sign-in page if the user
  // decides to go back to password authentication. The account we actually
  // end up signing in to will depend on which account the user is using
  // in the Steam app.
  //
  const started = launch (s.counters, "disposable", {
    operation: "sign_in",
    input:     {kind: "qr"},
  });

  // At this point we can present the QR sign-in page but we don't yet
  // have anything to display in the place of the actual QR code. The
  // challenge will come from the operation in a separate notification
  // once the Steam client has established the authentication session.
  //
  // Keep the operation ID in the phase so that we can associate the
  // subsequent notifications with this particular attempt at signing in.
  //
  // Note that we carry the installation to be resumed through this phase
  // just as we do through password authentication. Initiating a new
  // authentication session has no bearing on which installation we are
  // trying to resume.
  //
  return go (s, started.counters, {kind:      "signing_in_qr",
                                   op:        started.op,
                                   account,
                                   challenge: null,
                                   scanned:   false,
                                   resume}, [started.effect]);
}

function
step_qr (s: state, e: Extract<event, {kind: "qr"}>): transition
{
  const p = s.phase;

  // By the time a notification gets here we may no longer be interested
  // in the authentication operation that produced it. For example, the
  // user could have gone back to the sign-in page just as we received
  // another challenge from Steam.
  //
  // Checking the phase alone is insufficient here. Consider the case
  // where the user goes back and then immediately starts another QR
  // sign-in. We are once again in the signing_in_qr phase but the
  // notification may belong to the previous operation.
  //
  // So only process notifications pertaining to the operation associated
  // with the current phase.
  //
  if (p.kind !== "signing_in_qr" || p.op !== e.op)
    return stay (s);

  const r = e.report;

  switch (r.kind)
  {
    // We may receive several challenges over the course of a single
    // authentication operation. As far as the renderer is concerned,
    // each of them supersedes whatever challenge it is currently
    // displaying.
    //
    // Reset scanned here since we haven't been told that the user has
    // scanned this particular challenge. In the usual case it will
    // already be false.
    //
    // @@ We identify the authentication operation in these notifications
    //    but not the individual challenge within the operation. So we
    //    rely on the client reporting the challenges and their scanning
    //    in the appropriate order.
    //
    case "challenge":
      return go (s, s.counters, {...p, challenge: r.url, scanned: false}, []);

    // Having scanned the challenge, the user still has to approve the
    // sign-in in the Steam app. All we need to do here is let the
    // renderer know that we have reached this point so that it can
    // replace the scanning instructions with the approval instructions.
    //
    // Note that we retain the challenge for now since it is still used
    // in rendering the page. The sign-in operation itself remains
    // outstanding and its completion will be dealt with separately.
    //
    case "scanned":
      return go (s, s.counters, {...p, scanned: true}, []);

    default:
      return unreachable (r);
  }
}

// Steam has supplied a token associated with a session.
//
// This can happen as part of signing in with a password or as part of
// renewing a token of a session that we have been using for some time.
//
// The token is something we may wish to use upon a subsequent invocation
// of Xi. We need to establish that it belongs to a session which is
// still of interest to the machine before asking for it to be saved.
//
function
step_token (s: state, e: Extract<event, {kind: "token"}>): transition
{
  const p = s.phase;

  let owned: boolean;

  switch (p.kind)
  {
    case "restoring":
      // We haven't yet received the outcome of the sign-in that
      // will establish the session. The id by which we refer to
      // it at this point is the sign-in operation's id.
      //
      owned = p.op === e.op;
      break;

    case "signing_in":
    case "steam_guard":
    case "signing_in_qr":
      // The session is in the process of being established by
      // the sign-in we own. Steam may supply the token before
      // the outcome of the sign-in reaches us.
      //
      owned = p.op === e.op;
      break;

    case "checking_ownership":
    case "channel":
    case "resolving":
    case "location":
    case "shortcuts":
    case "committing":
      // We are now past the sign-in itself and refer to the
      // resulting session explicitly in the phase.
      //
      // Note that in phases such as checking_ownership and
      // committing, p.op refers to another operation which is
      // making use of the session. We are interested in the
      // session's id here.
      //
      owned = p.session === e.op;
      break;

    case "downloading":
    case "pausing":
    case "paused":
      // Keep accepting token renewals while we are making use of
      // the Steam session for the installation.
      //
      // In particular, pausing a download doesn't dispose of
      // the session. It remains available so that we can continue
      // the download without signing in again.
      //
      owned = p.session === e.op;
      break;

    default:
      // There is no session of interest to the machine in these
      // phases as far as saving its token is concerned.
      //
      // In particular, no_game is in the process of abandoning the
      // account. Saving another token for it could undo part of
      // what we are trying to accomplish by abandoning it.
      //
      // @@ Some of the retry values can also refer to a live
      //    session (a rate-limited download, for example). For
      //    now we don't accept token renewals from such sessions
      //    while waiting for the retry. We should establish
      //    whether there is a possibility of losing a usable
      //    token this way.
      //
      owned = false;
  }

  // Bail out if this is a token from an account which the current
  // phase is no longer making use of.
  //
  if (!owned)
    return stay (s);

  // Ask for the token to be saved without retaining it as part
  // of the machine's state. There is no change to what we are
  // showing to the user as a result of receiving the token, so
  // there is no need to construct another state or advance the
  // generation.
  //
  return {
    state:   s,
    effects: [{kind: "save_token", session: e.op, token: e.token}],
  };
}

// Handle a progress report from a running operation.
//
function
step_progress (s: state, e: Extract<event, {kind: "progress"}>): transition
{
  const p = s.phase;

  switch (p.kind)
  {
    case "verifying":
    {
      // The check reports the total as soon as it knows what it has
      // to download, which is nothing at all in the usual case. Once
      // there is something, show it as a repair the user can pause.
      //
      // Note that verifying accepts no intents, so advancing the
      // generation here loses nothing.
      //
      if (p.op !== e.op || e.progress.total === 0)
        return stay (s);

      return go (s, s.counters, {kind:         "repairing",
                                 op:           p.op,
                                 installation: p.installation,
                                 progress:     e.progress}, []);
    }
    case "downloading":
    case "pausing":
    case "updating":
    case "repairing":
    case "repair_pausing":
    {
      // Bail out if this is not the operation whose progress we
      // are currently presenting. Note that by the time we get
      // around to processing a progress event, the operation
      // that sent it may have already settled and we may have
      // started another one of the same kind.
      //
      if (p.op !== e.op)
        return stay (s);

      // Note that asking an operation to pause does not mean that
      // it has stopped doing work. There may still be some work
      // that it needs to finish before it can leave the installation
      // in a state from which we can resume the download. So we
      // continue to account for its progress until it settles.
      //
      // There is a bit of special handling here for a download that
      // we have resumed after a pause (see download()). In this case
      // we already have a progress value from the previous invocation
      // of the operation. The new invocation has to establish how
      // much of the installation is on disk and, as it goes about
      // doing so, will report progress starting from zero.
      //
      // As far as the user is concerned, all this work has already
      // been accounted for in the progress that we are showing.
      // So we keep the previous value until the operation comes
      // up with one that takes us further along.
      //
      // Note that we can only do this for as long as the two
      // progress values refer to the same amount of work. The
      // operation may have arrived at a different total after
      // examining what needs to be downloaded, in which case
      // we take its new account of the work as it is.
      //
      const q = p.progress;
      const n = e.progress;
      const r = q !== null &&
                q.step === "fetching" &&
                n.step === "fetching" &&
                q.total === n.total &&
                q.done > n.done ? q : n;

      // The only thing we are changing about the current phase is
      // how far along the operation is. Everything the user could
      // do with the previous presentation of this phase they can
      // still do with the new one.
      //
      // So we deliberately leave the generation alone here.
      // Consider, for example, the user pressing Pause at about
      // the same time as the operation reports some progress.
      // By the time we get to processing the intent, we may have
      // already processed the progress event. Had we advanced the
      // generation, we would have discarded a perfectly valid
      // request to pause the very same operation.
      //
      return {state: {...s, phase: {...p, progress: r}}, effects: []};
    }
    default:
      // We are no longer in a phase in which we have any use for
      // progress reports. This can happen if an operation settled
      // with some of its progress events still awaiting delivery.
      // There is nothing left for us to update in this case.
      //
      return stay (s);
  }
}

// The runtime is telling us that a time for which we asked to be
// notified has come.
//
function
step_tick (s: state, e: Extract<event, {kind: "tick"}>): transition
{
  const p = s.phase;

  // At the moment the only use we have for ticks is to establish
  // that a wait imposed by Steam has elapsed.
  //
  // Note that we may have left the phase for which we originally
  // scheduled the tick by the time it arrives. We may even have
  // entered another rate_limited phase in the meantime.
  //
  // Check the time supplied with the event against the time we
  // are currently waiting for. A tick for an earlier time cannot
  // satisfy a later wait.
  //
  // There is nothing further to do if retry is already available
  // or if Steam didn't supply a time in the first place.
  //
  if (p.kind !== "rate_limited"  ||
      p.retry_available          ||
      p.retry_at_ms === null     ||
      e.at_ms < p.retry_at_ms)
    return stay (s);

  // The wait has elapsed and we can now offer the user another
  // attempt. We leave it to the user to initiate the attempt.
  //
  // Advance the generation since an action which we were
  // previously refusing is now available from the same kind
  // of view.
  //
  return {
    state:   {counters: advance (s.counters),
              phase:    {...p, retry_available: true}},
    effects: [],
  };
}

// Start closing Xi.
//
// Closing can involve some work of its own and needn't result in the
// process going away immediately. In particular, we may have an
// operation running which needs to bring the installation to a
// recoverable state before it can stop.
//
// The general arrangement is to cease owning the disposable operations
// and to retain ownership of the mutating operation until it settles.
// We then deal with anything else that needs to be done before asking
// the runtime to quit.
//
// Note that abandoning an operation at the machine level doesn't mean
// that the operation has ceased to exist in the runtime. The runtime
// still needs to bring such operations to an end before leaving the
// process.
//
function
close (s: state, after: close_after): transition
{
  const p = s.phase;

  // We can receive another request to close while in the process
  // of closing (for example, another request originating from
  // the window).
  //
  // We have already committed ourselves to closing at this point
  // and there is no reason to issue the cancellation requests
  // again or to disturb the work that closing may have started
  // in the meantime.
  //
  if (p.kind === "closing")
    return stay (s);

  // Establish which operations the phase currently owns. The
  // treatment of an operation during closing follows from its
  // class (see ownership_of()).
  //
  const own = ownership_of (p);

  // We no longer have any use for the results of the disposable
  // operations. Ask the runtime to abandon them and cease owning
  // them as part of the transition to closing.
  //
  // We don't have to wait for their outcomes at the machine
  // level since the runtime takes care of bringing them to an
  // end before quitting.
  //
  const fx: effect[] = own.disposable.map ((op) => ({kind: "abandon", op}));

  // A mutating operation needs to settle before we can proceed
  // with any further mutating work involved in closing.
  //
  // Ask it to cancel. Note that it may not be able to cancel
  // at the point it has reached, and it may settle with a
  // successful or failed outcome instead. For closing it is the
  // fact that the operation has settled which matters.
  //
  if (own.mutating !== null)
    fx.push ({kind: "cancel", op: own.mutating});

  // If we are in the middle of downloading the installation, we
  // need to disconnect the associated Steam session in a way
  // that leaves its saved token available for resuming the
  // installation upon the next invocation of Xi.
  //
  // Note that a paused download no longer has an operation
  // running but still has a session. We need to disconnect it
  // as well.
  //
  // We cannot start the disconnection while the download may
  // still be making use of the session. Pass the session id
  // to wait() so that the disconnection can be started once
  // the outstanding mutating operation has settled.
  //
  // @@ A failed or rate-limited download can retain its session
  //    in the retry value. Check whether closing from such a
  //    phase should perform the same explicit disconnection,
  //    particularly with respect to the lifetime of the token.
  //
  const ss = p.kind === "downloading" ||
             p.kind === "pausing"     ||
             p.kind === "paused" ? p.session : null;

  return wait (s,
               s.counters,
               own.mutating === null ? [] : [own.mutating],
               ss,
               after,
               fx);
}

// Advance the closing sequence.
//
// We use this both when initially going to closing and when an operation
// which closing owns settles.
//
// The live list contains the operations that the machine needs to see
// settle before proceeding. The session, if specified, is a bit of work
// that we still need to start once those operations have settled.
//
function
wait (s: state,
      cs: counters,
      live: readonly op_id[],
      ss: session_id | null,
      after: close_after,
      fx: readonly effect[]): transition
{
  // There is still an operation that needs to settle. Retain the
  // ids we are waiting for along with any session we will need
  // to disconnect subsequently.
  //
  // Note that the new phase takes ownership of these operations
  // before the supplied effects are carried out. In particular,
  // the outcome of an operation cancelled by one of the effects
  // will be dealt with by closing.
  //
  if (live.length !== 0)
    return go (s, cs, {kind: "closing", live, disconnect: ss, after}, fx);

  // At this point there are no mutating operations still owned
  // by the machine and we can safely start disconnecting the
  // Steam session, if there is one to disconnect.
  //
  if (ss !== null)
  {
    const started = launch (cs, "mutating", {operation: "disconnect",
                                             session:   ss});

    // Having started the disconnection, we now wait for it in
    // much the same way as we waited for the download.
    //
    // Clear disconnect since the work it describes is now
    // represented by the operation in live. Otherwise, when
    // that operation settles and we call wait() again, we would
    // start another disconnection of the same session.
    //
    return go (s, started.counters, {kind:       "closing",
                                     live:       [started.op],
                                     disconnect: null,
                                     after},
               [...fx, started.effect]);
  }

  // There is nothing further the machine needs to wait for or
  // start. Ask the runtime to finish closing.
  //
  // Note that quit means that the machine is done. The runtime
  // may still have some disposable operations which were
  // abandoned earlier and which haven't settled yet. It is
  // responsible for waiting for them before actually leaving
  // the process.
  //
  return go (s, cs, {kind: "closing", live: [], disconnect: null, after},
             [...fx, {kind: "quit"}]);
}

// The operations owned by a phase, classified according to what we
// are allowed to do with them.
//
// The machine makes use of this information when closing. The runtime
// also uses it to establish that a mutating operation which it has
// started remains owned by the machine until the operation has settled.
//
// Note that ownership here refers to the operation ids held by the
// phase. The runtime may have some additional operations which the
// machine has abandoned but which haven't yet come to an end.
//
export interface ownership
{
  // The operations whose outcomes we can cease being interested
  // in without having to wait for the operations themselves to
  // settle.
  //
  readonly disposable: readonly op_id<"disposable">[];

  // The operation which needs to remain owned until it settles.
  //
  // Note that there can be at most one such operation running
  // at a time. This is what prevents two operations from
  // concurrently making changes to the installation.
  //
  readonly mutating: op_id<"mutating"> | null;
}

// Return the ownership information described by the specified phase.
//
// Keep this in step with the operations we start when entering the
// various phases. In particular, when introducing another mutating
// operation we need to account for its ownership here so that closing
// knows to wait for it.
//
export function
ownership_of (p: phase): ownership
{
  const none: ownership = {disposable: [], mutating: null};

  switch (p.kind)
  {
    case "starting":
    case "signing_in":
    case "steam_guard":
    case "signing_in_qr":
    case "restoring":
    case "checking_ownership":
      // Each of these phases owns one disposable operation.
      // We can cease waiting for its outcome when closing and
      // let the runtime finish abandoning it.
      //
      // Note that steam_guard still owns the sign-in operation
      // which asked for the code.
      //
      return {disposable: [p.op], mutating: null};

    case "resolving":
    {
      // Resolving is slightly unusual in that it can own two
      // independent operations and we may already have received
      // the outcome of either of them.
      //
      // Their ids are cleared as their outcomes are processed,
      // so only return the ones that are still present.
      //
      const d: op_id<"disposable">[] = [];

      if (p.resolve !== null)
        d.push (p.resolve);

      if (p.survey !== null)
        d.push (p.survey);

      return {disposable: d, mutating: null};
    }

    case "recovering":
    case "verifying":
    case "repairing":
    case "repair_pausing":
    case "installing_xi":
    case "handing_over":
    case "committing":
    case "downloading":
    case "pausing":
    case "finishing":
      // In each of these phases there is exactly one operation in progress
      // that can make changes to the installation.
      //
      // Note that for the purposes of ownership we are still downloading
      // when we are pausing. All we have done at that point is ask the
      // download to stop. It may still be doing some work and we must
      // retain ownership of it until it completes.
      //
      return {disposable: [], mutating: p.op};

    case "no_game":
      // This phase owns the abandonment of the Steam account
      // until the abandonment has settled. It can remain in
      // no_game after that point while waiting for the user to
      // go back, with the operation id cleared.
      //
      return {disposable: [], mutating: p.op};

    case "ready":
    case "updating":
    case "changing_shortcuts":
    case "removing":
    {
      // The phases associated with a ready installation can
      // own some background operations independently of the
      // main operation being performed on the installation.
      //
      const d: op_id<"disposable">[] = [];

      if (p.history.kind === "loading")
        d.push (p.history.op);

      if (p.missing.op !== null)
        d.push (p.missing.op);

      // Note that ready itself has no mutating operation. This
      // is precisely the phase in which we allow the user to
      // initiate one.
      //
      // The other phases retain the ready fields while performing
      // the corresponding mutating operation, whose id is kept
      // separately in the phase.
      //
      return {disposable: d, mutating: p.kind === "ready" ? null : p.op};
    }

    case "unreadable":
    case "unsupported":
    case "damaged":
    case "install_xi":
    case "handover_failed":
    case "welcome":
    case "sign_in":
    case "qr_failed":
    case "channel":
    case "location":
    case "shortcuts":
    case "paused":
    case "repair_paused":
    case "rate_limited":
    case "no_space":
    case "failed":
    case "closing":
      // These phases have no operations to report through this
      // interface.
      //
      // Note that some of them can refer to a Steam session.
      // Having a session available for use is independent of
      // owning the operation which originally established it.
      //
      // Closing is a special case in that it keeps the ids of
      // the operations it is waiting for in its live list. At
      // that point we only need to know whether an operation
      // has settled and there is no longer any use for the
      // distinction made by this interface.
      //
      return none;

    default:
      return unreachable (p);
  }
}
