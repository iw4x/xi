import type {
  history,
} from "../../shared/content";

import type {
  intent,
} from "../../shared/intent";

import type {
  generation,
} from "../../shared/message";

import type {
  secret,
} from "../../shared/secret";

import type {
  client,
  failure,
  sign_in_failure,
  steam_guard_challenge,
} from "../../shared/view";

import type {
  download_progress,
  download_value,
  find_missing_value,
  installation,
  load_value,
  op_id,
  outcome,
  plan_value,
  qr_report,
  resolve_value,
  session_id,
  sign_in_value,
  survey_value,
  verify_result,
} from "./contract";

// Everything that can happen to the machine.
//
// The idea here is that whatever happens outside the machine eventually
// gets represented as an event and handed to it for processing. For
// example, when an operation completes, the code that performed it reports
// its outcome to the machine which then decides what to do with it based
// on the state it is currently in.
//
// Note that by the time we get around to processing an event, the state
// that gave rise to it may no longer be current. Consider, for example,
// the user going back from a screen for which we were still fetching some
// information. We may have already started another operation by the time
// the original one completes. So in most cases we need some way of
// establishing whether the event is still relevant to what the machine
// is doing (see generation, op_id, and session_id below).
//

// An intent as seen by the machine.
//
// By the time we get here, the intent has been decoded and any credentials
// supplied by the renderer have been wrapped in secret. The distinction
// is useful since much of the code dealing with events has no business
// accessing the actual contents of these credentials. In fact, we would
// like to be able to pass an event through such code without having to
// teach it which fields ought to be treated as sensitive.
//
// For the intents that carry no credentials we can use their original
// definitions. This way, if we add a field to one of these intents, there
// is no corresponding definition here that we need to keep in sync.
//
// Note that decoding the intent establishes that it is well-formed. It
// is still up to the machine to establish whether it makes sense in the
// current state. For example, a perfectly well-formed submit_code intent
// is of little use to us if we are no longer waiting for a Steam Guard
// code.
//
export type secured_intent =
  | Exclude<intent, {readonly kind: "sign_in" | "submit_code"}>
  | {readonly kind:     "sign_in";
     readonly account:  string;
     readonly password: secret}
  | {readonly kind: "submit_code"; readonly code: secret};

// The type of the outcome for each operation that the machine can ask
// the runtime to perform.
//
// We describe this correspondence in one place since we need it both
// when reporting the outcome of a particular operation and when dealing
// with an outcome whose operation is yet to be established. In the former
// case we normally know the operation at compile time (for example, the
// code implementing resolve knows that it has a resolve_value on
// success). In the latter case we need to establish which operation it
// was before we can make use of its outcome.
//
// Note that the value returned by an operation on success need only
// contain what the machine needs to continue. In particular, there are
// operations for which the interesting part is that they have completed
// successfully, with nothing further to report to the machine. For these
// we use null as the success value.
//
// The failure type is normally failure. Sign-in is somewhat special in
// this respect since we need to make a decision based on why we couldn't
// sign in (see below).
//
export interface outcome_map
{
  // The result of loading what we know about the installation at startup.
  // The machine uses this to decide how to proceed without having to know
  // how the information was kept between invocations of Xi.
  //
  readonly load:                 outcome<load_value, failure>;

  // We use a different failure type here since some of the failures are
  // effectively part of the sign-in procedure. For example, if the
  // credentials were rejected, we would normally give the user another
  // opportunity to enter them, having explained what went wrong.
  //
  // It would be rather inconvenient if the machine had to infer this
  // from a generic failure reported by the Steam implementation.
  //
  readonly sign_in:              outcome<sign_in_value, sign_in_failure>;

  // The result of preparing the plan for the installation. The plan is
  // produced outside the machine and the machine gets the information
  // it needs to proceed with it.
  //
  readonly plan:                 outcome<plan_value, failure>;

  // The result of resolving the content we intend to install. Once this
  // operation has completed, the machine has the resolved information
  // available for the rest of the installation procedure.
  //
  readonly resolve:              outcome<resolve_value, failure>;

  // The result of surveying the host for places where we could install
  // the game. The machine can then offer the user a choice based on the
  // information returned by this operation.
  //
  // Note that the information describes what we found at the time of
  // the survey. In particular, the amount of space available may have
  // changed by the time we actually get around to using it.
  //
  readonly survey:               outcome<survey_value, failure>;

  // The machine already knows what installation it is committing. What
  // it needs to know at this point is whether the runtime managed to
  // commit it.
  //
  readonly commit_installation: outcome<null, failure>;

  // The eventual outcome of the download operation. During the download
  // we may receive any number of progress events (see event below). The
  // outcome is what tells us how the operation itself ended.
  //
  readonly download:             outcome<download_value, failure>;

  // The installation as it stands after finishing the installation
  // procedure. This is the information from which we can proceed to
  // managing the installed game.
  //
  readonly finish:               outcome<installation, failure>;

  // The installation as it stands after recovery. Some of the work may
  // already have been done during a previous invocation of Xi and it is
  // up to the recovery operation to establish what can still be made
  // use of.
  //
  readonly recover:              outcome<installation, failure>;

  // The installation resulting from verification. We use the returned
  // installation as the authoritative description of what we have once
  // the operation has completed. See verify_result for what happens if
  // we find that some of the game's files need to be downloaded from
  // Steam again.
  //
  //
  readonly verify:               outcome<verify_result, failure>;

  // The installation resulting from an update. In particular, the machine
  // should get its information about what is now installed from the
  // outcome of the operation. Up until this point it only knows what we
  // were attempting to update to.
  //
  readonly update:               outcome<installation, failure>;

  // The installation with the resulting shortcut choices. It is useful
  // to get the installation back here since the machine can subsequently
  // use it in exactly the same way as the installation returned by finish.
  //
  readonly change_shortcuts:     outcome<installation, failure>;

  // There is no installation to return on successful removal.
  //
  readonly remove:               outcome<null, failure>;

  // The history obtained for the requested channel. Fetching it is a
  // separate operation since we can do without this information for some
  // time while managing an installed game.
  //
  // Note that by the time we get the history we may have switched to
  // another channel. We will need to establish whether this is still the
  // history we are interested in before using it.
  //
  readonly fetch_history:        outcome<history, failure>;

  // The result of checking for missing shortcuts.
  //
  // Much like with the history, this is information we can obtain while
  // the user is looking at the installation. We should keep in mind that
  // the user may have changed the shortcut choices since we started
  // checking them.
  //
  readonly find_missing:         outcome<find_missing_value, failure>;

  // The outcome of abandoning a Steam session that the machine no longer
  // needs. There is no further information about the session that we
  // need on success.
  //
  readonly abandon_session:      outcome<null, failure>;

  // The outcome of disconnecting. Keeping this as an operation with an
  // outcome gives the machine an opportunity to wait for the disconnect
  // to complete where it needs to do so.
  //
  readonly disconnect:           outcome<null, failure>;

  // The outcome of installing Xi itself. This should not be confused
  // with installing the game, which has its own procedure and results
  // in an installation as described above.
  //
  readonly install_xi:           outcome<null, failure>;

  // The outcome of handing over to another instance of Xi. From the
  // point of view of this instance, all we need to know is whether the
  // handover succeeded.
  //
  readonly hand_over:            outcome<null, failure>;

  // The outcome of the attempt to launch the requested client.
  //
  // @@ If we ever need to keep track of the launched game's lifetime
  //    in the machine, then we will probably need some provision for
  //    reporting what happens to it after this operation has completed.
  //
  readonly launch:               outcome<null, failure>;
}

// The result of performing a particular operation.
//
// The name of the operation determines the type of its outcome. For
// example, result_of<"resolve"> has an outcome whose success value is
// resolve_value. This is particularly useful in the runtime where we
// would like to have some common code for reporting the completion of
// an operation while retaining the type of the outcome of that operation.
//
// Note that operation identifies the kind of work that was performed.
// There can be any number of instances of the same kind of operation
// over the lifetime of the machine. The identity of the particular
// instance is carried separately by the event (see op_id below).
//
export type result_of<n extends keyof outcome_map> = {
  readonly operation: n;
  readonly outcome:   outcome_map[n];
};

// The result of an operation whose name we don't necessarily know yet.
//
// A somewhat subtle point here is why we go through a mapped type. If
// we were to simply use result_of<keyof outcome_map>, then we would end
// up with a type whose operation can be any of the operation names and
// whose outcome can independently be any of their outcomes. In
// particular, it would be possible to construct a result of a resolve
// operation with the outcome of a sign-in operation.
//
// By constructing a result_of for each operation separately and then
// taking the union of these types, we preserve the correspondence
// between the operation and its outcome. This way, once we have
// established which operation a result is for (normally by switching
// on operation), the compiler knows the type of its outcome.
//
export type result = {
  readonly [n in keyof outcome_map]: result_of<n>
}[keyof outcome_map];

// An event to be processed by the machine.
//
// For some of the events below we carry an identifier of the context
// in which the event originated. The machine needs to compare this
// identifier with what it currently has before acting on the event.
// Note that merely receiving such an event tells us nothing about
// whether the context it refers to still exists.
//
// In particular, consider what happens if the user starts an operation,
// goes back, and then starts the same kind of operation again. Looking
// at the kind of the event, or even at the kind of the operation that
// produced it, is insufficient to establish which of the two operations
// we are hearing from.
//
export type event =

  // An intent originating from a view that we presented to the renderer.
  //
  // The generation identifies the view from which the intent originated.
  // Consider, for example, two intents sent in quick succession from the
  // same view. Processing the first one may cause the machine to move
  // to another state by the time it gets around to processing the
  // second one.
  //
  // Without the generation we could inadvertently interpret the second
  // intent in the context of the new state. This is particularly easy
  // to get wrong with intents such as go_back and retry whose meaning
  // depends almost entirely on the state in which we receive them.
  //
  | {readonly kind:       "intent";
     readonly generation: generation;
     readonly intent:     secured_intent}

  // The completion of an operation previously requested by the machine.
  //
  // The operation identifier tells us which invocation of the operation
  // has completed. We need this even though the result itself already
  // carries the operation's name. For example, if we retry a failed
  // operation, we would like to be able to distinguish anything still
  // coming in from the original invocation from what we get from the
  // new one.
  //
  // Note that the operation identifier is independent of the view
  // generation. An operation may remain of interest to the machine
  // across several generations of the view it presents to the user.
  //
  | {readonly kind: "outcome"; readonly op: op_id; readonly result: result}

  // An indication of how far along an operation is.
  //
  // We can receive any number of these during the lifetime of an
  // operation. The machine can use this information to keep the view
  // up to date while the operation continues in the runtime.
  //
  // Much like with the outcome, we need to check which operation this
  // progress is for. For example, a progress notification may already
  // be on its way to us when the download is interrupted. By the time
  // we process it, we may have started another download.
  //
  // Note that reaching the total number of bytes in the progress
  // information does not establish that the operation has completed
  // successfully. There may still be some work for the operation to do
  // after the last byte has been accounted for. We will hear about the
  // completion separately via an outcome event.
  //
  | {readonly kind:     "progress";
     readonly op:       op_id;
     readonly progress: download_progress}

  // A Steam Guard challenge received as part of signing in to Steam.
  //
  // Note that here we identify the Steam session. The sign-in procedure
  // may involve several exchanges with Steam with the machine waiting
  // for input from the user in between. As far as Steam is concerned,
  // these exchanges are part of the same authentication session, and
  // this is the context in which we need to interpret the challenge.
  //
  // We carry an indication of whether the challenge is in response to
  // an incorrect code supplied earlier. The challenge itself describes
  // what Steam is asking for now. From that information alone we
  // couldn't necessarily tell whether this is the first time we are
  // asking the user for a code.
  //
  // In particular, if the user goes back and starts signing in again,
  // we should be careful not to present a challenge belonging to the
  // previous session as part of the new sign-in procedure.
  //
  | {readonly kind:       "guard";
     readonly op:         session_id;
     readonly challenge:  steam_guard_challenge;
     readonly wrong_code: boolean}

  // A token obtained in the course of authenticating with Steam.
  //
  // Much like with a Steam Guard challenge, we need to know which
  // session this token belongs to. Consider a token arriving shortly
  // after the user has abandoned signing in. The mere fact that Steam
  // managed to produce a token for the session does not mean that the
  // machine is still interested in it.
  //
  // We keep the token wrapped in secret from the point where it enters
  // the machine. There is normally no reason for the code that decides
  // what to do with the token to have access to its contents.
  //
  | {readonly kind: "token"; readonly op: session_id; readonly token: secret}

  | {readonly kind: "qr"; readonly op: session_id; readonly report: qr_report}

  // An indication of the current time, expressed in milliseconds.
  //
  // The time comes from outside the machine so that we can make
  // decisions involving the passage of time using the information
  // supplied in the event. This is useful in tests where we would like
  // to exercise, for example, the expiry of a rate limit without
  // actually having to wait for it to expire.
  //
  // Note that we should normally express such decisions in terms of
  // the time supplied here and the deadline in question. Counting tick
  // events would amount to assuming that they are delivered at regular
  // intervals, which may be a rather optimistic assumption if the
  // host has been busy or suspended for some time.
  //
  | {readonly kind: "tick"; readonly at_ms: number}

  // A request to close Xi originating outside the renderer.
  //
  // There may be some work in progress at the time we receive this
  // request. We therefore give the machine an opportunity to decide
  // how to go about closing based on what it is currently doing.
  //
  // Note that there is no view generation associated with this event.
  // The request concerns the application regardless of which view
  // happens to be showing at the time.
  //
  | {readonly kind: "close"}

  // Another invocation of Xi while this instance is already running.
  //
  // The other invocation may have been made with a request to launch a
  // particular client, in which case we get the client here. A null
  // client represents an invocation without such a request.
  //
  // We leave it up to the machine to decide what can be done with the
  // request. For example, by the time we receive it we may be in the
  // middle of updating the very installation from which the client
  // would have to be launched.
  //
  // @@ We may eventually want to preserve such a launch request until
  //    the installation becomes usable again. For now, the event merely
  //    describes what the other invocation asked for.
  //
  | {readonly kind: "second_instance"; readonly client: client | null};
