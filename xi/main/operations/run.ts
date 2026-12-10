import {
  make_commit_installation,
} from "./commit-installation";

import {
  make_download,
} from "./download";

import {
  make_fetch_history,
} from "./fetch-history";

import {
  make_hand_over,
  make_install_xi,
} from "./install-xi";

import {
  make_launch,
} from "./launch";

import {
  make_load,
} from "./load";

import {
  make_plan,
} from "./plan";

import {
  make_remove,
} from "./remove";

import {
  make_resolve,
} from "./resolve";

import {
  make_abandon_session,
  make_disconnect,
} from "./session";

import {
  make_change_shortcuts,
  make_find_missing,
  make_finish,
} from "./shortcuts";

import {
  make_sign_in,
} from "./sign-in";

import {
  make_survey,
} from "./survey";

import {
  make_recover,
  make_update,
  make_verify,
} from "./update";

import {
  contract_error,
} from "../../shared/contract-error";

import {
  make_op_id,
} from "../core/contract";

import type {
  download_deps,
} from "./download";

import type {
  install_xi_deps,
} from "./install-xi";

import type {
  launch_deps,
} from "./launch";

import type {
  remove_deps,
} from "./remove";

import type {
  shortcuts_deps,
} from "./shortcuts";

import type {
  survey_deps,
} from "./survey";

import type {
  update_deps,
} from "./update";

import type {
  download_progress,
  op_id,
} from "../core/contract";

import type {
  request,
} from "../core/effect";

import type {
  result,
} from "../core/event";

// The implementation of the runtime's run() function.
//
// The machine describes what needs to be done in terms of a request, with
// enough information in it for us to perform the operation. Here we arrange
// for the corresponding implementation to be called and turn its outcome
// into something that the machine can subsequently make sense of.
//
// Note that by the time we get a request the machine has already decided
// that the operation can be started. In particular, we have no business
// looking at what the machine is currently doing to decide whether to
// carry out the request. In fact, there may have been a change of state
// between the machine issuing the request and us getting here.
//
// The runtime supplies us with the id under which it started the operation.
// It is up to the runtime to arrange for the result to get back to the
// machine under that same id (see the special case of sign-in below).
//

export type run_deps =
  download_deps & remove_deps & shortcuts_deps & survey_deps & update_deps &
  {
    // The dependencies for installing Xi itself. These are supplied when
    // running from an AppImage other than the installed one.
    //
    // Note that there is a corresponding distinction in how the machine
    // is bootstrapped. If we have no installer here, then the machine
    // should have been started in a mode from which neither install_xi
    // nor hand_over can be requested.
    //
    // @@ It would be nice if we could express the relationship between
    //    the way the machine was bootstrapped and the operations available
    //    to it in the type system. For now we check this when we get a
    //    request for one of these operations (see below).
    //
    readonly installer: install_xi_deps | null;

    // The dependencies for starting IW4x. The implementation behind these
    // depends on the platform on which Xi is running. As far as the machine
    // is concerned, starting a client is the same operation on either
    // platform.
    //
    readonly launcher: launch_deps;
  };

// Run one request to completion.
//
// Note that the result describes the outcome of performing the operation.
// An operation that has been cancelled, for example, still has an outcome
// which we return to the runtime in the usual way.
//
// The report function can be called any number of times before the result
// becomes available. It belongs to this particular invocation of run()
// and the runtime arranges for the reported progress to be associated with
// the operation's id.
//
export type run = (
  op:     op_id,
  rq:     request,
  sig:    AbortSignal,
  report: (p: download_progress) => void
) => Promise<result>;

export function
make_run (deps: run_deps): run
{
  // Construct the operations up front. Most of them simply need to be
  // given access to a subset of the services that the runtime has at its
  // disposal. We can do this once and keep the resulting functions for as
  // long as the runtime exists.
  //
  // Note that constructing an operation here does not mean starting it.
  // For example, we can construct the download operation before we know
  // where the user wants to install the game. All the information pertaining
  // to a particular download will be supplied when we eventually get a
  // request to perform one.
  //
  // There is an exception of sorts in sign-in where we need another level
  // of construction once we know the id of the session being established
  // (see below).
  //
  const load                = make_load (deps);
  const sign_in             = make_sign_in (deps);
  const plan                = make_plan (deps);
  const resolve             = make_resolve (deps);
  const survey              = make_survey (deps);
  const commit_installation = make_commit_installation (deps);
  const download            = make_download (deps);
  const finish              = make_finish (deps);
  const recover             = make_recover (deps);
  const verify              = make_verify (deps);
  const update              = make_update (deps);
  const change_shortcuts    = make_change_shortcuts (deps);
  const remove              = make_remove (deps);
  const fetch_history       = make_fetch_history (deps);
  const find_missing        = make_find_missing (deps);
  const abandon_session     = make_abandon_session (deps);
  const disconnect          = make_disconnect (deps);

  // The two operations that have to do with getting Xi itself installed
  // are a bit special in that we may have no implementation of them in
  // this invocation of Xi.
  //
  // Keep them as such (i.e., null) so that we can distinguish an operation
  // which we couldn't perform from one which we should never have been
  // asked to perform in the first place.
  //
  const i          = deps.installer;
  const install_xi = i !== null ? make_install_xi (i) : null;
  const hand_over  = i !== null ? make_hand_over (i) : null;
  const start      = make_launch (deps.launcher);

  // All the operations have provisions for reporting progress in their
  // interface. For most of them there is nothing of interest to report
  // to the machine until the operation is done.
  //
  // Supply an empty function in such cases. The actual report function
  // is passed through only for the operations for which the machine
  // expects to see intermediate progress.
  //
  const none = (): void => {};

  return async (op, rq, sig, report) =>
  {
    // There is a fairly mechanical correspondence between the alternatives
    // of request and result here. The operation member tells us which
    // implementation to call and, once we have its outcome, tells the
    // machine what kind of outcome it is looking at.
    //
    // Note that we keep this correspondence explicit in each case. In
    // particular, by the time we construct the result, the type of
    // rq.operation has been narrowed to that of the operation whose
    // outcome we are returning. This allows the compiler to check that
    // the two actually belong together.
    //
    // We pass the runtime's signal down to the operation in all cases.
    // What can be done about cancellation at any given point is something
    // that only the operation knows. Consider, for example, the case where
    // an operation has already made a change to the installation by the
    // time the signal is aborted. The operation may have some more work
    // to do before it can return an outcome that the machine can act on.
    //
    // For much the same reason we leave any interpretation of the outcome
    // to the machine. Our part in this ends once the operation has returned.
    //
    switch (rq.operation)
    {
      // Establish what we have on the machine at startup. There is no
      // installation to pass to the operation yet since obtaining that
      // information is part of what load() is supposed to do.
      //
      // The null argument is the empty input of the operation.
      //
      case "load":
        return {operation: rq.operation,
                outcome:   await load (null, sig, none)};

      // Sign-in is somewhat special in that the operation gives rise to
      // something which is going to outlive the operation itself, namely
      // a Steam session.
      //
      // We use the id under which the machine started the sign-in as the
      // id of that session. This way the machine already knows how to
      // refer to the session from the moment it issues the request. There
      // is no need for it to obtain another id from the sign-in result
      // before it can do something with the session (which may, for
      // example, be to abandon it).
      //
      // Note that sign_in() is a factory for an operation at this point.
      // We have constructed the part that knows about the services above
      // and can now construct the part that knows which session it is
      // working with.
      //
      // The machine always starts sign-in as a disposable operation, which
      // accounts for the particular kind of id we construct here. The id
      // supplied to run() is the id of an arbitrary operation as far as
      // its type is concerned.
      //
      // @@ Perhaps the relationship between the kind of request and the
      //    kind of operation id should be made explicit in the runtime's
      //    interface? At present we rely on the way the machine issues
      //    the sign-in request for this to be correct.
      //
      case "sign_in":
        return {operation: rq.operation,
                outcome:   await sign_in (make_op_id<"disposable"> (op)) (
                  rq.input, sig, none)};

      // Establish what we can install using the Steam session from the
      // preceding sign-in.
      //
      // Note that there is no need to pass any of the information used to
      // establish the session here. The session id is sufficient for the
      // Steam service to find the session on whose behalf it is supposed
      // to obtain the ownership information.
      //
      case "plan":
        return {operation: rq.operation,
                outcome:   await plan (rq.session, sig, none)};

      // Resolve what the requested IW4x release amounts to in terms of
      // content obtainable from the CDN. The input describes the release
      // that the machine wants resolved.
      //
      // At this point we are still figuring out what would need to be
      // installed. The result will give the machine something concrete
      // to work with when it gets around to arranging the download.
      //
      case "resolve":
        return {operation: rq.operation,
                outcome:   await resolve (rq.input, sig, none)};

      // Find out where we could potentially put the installation.
      //
      // There is no selected location involved in this operation. We are
      // obtaining the information from which the machine will make the
      // choice of location available to the user.
      //
      case "survey":
        return {operation: rq.operation,
                outcome:   await survey (null, sig, none)};

      // Make the prospective installation known to Xi's persistent state.
      //
      // We need both the record which the machine has decided to commit
      // and the session under which it has authorized the installation.
      // Part of committing the installation is making sure that Xi will
      // be able to obtain such a session again should it be restarted in
      // the middle of installing the game.
      //
      // Note that the details of how far we have to get before the
      // installation can be considered committed are of concern to the
      // operation. We simply return its outcome once it is done.
      //
      case "commit_installation":
        return {operation: rq.operation,
                outcome:   await commit_installation (
                  {record: rq.record, session: rq.session}, sig, none)};

      // This is the first of the operations for which we actually pass
      // the report function through.
      //
      // Downloading the game may take a considerable amount of time and
      // the machine needs to be able to account for the work done so far
      // without waiting for the operation to return. The operation itself
      // knows what part of the download it is performing at any given
      // point and can report the corresponding progress.
      //
      // Note that reporting progress leaves the operation pending as far
      // as the runtime is concerned. Its eventual outcome still has to
      // come back through the return below, including when the user has
      // requested that the download be paused in the meantime.
      //
      case "download":
        return {operation: rq.operation,
                outcome:   await download (rq.input, sig, report)};

      // Finish setting up the installation once its content is in place.
      //
      // The machine has already established which installation is being
      // worked on and it is sufficient to give the operation that
      // installation here. The operation can obtain the information about
      // the requested shortcuts from it.
      //
      case "finish":
        return {operation: rq.operation,
                outcome:   await finish (rq.installation, sig, none)};

      // Finish what a previous invocation of Xi was doing to the
      // installation when it stopped.
      //
      // In particular, the information necessary to continue a pending
      // content commit should have been kept with the installation. We
      // may have started an entirely new process since the operation that
      // left the installation in need of recovery was performed.
      //
      // This is why there is very little in the way of input to pass here.
      // The operation is expected to work out what remains to be done
      // from what it finds in the installation.
      //
      case "recover":
        return {operation: rq.operation,
                outcome:   await recover (rq.installation, sig, none)};

      // Verification can involve much the same amount of work as bringing
      // an installation up to date, depending on what we find there. So
      // arrange for its progress to reach the machine in the same way as
      // that of a download.
      //
      case "verify":
        return {operation: rq.operation,
                outcome:   await verify (rq.installation, sig, report)};

      // Bring the specified installation to the target that the machine
      // has selected for it.
      //
      // We need to supply the installation as it is currently known to the
      // machine along with the target. The update operation will establish
      // what needs to be done to get from one to the other based on the
      // actual state of the installation.
      //
      // Note that we could be asked to go back to an earlier release here
      // (for example, if the user has chosen one from the release history).
      // As far as performing the operation is concerned, this is an update
      // like any other.
      //
      case "update":
        return {operation: rq.operation,
                outcome:   await update (
                  {installation: rq.installation, to: rq.to}, sig, report)};

      // Apply a new choice of shortcuts to an existing installation.
      //
      // We pass the installation that the machine currently knows about
      // together with the new choice. This gives the operation a chance
      // to work out what needs changing with respect to the choice that
      // was in effect up to this point.
      //
      case "change_shortcuts":
        return {operation: rq.operation,
                outcome:   await change_shortcuts (
                  {installation: rq.installation, choice: rq.choice},
                  sig,
                  none)};

      // Remove the installation along with what the user has elected to
      // remove with it.
      //
      // There is a fair amount of responsibility on the part of the
      // operation here. For example, if we manage to remove some of the
      // installation and then run into a file that is still in use, we
      // should leave enough information about the installation around
      // for another attempt at removing it to be possible.
      //
      // The machine will decide what to do with its notion of the
      // installation once it gets the outcome of this attempt.
      //
      case "remove":
        return {operation: rq.operation,
                outcome:   await remove (
                  {installation: rq.installation, settings: rq.settings},
                  sig,
                  none)};

      // Obtain the releases that have been made available on the requested
      // channel. This can happen in the course of having an otherwise
      // perfectly usable installation.
      //
      // The channel in question is part of the request. In particular,
      // there is no need for the operation to obtain the current channel
      // from the installation's record since the machine has already
      // decided which channel's history it is interested in.
      //
      case "fetch_history":
        return {operation: rq.operation,
                outcome:   await fetch_history (rq.channel, sig, none)};

      // See if any of the shortcuts which the user elected to have are
      // missing. We are only obtaining information here which the machine
      // can use to decide if something needs doing about the shortcuts.
      //
      // The choice is supplied by the machine as we are interested in
      // the presence of the shortcuts that are supposed to be there.
      //
      case "find_missing":
        return {operation: rq.operation,
                outcome:   await find_missing (rq.choice, sig, none)};

      // Give up on the specified Steam session. This may be a session
      // that we were still in the process of establishing when the
      // machine decided that it had no further use for it.
      //
      // Note that the id of the session here comes from the sign-in
      // operation (see above). The request to abandon it is itself
      // performed under a different operation id. The session is still
      // referred to by its original id for as long as it exists.
      //
      case "abandon_session":
        return {operation: rq.operation,
                outcome:   await abandon_session (rq.session, sig, none)};

      // Disconnect a session that the machine no longer needs to be
      // connected to Steam.
      //
      // We keep this as a separate operation from abandoning a session.
      // The circumstances under which the machine asks us to do one or
      // the other are different and the distinction is made before the
      // request gets here.
      //
      case "disconnect":
        return {operation: rq.operation,
                outcome:   await disconnect (rq.session, sig, none)};

      case "install_xi":
      {
        // As mentioned above, getting here without an installer means
        // something has gone wrong in how the machine was bootstrapped
        // or in how it arrived at this request.
        //
        // In particular, there is nothing the user could do in response
        // to such a failure that would make the installation operation
        // available in this invocation of Xi. Its availability was
        // established when we constructed run().
        //
        // Treat this as a violation of the contract with the machine.
        //
        if (install_xi === null)
          throw new contract_error ("install_xi isn't available");

        // The installer already knows which invocation of Xi is being
        // installed from the dependencies with which it was constructed.
        // There is no further input to obtain from the request.
        //
        return {operation: rq.operation,
                outcome:   await install_xi (null, sig, none)};
      }

      // Start the requested client from the specified installation.
      //
      // Note that there may be more than one client that we can start
      // from an installation and it is up to the machine to specify
      // which one it wants. How we actually go about starting that
      // client depends on the platform and is dealt with by start().
      //
      // The lifetime of the operation here extends as far as starting
      // the client. Once we have managed to start it, the client can
      // continue running independently of Xi.
      //
      case "launch":
        return {operation: rq.operation,
                outcome:   await start ({installation: rq.installation,
                                         client:       rq.client},
                                        sig,
                                        none)};

      case "hand_over":
      {
        // Much like install_xi above, this is an operation specific to
        // running Xi from an AppImage other than the installed one.
        //
        // The installed Xi is the one that should continue to interact
        // with the user from this point on. All we need to do here is
        // arrange for it to take over from the current invocation.
        //
        // Again, getting such a request when we have no provisions for
        // performing it indicates a problem with the machine.
        //
        if (hand_over === null)
          throw new contract_error ("hand_over isn't available");

        return {operation: rq.operation,
                outcome:   await hand_over (null, sig, none)};
      }
    }

    // Note that we deliberately have no default case above. The request
    // type describes all the operations that the machine can ask us to
    // perform and each of them should be accounted for here.
    //
    // If we add another alternative to request without adding the
    // corresponding case here, then the function will have a path
    // along which it can return without producing a result. This is
    // something the compiler can diagnose from the return type of run().
    //
  };
}
