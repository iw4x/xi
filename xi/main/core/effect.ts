import type {
  channel,
} from "../../shared/intent";

import type {
  secret,
} from "../../shared/secret";

import type {
  client,
  shortcut_choice,
} from "../../shared/view";

import type {
  download_input,
  installation,
  op_id,
  operation_class,
  record,
  resolve_input,
  session_id,
  sign_in_input,
} from "./contract";

// What the machine asks the runtime to do (see section 3.7 of the design).
//
// The machine itself does no work outside of computing its next state. If,
// for example, entering that state involves reading something from disk,
// then the machine describes what is to be read and leaves it to the runtime
// to arrange for this to happen. The result of the read will eventually
// come back to the machine as another event.
//
// Note that the runtime carries out the effects of a step in the order in
// which the machine produces them. The machine can rely on this ordering
// when requesting something that depends on an earlier effect having been
// acted upon. This says nothing about the order in which asynchronous
// operations started by these effects will complete.
//

// A request to start an operation.
//
// The request contains the information that the runtime needs to start
// the operation. In particular, the runtime should be able to do this
// without consulting the state of the machine. Think of the case where
// the machine has already moved on to another state by the time some part
// of the operation gets around to using its input.
//
// The name of the operation determines its class (see operation_classes
// below). The id with which the machine starts it must be of that class.
//
export type request =

  // Establish what, if anything, we have to work with on startup. We leave
  // the interpretation of what was found to the machine, which will then
  // decide how to proceed.
  //
  | {readonly operation: "load"}

  // Start signing in to Steam.
  //
  // Note that signing in may involve an exchange with the user before the
  // operation can complete. In particular, if Steam asks for a Steam Guard
  // code, the machine will have to arrange for the user to supply one and
  // give it to the runtime (see the submit_code effect below).
  //
  | {readonly operation: "sign_in"; readonly input: sign_in_input}

  // Work out what we will need to obtain from Steam using the session that
  // we have established.
  //
  // At this point we are still figuring out what an installation would
  // entail. The user may decide to go back and sign in with another account,
  // in which case whatever we have worked out for this session is of no
  // further use to us.
  //
  | {readonly operation: "plan"; readonly session: session_id}

  // Resolve the requested IW4x release to something we can install.
  //
  // Note that what a channel refers to can change independently of the
  // machine. It is the result of this operation that subsequent work on
  // the selected release should be based on.
  //
  | {readonly operation: "resolve"; readonly input: resolve_input}

  // Find the locations at which we could install the game. What we learn
  // here describes the host at the time of the survey and may well be out
  // of date by the time the user makes their choice.
  //
  // In particular, we cannot take the fact that a drive had enough space
  // during the survey to mean that we will be able to install there.
  //
  | {readonly operation: "survey"}

  // Commit to the installation that we have been preparing.
  //
  // Up until this point most of what the machine has been doing can be
  // thrown away if the user changes their mind. Once we start committing
  // the installation, we have to account for the possibility that some of
  // it has made it to disk, including if the operation itself fails.
  //
  // The session is the one with which we prepared this installation.
  //
  | {readonly operation: "commit_installation";
     readonly record:    record;
     readonly session:   session_id}

  // Obtain the files for the installation described by input.
  //
  // Note that cancelling a download may leave us with some of the files
  // already on disk. We have to let the operation reach a point at which
  // we know what has been left behind before the machine can decide what
  // to do with the installation next.
  //
  | {readonly operation: "download"; readonly input: download_input}

  // Do whatever remains to be done to make the downloaded installation
  // ready for use.
  //
  // The fact that we have obtained all the files does not necessarily mean
  // that we have an installation that we can start. We only get to make
  // that assumption once the finishing operation has completed successfully.
  //
  | {readonly operation: "finish"; readonly installation: installation}

  // Recover an installation whose previous operation may have been
  // interrupted.
  //
  // In this case the machine cannot rely on having seen the event that
  // would ordinarily have told it how the previous operation ended. We
  // have to establish this from whatever was left on disk and bring the
  // installation to a state from which we can proceed.
  //
  | {readonly operation: "recover"; readonly installation: installation}

  // Verify an existing installation.
  //
  // Note that we classify verification as mutating. Until the operation
  // has completed we retain the same restrictions on what else can be done
  // with the installation as we do for an update, for example.
  //
  | {readonly operation: "verify"; readonly installation: installation}

  // Bring an existing installation to the release specified by to.
  //
  // The installation describes what we are starting with and to describes
  // what we would like to end up with. We need to keep the two distinct
  // since, if something goes wrong in between, knowing what we were trying
  // to install tells us very little about what is actually on disk.
  //
  | {readonly operation:    "update";
     readonly installation: installation;
     readonly to:           resolve_input}

  // Change the shortcuts associated with an existing installation.
  //
  // The choice describes the shortcuts that the user would like to have
  // once the operation has completed. The operation will have to establish
  // what needs doing to get there from the current state of the host.
  //
  | {readonly operation:    "change_shortcuts";
     readonly installation: installation;
     readonly choice:       shortcut_choice}

  // Remove the installation, optionally removing its settings as well.
  //
  // Note that we may get partway through removing the installation before
  // encountering something that prevents us from proceeding (a file still
  // in use, for example). Failure of this operation does not imply that we
  // still have the installation that we started with.
  //
  | {readonly operation:    "remove";
     readonly installation: installation;
     readonly settings:     boolean}

  // Obtain the release history of the specified channel.
  //
  // The history is for the benefit of the user and may arrive after they
  // have already switched to another channel. In that case there is little
  // point in making the machine wait for it and we can simply abandon the
  // operation.
  //
  | {readonly operation: "fetch_history"; readonly channel: channel}

  // Establish which of the requested shortcuts are missing.
  //
  // Note that the answer is relative to the supplied choice. For example,
  // if the user changes their choice by asking for a desktop shortcut, then
  // whatever we previously established about the missing shortcuts may no
  // longer be of use.
  //
  | {readonly operation: "find_missing"; readonly choice: shortcut_choice}

  // Dispose of a session that the machine has no further use for.
  //
  // We have to account for this operation completing since disposing of
  // the machine's reference to the session does not in itself dispose of
  // the session held by the runtime.
  //
  // Note that abandoning a disposable operation and abandoning a session
  // are two quite different things (see the abandon effect below). In the
  // latter case we are asking for some actual work to be done.
  //
  | {readonly operation: "abandon_session"; readonly session: session_id}

  // Disconnect the specified Steam session.
  //
  // The session is identified explicitly since by the time the runtime
  // acts on the request the machine may no longer consider it its current
  // session.
  //
  | {readonly operation: "disconnect"; readonly session: session_id}

  // Install Xi itself on the host.
  //
  // Note that this operation concerns the installation of Xi, which may
  // take place before we have established anything about the installation
  // of the game.
  //
  | {readonly operation: "install_xi"}

  // Hand over to an already installed copy of Xi.
  //
  // The interesting case here is when we are running from an AppImage and
  // find that Xi has already been installed. We leave the installed copy
  // to take things from there, including deciding whether it needs to
  // update itself.
  //
  | {readonly operation: "hand_over"}

  // Start the specified client from the installation.
  //
  // We treat launching the game as mutating since starting another process
  // can have consequences beyond the lifetime of this operation. The
  // machine needs to know how the attempt to start it ended before it can
  // consider the operation accounted for.
  //
  // Note that completion here refers to the attempt to launch the client.
  // We are not asking the operation to wait for the game to exit.
  //
  | {readonly operation:    "launch";
     readonly installation: installation;
     readonly client:       client};

// Keep the set of operation names derived from request since every name
// that we can start must have a corresponding request. This way adding an
// operation amounts to extending the request type and dealing with the
// resulting omissions elsewhere.
//
export type operation_name = request["operation"];

// The class of each operation (see section 3.7 of the design).
//
// The distinction we make here has to do with what the machine is allowed
// to do with an outstanding operation. In particular, can we stop caring
// about its result and carry on with something else?
//
// For a disposable operation we can arrange for its eventual completion
// to be of no interest to the machine. Take fetch_history as an example:
// if the user switches channels before we get the history, then there is
// little reason to hold up the switch waiting for an answer that we are
// going to throw away anyway.
//
// For a mutating operation we have to account for its completion, including
// if we have asked for it to be cancelled. Consider cancelling an update
// and immediately starting another one. Until the first update has stopped
// working on the installation, we cannot safely let the second one get
// hold of it.
//
// Note that disposable does not imply that the implementation of the
// operation has no side effects. Signing in to Steam, for example, may
// establish a session that will need disposing of if we have abandoned
// the operation in the meantime. The runtime has to account for such
// resources even if the machine is no longer interested in the result.
//
// Similarly, mutating is somewhat broader than modifying the installation
// on disk. What matters to us here is whether the machine can proceed
// without accounting for the outcome of the operation.
//
// @@ It would probably be worth revisiting the classification of verify
//    once its implementation has settled. For now we keep it subject to
//    the same lifetime restrictions as the other operations working on
//    an existing installation.
//
export const operation_classes: {
  readonly [k in operation_name]: operation_class
} = {
  load:                "disposable",
  sign_in:             "disposable",
  plan:                "disposable",
  resolve:             "disposable",
  survey:              "disposable",
  commit_installation: "mutating",
  download:            "mutating",
  finish:              "mutating",
  recover:             "mutating",
  verify:              "mutating",
  update:              "mutating",
  change_shortcuts:    "mutating",
  remove:              "mutating",
  fetch_history:       "disposable",
  find_missing:        "disposable",
  abandon_session:     "mutating",
  disconnect:          "mutating",
  install_xi:          "mutating",
  hand_over:           "mutating",
  launch:              "mutating",
};

// An effect produced by a step of the machine.
//
// Some effects concern an operation that may outlive the step that
// produced them. Others ask the runtime to do something on behalf of the
// machine without establishing such an operation.
//
// Note that producing an effect only expresses the machine's intention.
// For example, producing a cancel effect does not mean that the operation
// has stopped by the time we return from the step.
//
export type effect =

  // Start an operation under the id allocated to it by the machine.
  //
  // We supply the id here so that the machine can already refer to the
  // operation in its next state. There is no need for a separate exchange
  // with the runtime to find out what id it has assigned to the operation.
  //
  // Note that the type as written allows us to construct a start effect
  // whose op is of a class different from the one implied by request.
  // Constructing such an effect is an error in the machine.
  //
  // @@ Perhaps we should express this correspondence in the type itself
  //    once we see how cumbersome it makes the construction of effects.
  //
  | {readonly kind: "start"; readonly op: op_id; readonly request: request}

  // Ask the operation to stop.
  //
  // Cancellation is a request to the operation and there may be some work
  // that it still has to do before it can comply. In fact, it is quite
  // possible that the operation has already completed by the time the
  // runtime acts on this effect.
  //
  // The machine continues to account for the operation until it learns
  // how it ended.
  //
  | {readonly kind: "cancel"; readonly op: op_id}

  // Give up waiting for the result of a disposable operation.
  //
  // The machine can forget about the operation as part of the step that
  // produces this effect. The runtime is still responsible for whatever
  // work remains to be done on its end.
  //
  // Note that abandoning an operation need not mean that we can actually
  // stop it from running. For example, we may have already sent a request
  // to a remote service and have no means of recalling it. What we can do
  // is account for the eventual completion without involving the machine.
  //
  // We restrict this effect to disposable operations since forgetting a
  // mutating operation would leave the machine with no way of knowing
  // when it is safe to proceed with work that depends on its completion.
  //
  | {readonly kind: "abandon"; readonly op: op_id<"disposable">}

  // Supply a Steam Guard code to the session that requested it.
  //
  // The code is a continuation of a sign-in exchange that is already in
  // progress. We identify the session here so that a code intended for an
  // earlier sign-in attempt cannot inadvertently be submitted as part of
  // a subsequent one.
  //
  // Note that submitting the code does not mean that Steam has accepted
  // it. We will learn what happened through the events associated with
  // the sign-in exchange.
  //
  | {readonly kind: "submit_code";
     readonly op:   session_id;
     readonly code: secret}

  // Save the token obtained for the specified Steam session.
  //
  // We associate the token with its session explicitly so that the runtime
  // need not make any assumptions about which session the machine considers
  // current at the point this effect is acted upon.
  //
  // Note that the token is still a secret at this boundary. Passing it to
  // the runtime for storage does not make it suitable for inclusion in a
  // diagnostic describing the effect, for example.
  //
  | {readonly kind:    "save_token";
     readonly session: session_id;
     readonly token:   secret}

  // Arrange for the machine to be notified at the specified time.
  //
  // There is no need for the runtime to know what the machine is waiting
  // for. The machine will reconsider its current state when it receives
  // the notification and decide whether there is anything to do.
  //
  // Note that the state may have changed in the meantime, so receiving the
  // notification does not necessarily mean that the condition for which
  // we originally scheduled it is still of interest.
  //
  // We should not make any assumptions about the notification arriving
  // exactly at at_ms (the process may have been suspended, for example).
  //
  | {readonly kind: "schedule"; readonly at_ms: number}

  // Bring the existing window to the user's attention. There is no change
  // to the machine's state implied by doing this.
  //
  | {readonly kind: "focus"}

  // Ask the runtime to terminate Xi.
  //
  // By the time we produce this effect the machine should have accounted
  // for any outstanding work whose completion it needs to see before we
  // can quit. In particular, we should not rely on quitting the process
  // as a means of cancelling an operation working on the installation.
  //
  | {readonly kind: "quit"};
