import type {
  channel,
  drive_id,
  release_id,
} from "./intent";

// The representation of the machine's state that we make available to the
// renderer.
//
// The idea here is to have the machine prepare everything the renderer needs
// to present the current state to the user. In particular, we want to be able
// to present any of these views without having presented any of the preceding
// ones. Consider, for example, what happens if the renderer is reloaded in
// the middle of an installation. Once it receives the current view, it
// should be able to present much the same thing as it did before the reload.
//
// This has some implications for what we put in a view. If, for example, we
// return to the sign-in page after an unsuccessful attempt to sign in, then
// whatever information we want to show about that attempt has to accompany
// the new view. We cannot expect the renderer to have seen the transition
// from signing_in to sign_in and to have worked out what happened from that.
//
// There is another aspect to this arrangement which is somewhat more subtle.
// The machine's state contains information that is necessary for carrying
// out the installation but which the renderer has no business seeing. In
// particular, the authorization we obtain from Steam remains in the main
// process for the duration of its use.
//
// Note that the types below give us very little protection in this regard.
// TypeScript allows an object to have more properties than are described by
// its type. If we were to return an object from the machine's state as a
// view, then any additional properties of that object would still be there
// by the time Electron gets around to serializing it.
//
// So when constructing a view, we have to explicitly select the information
// that we are prepared to pass to the renderer. And we have to do this for
// the objects contained in the view as well. There is little point in being
// careful about constructing the outer object if one of its properties ends
// up referring to an object that contains a refresh token, for example.
//
// We need to be particularly careful about this when dealing with failures
// originating somewhere in an operation. What we get back from the operation
// may contain information that was useful at the point where the failure
// occurred but which we cannot make available to the renderer (see failure
// below).
//
// Finally, a view describes what we are presenting to the user at a particular
// point in time. By the time an intent originating from this view reaches the
// machine, things may have changed. It is always up to the machine to establish
// whether it can still act on the intent (see the intent and presentation
// protocols).
//

// The information about a failure that we can make available to the user.
//
// There are two fairly different uses for this information. When presenting
// a failure to the user, we would like to give them some idea of what went
// wrong and, where possible, what they can do about it. If they end up asking
// someone for help with the failure, we would like them to be able to identify
// it with somewhat more precision than the wording on the page affords us.
//
// The code is primarily for the latter purpose. We expect to be able to change
// how a failure is worded between releases of Xi without making an existing
// report of that failure any less useful. For this to work, the meaning of a
// code has to remain reasonably stable (see failure_code below).
//
// The class gives the renderer enough information to choose the wording of
// the failure. For example, there is usually something useful we can tell the
// user about a failure to write a file on account of insufficient space. For
// many of the failures peculiar to the implementation, there is little we
// can reasonably suggest beyond another attempt, assuming one is possible.
//
// Note that the class tells us very little about whether we can recover from
// the failure. Consider a network failure encountered before we have started
// modifying an installation and the same failure encountered after we have
// replaced some of its files. We may want to present much the same explanation
// to the user in both cases, but what we can safely do about the installation
// may be quite different. The machine has to establish this from what it
// knows about the operation.
//
// There is deliberately no provision for an arbitrary error message here.
// A message originating in a library may, for example, contain part of a
// request that we made to Steam. We cannot reasonably examine every possible
// message that could come back from such a library and establish that it is
// safe to pass to the renderer.
//
// The renderer supplies the wording based on the information described here.
//
export interface failure
{
  readonly code:  failure_code;
  readonly class: "network" | "no_space" | "in_use" | "other";
}

// The codes that we assign to failures.
//
// The idea behind the numbering is to give us some indication of the part of
// the implementation in which things went wrong. In many cases this should
// be enough to narrow down what we need to look at when someone reports a
// failure, without immediately having to ask them for a copy of the log.
//
// Note that this is a somewhat coarser distinction than the one we might
// make internally when dealing with failures. We only need another code if
// being able to distinguish the corresponding condition in a report would
// be useful to us.
//
// For failures originating in Steam itself, we use its EResult as part of
// the code. Steam already makes a fairly detailed distinction between these
// conditions and there is little point in maintaining another numbering of
// the same failures in Xi.
//
//   XI-0000  An error for which we couldn't establish a more useful code.
//   XI-0001  A violation of a contract within Xi (a bug).
//   XI-0002  An internal failure of an operation (a bug).
//   XI-1nnn  An operation refused by Steam, where nnn is its EResult
//            (for example, XI-1043 corresponds to AccountDisabled).
//   XI-2000  Unable to communicate with Steam.
//   XI-2001  Retired: Steam's app info is no longer read since the depots
//            are pinned. Not to be reused.
//   XI-2002  A depot chunk continues to fail verification after retrying.
//   XI-2003  A depot manifest specifies a path that we cannot use.
//   XI-3000  Insufficient space on the file system.
//   XI-3001  Unable to write on account of insufficient permissions.
//   XI-3002  A file system failure for which we have no finer distinction.
//   XI-3003  A file that needs to be replaced is still in use.
//   XI-3004  A path within the installation goes through a link.
//   XI-3005  The kind of a file system entry differs from what is required
//            by the installation (a file where we need a directory, for
//            example).
//   XI-4000  Unable to communicate with the CDN.
//   XI-4001  Unable to decode a document obtained from the CDN.
//   XI-4002  An object obtained from the CDN continues to fail verification
//            after retrying.
//   XI-4003  The CDN responded with a status that the operation cannot
//            proceed with.
//   XI-4004  The release requested for a hold is absent from the channel's
//            history.
//   XI-4005  The documents obtained from the CDN cannot be resolved into
//            a consistent installation.
//   XI-5001  The executable of the requested client is missing.
//   XI-5002  Unable to start the requested client.
//   XI-5003  Unable to find a means of running the client on Linux.
//   XI-6001  Steam failed to exit for a change to its library.
//   XI-6002  Unable to change the Flatpak Steam's access to Xi's directories.
//   XI-7000  Unable to start the installed instance of Xi.
//
// Once assigned, a code should retain its meaning. In particular, if we
// eventually remove the implementation that produces a certain failure, we
// should avoid reusing its code for some unrelated failure. There may still
// be installations of an older version of Xi producing reports with the
// original meaning.
//
// Note that the template literal type used for the Steam codes only describes
// their prefix. The code that constructs a failure from an EResult is
// responsible for producing the remainder in the form described above.
//
export type failure_code =
  | "XI-0000" | "XI-0001" | "XI-0002"
  | `XI-1${string}`
  | "XI-2000" | "XI-2002" | "XI-2003"
  | "XI-3000" | "XI-3001" | "XI-3002" | "XI-3003" | "XI-3004" | "XI-3005"
  | "XI-4000" | "XI-4001" | "XI-4002" | "XI-4003" | "XI-4004" | "XI-4005"
  | "XI-5001" | "XI-5002" | "XI-5003"
  | "XI-6001" | "XI-6002"
  | "XI-7000";

// The user's choice of shortcuts for the installation.
//
// We use the same representation for the choices made during installation
// and for the choice recorded for an existing installation. Once we have an
// installation, the recorded choice is what we use to establish which
// shortcuts we are expected to maintain for it.
//
// Note that a true value here expresses the user's wish to have the
// corresponding shortcut. There is no implication that we have already
// created it or that it still exists on the system.
//
// Whether a particular kind of shortcut is applicable to the system is
// represented separately. For example, we may have recorded that the user
// wants the game in their Steam library, and they may have since removed
// Steam from the system. We still want to retain their choice in this case
// (see steam_installation below).
//
export interface shortcut_choice
{
  readonly desktop: boolean;
  readonly menu:    boolean;
  readonly steam:   boolean;
}

export type steam_installation = "none" | "native" | "flatpak";

// A drive that we can offer as a candidate location for the installation.
//
// Note that by candidate we mean a drive on which we could conceivably put
// the installation. There may be insufficient space on it at the moment.
// We still want to include such a drive in the view since the user may be
// able to make enough space available on it.
//
// There is a distinction here between the information we use to identify
// the choice and the information that we present to the user. We assign
// the drive an id which the renderer uses to refer back to it. The mount
// and the label are provided for presentation purposes.
//
// In particular, when we get an intent back from the renderer, we resolve
// the id in the context of the choices we have made available. There is
// no provision here for the renderer to supply an arbitrary path at which
// it would like us to create an installation.
//
// The label may be empty, for example, for a volume which the user hasn't
// named. In this case the mount should give the renderer enough information
// to come up with a reasonably useful description of the choice.
//
// We establish whether there is enough space on the drive in the main
// process. There are some subtleties to working this out which we would
// prefer to keep out of the renderer. For example, we may eventually have
// space requirements peculiar to the file system on which the installation
// is going to reside.
//
// For this reason the renderer uses enough when deciding whether to make
// the confirmation of this choice available to the user. It can use the
// byte counts to explain the situation to the user, but it mustn't attempt
// to arrive at another decision by comparing these counts.
//
// Of course, there is only so much we can establish about the available
// space at the point where we prepare this view. The user may spend a
// considerable amount of time on the location page and some other process
// may use up the space in the meantime. We have to check again when we are
// about to commit to the installation.
//
// All sizes are in bytes.
//
export interface drive
{
  readonly id:        drive_id;
  readonly label:     string;
  readonly mount:     string;
  readonly free_size: number;
  readonly enough:    boolean;
}

// A release that we can offer the user to hold.
//
// The id identifies the release in the context of the channel to which it
// belongs. When the user selects a release in the renderer, we get this id
// back as part of the intent and resolve it in the main process.
//
// Note that the version is what we want to show to the user. We can have
// more than one build published under the same version, so there is no
// guarantee that it uniquely identifies a release. This is particularly
// relevant when presenting the history of a development channel.
//
// There is little point in having the renderer know where on the CDN the
// information about this release resides. We have to obtain and examine
// that information in the main process before we can install the release
// anyway.
//
// We represent the publication time as an integral number of milliseconds
// since the Unix epoch. The value must be representable as a JavaScript
// Date. This gives the renderer sufficient information to present the time
// according to the user's local conventions without having to agree with
// the main process on a particular textual representation of a date.
//
export interface release
{
  readonly id:           release_id;
  readonly version:      string;
  readonly published_ms: number;
}

// The progress of an operation for which we can express the amount of work
// in terms of bytes.
//
// There is a certain amount of context that accompanies these two numbers.
// For example, during the initial installation we first obtain the game
// from Steam and then obtain IW4x from the CDN. The total for the former
// ceases to be particularly useful once we get to the latter.
//
// So the counts describe the work associated with the operation (or its
// current phase) in whose view we find them. Code that compares consecutive
// values of progress, for example to estimate the remaining time, has to
// establish that the values pertain to the same work.
//
// Both counts are non-negative safe integers in the JavaScript sense, and
// done cannot exceed total. Note that a zero total is a perfectly valid
// value here. We may have established what needs to be transferred and
// found that there is nothing to transfer.
//
// Some portions of an operation don't lend themselves particularly well
// to being expressed in bytes. For example, we may still be working out
// which files need to be obtained before we can establish the total. Or
// we may have obtained all the files and be doing the work necessary to
// put them into use.
//
// Where a view needs to accommodate such portions of an operation, we
// represent the absence of meaningful progress with null (see updating
// below). This way we can distinguish an operation whose total is yet to
// be established from one for which we have established a total of zero.
//
// Note that done reaching total only tells us that we have accounted for
// all the bytes represented by these counts. The machine may still have
// some work to do before it can regard the operation as successful.
//
export interface progress
{
  readonly step:  "fetching" | "finishing";
  readonly done:  number;
  readonly total: number;
}

// The state of obtaining the release history for the installed channel.
//
// There is a fairly common case where we already know enough about the
// installation to present the ready view but have yet to communicate with
// the CDN. In particular, the user may have started Xi simply to make a
// change to their shortcuts and may have no interest in the release history.
//
// It would be unfortunate if we had to wait for the CDN before we could
// present the installation in such cases. There is even the possibility
// that we won't be able to reach the CDN at all, in which case we would
// still like the user to be able to do whatever is possible with the
// installation we already have.
//
// So we represent the state of obtaining the history independently of the
// state of the installation. Once we have the history, we can present it
// as another piece of information in the ready view. And if obtaining it
// fails, we can present the failure in the part of the page concerned with
// the history.
//
// Note that an empty array in loaded means that we successfully obtained
// the history and found no releases that we can offer the user to hold.
// We need to distinguish this case from the one where we haven't obtained
// the history yet.
//
// The releases are in presentation order (newest first). We only include
// releases that we can offer the user to hold at the point where we prepare
// the view.
//
// Of course, this information may become out of date by the time the user
// selects a release. The machine still has to establish that it can act on
// the corresponding intent.
//
export type history_status =
  | {readonly kind: "loading"}
  | {readonly kind: "failed"; readonly failure: failure}
  | {readonly kind: "loaded"; readonly releases: readonly release[]};

// The information about an existing installation that we make available
// in the ready view.
//
// We need much the same information for the duration of an operation that
// originates from ready. Consider an update, for example. The renderer may
// still want to show which version the user has installed and the channel
// that the installation follows. There is no good reason for it to have
// to remember the preceding ready view in order to do so.
//
// What we describe here is the installation as of the last successful commit
// of its record. This is worth spelling out since the physical state of the
// installation during an operation may differ considerably from what is
// described by that record.
//
// In particular, in the course of an update we may have already replaced
// some of the files belonging to the preceding release. We may know exactly
// which release we are going to install and may even have obtained all the
// files belonging to it. We continue to describe the preceding installation
// until the machine has successfully committed the change.
//
// This gives us a reasonably well-defined point at which the renderer starts
// presenting the new release as installed. It saves us from having to
// describe all the intermediate arrangements that the operation may have
// produced on disk.
//
// Note that this information by itself says nothing about whether the
// installation is currently usable. The kind of the view in which we find
// it tells us what is happening to the installation.
//
export interface ready_fields
{
  // The channel and the user-facing version of the committed installation.
  //
  // During a change of channel, these continue to describe the preceding
  // installation until we have successfully completed the change. In
  // particular, resolving a release from another channel doesn't change
  // the channel of the installed release.
  //
  readonly channel: channel;
  readonly version: string;

  // The identity of the committed release within the installed channel.
  //
  // We need this in the renderer primarily to associate the installed
  // release with the corresponding entry in the history. For example,
  // when presenting a number of releases from the nightly channel, we
  // may want to indicate which of them is currently installed.
  //
  // Note that comparing versions for this purpose would be incorrect.
  // There may be several releases with the same version in the history.
  // The identity of the build is what lets us distinguish them.
  //
  // As with channel and version above, this continues to identify the
  // preceding release for the duration of an update.
  //
  readonly installed: release_id;

  // The release at which the installation is being held, or null if we
  // are following the channel.
  //
  // There is a small complication here in that we may be able to present
  // the installation before obtaining the history for its channel. We
  // could have represented the hold as just the release id and expected
  // the renderer to look it up in the history. This would leave us unable
  // to present a useful description of the hold until we obtained the
  // history from the CDN.
  //
  // So we provide the description of the held release here independently
  // of whatever we currently know about the history.
  //
  // Note that a hold is part of the committed state of the installation.
  // We may, for example, need to install an older release in the course
  // of establishing a hold. Until we have successfully installed it, the
  // installation retains its preceding hold status.
  //
  // As a result, if held is present, held.id is always equal to installed.
  // A view cannot describe an installation as being held at a release
  // which we have yet to install.
  //
  readonly held: release | null;

  // The recorded choice of shortcuts for the installation.
  //
  // Besides presenting the current choice to the user, the renderer needs
  // these values when initializing the controls through which the user can
  // make another choice.
  //
  // Note that the recorded choice remains useful to us in the event that
  // the shortcuts have disappeared. For example, if the user removes a
  // desktop shortcut by hand, we still have enough information to establish
  // that the installation is missing a shortcut which we were expected
  // to create for it.
  //
  // The presence of the shortcuts on the system is established separately
  // (see missing_shortcuts below).
  //
  readonly shortcuts: shortcut_choice;

  // Which installation of Steam we found on the system, if any.
  //
  // This is used by the renderer to establish whether it makes sense to
  // offer the user the choice of adding the game to their Steam library.
  //
  // Note that it is possible for shortcuts.steam to be true and
  // steam to be "none". For example, Steam may have been removed
  // from the system since we recorded the choice. There is no inconsistency
  // in the view in this case.
  //
  // Much like the amount of free space on a drive, this describes something
  // we established at a particular point in time. Steam may have been
  // removed by the time the user confirms a change to their shortcuts.
  // The operation performing the change has to deal with this possibility.
  //
  readonly steam: steam_installation;

  // What we currently know about the presence on the system of the shortcuts
  // that the user has chosen for the installation.
  //
  // We establish this separately from obtaining the installation record.
  // The record gives us enough information to present the installation and
  // there is little point in delaying this until we have examined the
  // corresponding entries on the system.
  //
  // So initially we may have unknown here. Once we have examined the
  // shortcuts, we can publish another view indicating whether we found
  // any of them to be missing.
  //
  // Note that we are only interested in the presence of shortcuts which
  // we expect to find based on the recorded choice. In particular, if the
  // user has chosen not to have any shortcuts, then none is a perfectly
  // valid result.
  //
  // We have to be somewhat careful about retaining this information across
  // operations on the installation. Once we start an operation that may
  // modify the shortcuts, what we established about their presence before
  // the operation is of little use to us. We reset it to unknown until we
  // have had a chance to examine the new arrangement.
  //
  // There is another possibility here in that the preceding examination may
  // still be in progress when we start modifying the shortcuts. Its result
  // may arrive after we have made the changes. We must discard this result
  // since it describes the shortcuts as they were before the operation.
  //
  readonly missing_shortcuts: "unknown" | "none" | "some";

  // The history of the installed channel.
  //
  // We are only concerned here with the channel that the installation
  // currently belongs to. There is no need to obtain the history of every
  // available channel in order to present an existing installation.
  //
  // Should the user decide to switch channels, the operation performing
  // the switch establishes what we can install from the requested channel.
  // Once we have committed the new installation, we can obtain its history
  // in the usual way.
  //
  // Note that any history we retain during the switch pertains to the
  // preceding channel. As with missing_shortcuts above, we have to discard
  // the result of an outstanding request if it arrives after we have
  // committed an installation to which the result no longer pertains.
  //
  readonly history: history_status;

  // The root directory of the installation. The main reason we make it
  // available to the renderer is so that we can show it to the user when
  // asking them to confirm the removal of the installation.
  //
  // Note that we are going to remove the entire directory. The user may
  // have placed some files there since we installed the game and these
  // will be removed as well. So it seems reasonable to show the user
  // exactly which directory we intend to remove.
  //
  // We take care of removing the installation's shortcuts as part of
  // the same operation. As for the user's settings, we let the user
  // decide whether to keep them (they may be reinstalling the game).
  //
  // Note that the renderer has no need to pass this path back to us
  // when the user confirms the removal. We know which installation
  // we are dealing with and can obtain its directory from the
  // installation record.
  //
  // We do, of course, need to establish that what we have in the record
  // is actually the root of the installation before removing anything.
  // Think of what could happen if, on account of a bug in the code that
  // maintains the record, we ended up with the root of the drive here.
  //
  // There is another subtlety here: the installation we have when we
  // receive the confirmation may no longer be the one we had when we
  // asked for it. In particular, if the installation directory has
  // changed in the meantime, we need to show the user the new directory
  // and ask them to confirm its removal.
  //
  readonly root: string;
}

// The reason why the preceding attempt to sign in was unsuccessful.
//
// We make a somewhat finer distinction here than we do for most failures
// since there are several conditions that we can reasonably expect to
// encounter in the course of signing in and for which we have something
// useful to suggest to the user.
//
// For example, if Steam rejected the credentials, it makes sense to let
// the user know that they may have entered the wrong account name or
// password. If Steam is restricting the rate at which they can sign in,
// then we would probably do more harm than good by encouraging them to
// keep entering the same information.
//
// We only use one of these reasons if we have established that it describes
// what happened. In particular, the fact that we didn't manage to sign in
// doesn't give us sufficient grounds for attributing the failure to the
// network. There are quite a few things that can go wrong between making
// the request and obtaining authorization from Steam.
//
// For conditions that we expect to encounter during sign-in, the reason is
// sufficient for the renderer to prepare a useful explanation. For anything
// we couldn't reduce to one of these conditions, we provide the usual
// information about the failure so that the user has a code to report.
//
// Note that other here means that the failure doesn't fall into one of
// the conditions for which the sign-in page has special wording. We may
// still have been able to classify the underlying failure (see failure).
//
export type sign_in_failure =
  | {readonly reason: "credentials" | "attempts" | "network" |
                      "expired" | "declined"}
  | {readonly reason: "other"; readonly failure: failure};

// The Steam Guard challenge that we are currently dealing with.
//
// Steam may require the user to supply some additional information before
// it authorizes a sign-in. What we need from the user depends on how they
// have configured Steam Guard for their account.
//
// In the case of an email challenge, Steam may provide the domain of the
// address to which it sent the code. We can use this to give the user some
// indication of where to look for the message. Note that the domain is
// optional even when we know that Steam issued an email challenge.
//
// The device challenge represents the case where we need the user to enter
// the code generated by the Steam mobile application. There is no email
// address associated with this challenge, so there is no domain to include
// in its representation.
//
// What we describe here is the challenge itself. The machine retains the
// information necessary to continue the corresponding attempt to sign in
// once we get a response from the user.
//
// @@ Steam has another means of approving a sign-in through the mobile
//    application whereby the user can approve the request directly on
//    the device. We will probably need another kind of challenge for this
//    case since there is no code for the user to enter in Xi.
//
export type steam_guard_challenge =
  | {readonly method: "email"; readonly domain: string | null}
  | {readonly method: "device"};

// The progress of the initial installation and the phase it is in.
//
// We obtain the base game from Steam before obtaining the IW4x files. The
// byte counts cover both: the total is the depots' plus the IW4x target's,
// and the IW4x phase carries on from where the depots ended, so the bar
// never goes back.
//
// The phase tells the renderer which part of the installation we are
// working on, and that an estimate based on the progress of the preceding
// phase is no longer applicable (see downloading below).
//
export interface download_fields extends progress
{
  readonly phase: "depots" | "iw4x";
}

// The progress of the download that we ended up having to do as part
// of checking the installation at startup. The update field tells the
// page whether we are putting back the files of the installed release
// or installing a newer one (see repairing below).
//
export interface repair_fields extends progress
{
  readonly update: boolean;
}

// The views of the main machine.
//
// For every state of the machine that we present to the user, we have a
// corresponding member of this union. The kind identifies the state and
// the rest of the member describes the information that is available in
// that state.
//
// Note that quite a few of these views contain nothing besides their kind.
// This is sufficient for states in which all we can usefully tell the
// user is that a certain operation is taking place. We can extend the
// corresponding view once we have something more useful to report about
// the operation.
//
// In particular, there is no need to expose the state of the underlying
// operation here merely to give the renderer some indication that there
// is work in progress.
//
export type main_view =

  // We couldn't read the information necessary to establish the state of
  // the installation.
  //
  // At this point we may know that there is some information on disk
  // pertaining to an installation, but we haven't been able to establish
  // what it describes. For example, there may be an installation record
  // which we cannot read on account of the permissions on the file.
  //
  // We have to be careful about treating such a condition as the absence
  // of an installation. Doing so could lead us into creating another
  // installation in a location that is already being used by the existing
  // one.
  //
  // The failure is sufficient for the renderer to present the condition.
  // There is no need for it to know which file we were reading or how
  // the information about the installation is stored.
  //
  | {readonly kind: "unreadable"; readonly failure: failure}

  // We are running an instance of Xi which needs to be installed before
  // we can proceed with the installation of the game.
  //
  // There is some work that has to take place here independently of the
  // game installation. In particular, we need an installed instance of
  // Xi which will remain available to maintain the game once we have
  // installed it.
  //
  // The destination is the location at which we intend to install Xi.
  // We provide it so that the user knows where Xi itself is going to
  // reside before authorizing this operation.
  //
  // Once the user has authorized the installation, we enter installing_xi
  // for the duration of the work. The machine takes care of establishing
  // what needs to happen once the installation of Xi is complete.
  //
  | {readonly kind: "install_xi"; readonly destination: string}
  | {readonly kind: "installing_xi"}

  // We found an installed instance of Xi to which we can hand over
  // control.
  //
  // The idea here is that once Xi has been installed, starting another
  // instance from the original distribution should result in the
  // installed instance taking over. This saves us from having to maintain
  // the game from a copy of Xi which the user may subsequently remove
  // from their downloads directory.
  //
  // There is an interval between establishing that we have an installed
  // instance to which we can hand over control and successfully starting
  // that instance. We present handing_over for the duration of this
  // interval.
  //
  // Note that finding an installed instance doesn't guarantee that we
  // can start it. If starting it fails, we still have the current instance
  // available to present the failure to the user.
  //
  | {readonly kind: "handing_over"}
  | {readonly kind: "handover_failed"; readonly failure: failure}

  // The initial page of the game installation.
  //
  // There is no information peculiar to an installation that the renderer
  // needs at this point. Once the user elects to proceed, the machine
  // starts establishing the information necessary to perform the
  // installation.
  //
  | {readonly kind: "welcome"}

  // We need the user to provide the credentials for the Steam account
  // with which we are going to obtain the game.
  //
  // We may get to this state several times in the course of establishing
  // authorization. For example, we may have attempted to sign in with
  // the credentials supplied by the user and discovered that Steam
  // wouldn't accept them.
  //
  // It would be somewhat inconvenient if we made the user enter their
  // account name again in this case. We already have the name available
  // in the main process and can provide it when preparing another
  // sign-in view.
  //
  // We also provide whatever we established about the preceding failure
  // so that the renderer can explain why we are asking the user to sign
  // in again.
  //
  // Note that having an account name to suggest is independent of whether
  // there has been a failure. We may have obtained the account name from
  // an existing installation record, for example.
  //
  // There is deliberately no corresponding provision for the password.
  // Whatever use the machine makes of a password supplied in an intent
  // is confined to the main process. If we need the user to supply it
  // again, the renderer starts with an empty password field.
  //
  | {readonly kind:             "sign_in";
     readonly account:          string | null;
     readonly previous_failure: sign_in_failure | null}

  // An attempt to obtain authorization from Steam is in progress.
  //
  // We retain the account name here since it is useful to indicate which
  // account we are currently attempting to sign in with. This is
  // particularly helpful if the user has several Steam accounts.
  //
  // We may get here in response to the initial submission of credentials
  // or in response to the submission of additional information requested
  // by Steam (see steam_guard below).
  //
  // From the renderer's point of view, both cases amount to waiting for
  // the outcome of the attempt. The machine has the information necessary
  // to distinguish them and to decide what to do with the outcome.
  //
  | {readonly kind: "signing_in"; readonly account: string}

  // Steam needs some additional information from the user before we can
  // proceed with the attempt to sign in.
  //
  // We include the challenge in the view so that the renderer can work
  // out what it needs to ask the user for. For an email challenge, we
  // may also have the domain of the address to which Steam has sent the
  // code.
  //
  // Note that we may return here after submitting a code to Steam. If
  // Steam indicates that the code was incorrect, we want to present the
  // same challenge with an indication that the preceding code was
  // rejected.
  //
  // As with the password in sign_in, we have no reason to include the
  // rejected code in the view. The fact that the code was rejected is
  // all the information the renderer needs about the preceding attempt.
  //
  // There is a period after submitting the code during which we don't
  // know whether Steam is going to accept it. We enter signing_in for
  // this period. In particular, we don't present another challenge and
  // allow the user to submit another code before we have dealt with the
  // outcome of the preceding submission.
  //
  | ({readonly kind:       "steam_guard";
      readonly wrong_code: boolean} & steam_guard_challenge)

  | {readonly kind:      "signing_in_qr";
     readonly challenge: string | null;
     readonly scanned:   boolean}

  | {readonly kind: "qr_failed"; readonly failure: sign_in_failure}

  // Having obtained authorization from Steam, we still need to establish
  // that we can obtain the game using the authorized account.
  //
  // A successful sign-in tells us that Steam has accepted the account's
  // credentials. We have yet to establish whether the account has the
  // entitlement necessary to perform the installation.
  //
  // There is a separate view for the case where we have established
  // that the account doesn't have access to the game. In this case it
  // would be of little use to report that we failed to sign in, since
  // signing in is precisely what we have managed to do.
  //
  // We include the account in no_game since one fairly common explanation
  // for this situation is that the user has inadvertently signed in with
  // another of their accounts. Showing them the account gives them a
  // chance to establish whether this is what happened.
  //
  | {readonly kind: "checking_ownership"}
  | {readonly kind: "no_game"; readonly account: string}

  // The choice of the channel from which we are going to install IW4x.
  //
  // At the point where we present this choice, we needn't know which
  // release is currently published in any of the channels. The channel
  // is what the user selects, and once they have confirmed their choice,
  // we resolve it into a concrete installation.
  //
  // Note that we may return to this view in the course of onboarding.
  // We retain the selected channel so that the user doesn't have to
  // make the same choice again when going back to examine some of the
  // preceding choices.
  //
  // Resolving the channel involves establishing what we are going to
  // install. In particular, we need to know enough about the resulting
  // installation to establish its space requirements before we can
  // sensibly offer the user a choice of where to put it.
  //
  | {readonly kind: "channel"; readonly selected: channel | null}
  | {readonly kind: "resolving"; readonly channel: channel}

  // The choice of the location at which we are going to install the
  // game.
  //
  // By the time we get here, we have established the space requirements
  // of the installation and have examined the drives on the system with
  // these requirements in mind.
  //
  // Note that drives contains the choices we can present to the user,
  // including drives that don't currently have enough space. It is quite
  // possible that none of the drives in the array has enough space when
  // we prepare the view.
  //
  // We represent the selected drive by its id in the same way as the
  // intent through which the renderer communicates a new selection to
  // us. The ids are unique within the array and a non-null selected
  // always identifies a member of this array.
  //
  // This is something we have to account for when we examine the drives
  // again. Consider a removable drive which the user selected and which
  // has since been disconnected from the system. We can no longer
  // present it as the selected member of the list and have to clear
  // the selection.
  //
  // A somewhat different situation is where the selected drive is still
  // present but no longer has enough space. We retain the selection
  // in this case. The renderer can still indicate which drive the user
  // selected and explain why they cannot currently proceed with it.
  //
  // We provide the required size separately since it is a property of
  // the installation we resolved. We may want to present it even when
  // there are no drives available to choose from.
  //
  // As with the sizes in drive, required_size is expressed in bytes.
  //
  | {readonly kind:          "location";
     readonly drives:        readonly drive[];
     readonly required_size: number;
     readonly selected:      drive_id | null;
     readonly recommended:   drive_id | null}

  // The choice of shortcuts to create for the installation.
  //
  // There is relatively little we need to know about the installation
  // in order to present this choice. We have the current choice and
  // an indication of whether the Steam library is available to us.
  //
  // Note that a false value in choice.steam may mean that the user
  // doesn't want a Steam shortcut or that they haven't been able to
  // select one on account of Steam being absent from the system.
  //
  // We need to distinguish these cases when presenting the control.
  // This is why steam is provided independently of the
  // current choice.
  //
  | {readonly kind:   "shortcuts";
     readonly choice: shortcut_choice;
     readonly steam:  steam_installation}

  // We are committing to the installation described by the choices
  // made during onboarding.
  //
  // Up to this point we have been establishing what the user wants us
  // to install. There is some work to be done before we can actually
  // proceed with obtaining the files for the installation.
  //
  // In particular, the information on which we based some of the
  // choices may have changed since the user made them. The machine
  // establishes whether the chosen installation can still be carried
  // out before proceeding.
  //
  | {readonly kind: "committing"}

  // We are attempting to restore authorization for a Steam account
  // for which we already have some information.
  //
  // This is useful when continuing an installation which we started
  // previously. We may be able to obtain the necessary authorization
  // without having the user go through the sign-in procedure again.
  //
  // The account is the one for which we are attempting to restore the
  // authorization. We have no reason to make any of the information
  // used to perform the restoration available to the renderer.
  //
  | {readonly kind: "restoring"; readonly account: string}

  // We are obtaining the files for the installation.
  //
  // There are three states concerned with this portion of the
  // installation. We may be actively obtaining the files, waiting
  // for the operation to acknowledge a request to pause, or waiting
  // for the user to resume an operation that has acknowledged such
  // a request.
  //
  // We use the same representation of progress in all three states.
  // From the user's point of view it is still the same installation
  // in progress, and we want to continue presenting how far it has
  // progressed when the user pauses it.
  //
  // There is a subtlety to the distinction between pausing and paused.
  // When the user asks us to pause the download, there may be some
  // work already in progress that the operation needs to complete
  // before it can stop.
  //
  // For example, the operation may need to finish dealing with a
  // portion of the download which it has already started processing.
  // We can still receive progress updates for the operation during
  // this interval and should continue presenting them to the user.
  //
  // Once the operation has acknowledged the pause, we enter paused.
  // At this point the progress should remain unchanged until we resume
  // the operation.
  //
  // Note also that the progress covers both phases of the download.
  // Even so, the renderer should discard any estimate that it has
  // accumulated from the progress of the preceding phase: the rate at
  // which we check and fetch IW4x's files has little to do with the
  // rate at which Steam gave us the depots.
  //
  | ({readonly kind: "downloading"} & download_fields)
  | ({readonly kind: "pausing"} & download_fields)
  | ({readonly kind: "paused"} & download_fields)

  // We have obtained what we need for the installation and are doing
  // whatever work remains before the installation can be put into use.
  //
  // There is a temptation to regard the installation as complete once
  // the download has reached its total. In practice, there may still
  // be work whose failure would prevent us from presenting the
  // installation as ready.
  //
  // We don't currently have a particularly useful way of expressing
  // the progress of this work in bytes. We present finishing for its
  // duration and let the renderer indicate that the installation is
  // still being completed.
  //
  // It is the subsequent transition to ready that establishes that
  // the installation has been successfully committed.
  //
  | {readonly kind: "finishing"}

  // An operation failed and we have no view peculiar to the condition
  // which prevented it from completing.
  //
  // By the time we get here, the machine has to have established what
  // can be done about the failed operation. In particular, if we are
  // going to offer the user another attempt, we need to retain whatever
  // information is necessary to make that attempt safely.
  //
  // Note that the information necessary to explain a failure to the
  // user may have very little to do with the information necessary
  // to recover from it. We may have failed somewhere in a library
  // for reasons that we cannot establish with much precision, but
  // still know that repeating the operation from a certain point is
  // safe.
  //
  // There is no need for the renderer to know what this point is or,
  // for that matter, which operation it is going to retry. It sends
  // the retry intent and the machine interprets it in the context of
  // the failed operation it has retained.
  //
  // This arrangement also allows us to change how we recover from an
  // operation without having to change how the corresponding failure
  // is presented to the user.
  //
  | {readonly kind: "failed"; readonly failure: failure}

  // We cannot proceed with an operation at the moment on account of
  // a rate limit imposed by one of the services we use.
  //
  // Depending on the information supplied by the service, we may be
  // able to give the user some indication of when another attempt
  // is likely to be possible.
  //
  // We represent this as an absolute time expressed as an integral
  // number of milliseconds since the Unix epoch, representable as a
  // JavaScript Date. This allows the renderer to present the remaining
  // time without having to obtain another view every second merely
  // to update a countdown.
  //
  // Note that we may have no reasonable estimate of the remaining
  // time, in which case retry_at_ms is null.
  //
  // There is an important distinction between the time at which we
  // expect to be able to retry and the machine having made another
  // attempt available to the user. The former is information that
  // we can present to the user. The latter depends on the state of
  // the machine.
  //
  // For example, the renderer may have reached the end of the
  // countdown but the machine may still be dealing with something
  // that prevents it from retrying the operation.
  //
  // So the renderer uses retry_available to establish whether to
  // offer another attempt. If this changes, the machine publishes
  // another view in the usual way.
  //
  | {readonly kind:            "rate_limited";
     readonly retry_at_ms:     number | null;
     readonly retry_available: boolean}

  // We couldn't proceed with an operation on account of insufficient
  // space at a location where the operation needs to write something.
  //
  // There is some additional information we can provide in this case
  // which makes the failure considerably easier for the user to deal
  // with. In particular, we can tell them where they need to make
  // space available and how much space we established was missing.
  //
  // Note that the location needn't be the location at which the user
  // originally chose to install the game. An operation may require
  // space at another location in the course of preparing its result.
  //
  // Both sizes are expressed in bytes and describe the situation at
  // the point where we established that we couldn't proceed.
  //
  // The required size is the amount of free space necessary to carry
  // out the work for which we were checking the available space.
  // Subtracting free_size from required_size gives us the shortfall
  // at the point where we made this determination.
  //
  // There is a subtlety here in that we may have already performed
  // quite a bit of the operation by this point. For example, we may
  // have already obtained some of the files necessary for the
  // installation. There is no reason for the required size here to
  // correspond to the size we originally presented during onboarding.
  //
  // Of course, the user may have already made some space available
  // by the time they get to see this view. We check again when we
  // attempt to proceed with the operation.
  //
  // Note that we don't always have enough information to construct
  // this view. A file system operation may report that the available
  // space has been exhausted without giving us a reasonable way of
  // establishing how much more space we need.
  //
  // In this case we present the usual failure view with the no_space
  // class. We should avoid inventing byte counts simply to be able
  // to use this view.
  //
  | {readonly kind:          "no_space";
     readonly location:      string;
     readonly free_size:     number;
     readonly required_size: number}

  // We encountered a condition with which this version of Xi cannot
  // proceed.
  //
  // We currently use this view when we find an installation record
  // written by a newer version of Xi whose representation we don't
  // support.
  //
  // Note that there is nothing necessarily wrong with the installation
  // in this case. The record may be perfectly valid as far as the
  // version of Xi which created it is concerned.
  //
  // We have to preserve the installation in this situation since we
  // cannot establish the meaning of all the information recorded for
  // it. Attempting to recover it using the assumptions made by this
  // version of Xi could end up damaging an otherwise valid installation.
  //
  // There is little point in offering another attempt at the same
  // operation until the user has dealt with the condition preventing
  // us from proceeding.
  //
  // @@ Currently we have exactly one condition for which we use this
  //    view, so the kind is sufficient to identify it. If we end up
  //    using it for something else, we will probably need to describe
  //    the reason here so that the renderer can suggest something
  //    appropriate to the user.
  //
  | {readonly kind: "unsupported"}

  // We encountered a damaged installation and have preserved something
  // from it which may be useful to the user.
  //
  // For example, the information we found on disk may be of some use
  // when trying to establish what happened to the installation, even
  // though we couldn't use it to continue maintaining the installation.
  //
  // We provide the location at which we kept this information so that
  // the renderer can tell the user where to find it.
  //
  // Note that by the time we get here, the information must actually
  // have been preserved at the reported location. We cannot present
  // a path at which we intend to keep a copy and then proceed on the
  // assumption that making the copy is going to succeed.
  //
  // If we fail to preserve the information, we have another failure
  // to deal with before we can present the installation in this state.
  //
  | {readonly kind: "damaged"; readonly kept: string}

  // We found an installation for which some recovery work is necessary
  // before we can establish its state.
  //
  // Consider what happens if the Xi process is terminated in the
  // middle of an operation that modifies the installation. Depending
  // on where we were in the operation, there may be some work left
  // to do to arrive at a consistent installation.
  //
  // It is conceivable that we could still read the preceding
  // installation record at this point. This doesn't necessarily tell
  // us much about which of the files described by that record are
  // currently on disk.
  //
  // The machine takes care of the recovery before making any
  // operations on the installation available to the user. Once it
  // has dealt with whatever was left by the preceding operation,
  // it can establish the state of the recovered installation and
  // prepare the corresponding view.
  //
  // There is no need for the renderer to know what kind of recovery
  // is taking place. As far as the user is concerned, we are still
  // in the process of establishing the state of their installation.
  //
  | {readonly kind: "recovering"}

  // We are establishing whether the installation is in a usable state.
  //
  // Having obtained the installation record doesn't necessarily give
  // us enough information to present the installation as ready.
  // The actual contents of the installation may have changed since
  // the record was written.
  //
  // For example, the user may have removed something from the
  // installation by hand since the last time we examined it. We
  // need to establish what we can reasonably do with the installation
  // before offering the corresponding operations.
  //
  // Note that we don't currently report progress for this work.
  // The renderer can indicate that verification is taking place
  // without having to make assumptions about which parts of the
  // installation we are examining.
  //
  // @@ If the verification ends up taking a considerable amount of
  //    time for an otherwise normal installation, we may want to
  //    report its progress here. We will need to see what constitutes
  //    a meaningful measure of the work performed by the verification
  //    before deciding how to represent it.
  //
  | {readonly kind: "verifying"}

  // Once the check finds that it has something to download, we give the
  // user much the same facilities as during the initial download (see
  // downloading). After all, if the user has deleted a good portion of
  // IW4x, we may be downloading for quite some time.
  //
  // Note that we can get here without anything being wrong with the
  // installation: the channel we are following may have moved on to
  // another release since we last started Xi. We use the update field
  // to tell the page which of the two we are doing.
  //
  | ({readonly kind: "repairing"} & repair_fields)
  | ({readonly kind: "repair_pausing"} & repair_fields)
  | ({readonly kind: "repair_paused"} & repair_fields)

  // The views of a committed installation for which we have the
  // information described by ready_fields.
  //
  // There is quite a bit of information that remains useful to the
  // renderer for the duration of an operation initiated from the
  // ready view. For example, when removing an installation, we may
  // still want to present the directory that is being removed.
  //
  // We could have expected the renderer to retain the preceding
  // ready view for this purpose. This would make these views depend
  // on the renderer having presented ready at some earlier point.
  //
  // Instead, we include the information about the last committed
  // installation in each of these views. A renderer which encounters
  // removing as its first view has the same information available
  // to it as one which has presented the installation for some time.
  //
  // Note that the presence of ready_fields tells us very little
  // about what we are currently allowed to do with the installation.
  // For example, we cannot necessarily start another operation
  // concerned with the shortcuts of an installation which we are
  // in the process of removing.
  //
  // The kind of the view determines what interaction the renderer
  // offers, and the machine establishes whether it can act on the
  // corresponding intents.
  //
  | ({readonly kind: "ready"} & ready_fields)
  | ({readonly kind: "changing_shortcuts"} & ready_fields)
  | ({readonly kind: "removing"} & ready_fields)

  // We are performing an operation which is going to change the
  // installed release.
  //
  // There are two pieces of information we would like to continue
  // presenting to the user for the duration of this operation.
  // We have the installation as of the last successful commit,
  // and we have whatever progress we have made towards committing
  // another release.
  //
  // We include both in the view since otherwise we would have to
  // expect the renderer to retain some information about the
  // installation from a preceding view.
  //
  // Note that ready_fields continues to describe the preceding
  // installation even if we have already obtained all the files
  // belonging to the new release. We start describing the new
  // installation once the machine has successfully committed it.
  //
  // There are portions of the update during which we have no
  // meaningful byte counts to report. For example, we may still be
  // establishing what we need to obtain for the new release. Or
  // we may have obtained everything and be in the process of
  // committing the new installation.
  //
  // We have null progress during these portions of the operation.
  // This allows the renderer to continue presenting the fact that
  // an update is in progress without having to come up with some
  // artificial representation of its progress.
  //
  | ({readonly kind:     "updating";
      readonly progress: progress | null} & ready_fields)

  // The machine is in the process of shutting down.
  //
  // Depending on what we were doing when the user requested that
  // Xi close, it may take some time before we are in a position
  // to exit the process.
  //
  // In particular, there may be an operation in progress which
  // needs an opportunity to leave the installation in a state
  // from which we can continue the next time Xi is started.
  //
  // We present closing for the duration of this work so that the
  // user can see that the machine has received their request and
  // is acting upon it.
  //
  // Note that once we get here, the purpose of dealing with any
  // remaining work is to arrive at a point where we can exit the
  // process. We no longer offer the user operations on the
  // installation.
  //
  | {readonly kind: "closing"};

// The client that Xi is asked to start when invoked in play mode
// (xi --play <client>).
//
// These names form part of the protocol through which we identify a
// particular client to Xi. For example, we may have created a shortcut
// which identifies the multiplayer client using one of these names.
//
// We should be able to change the name of the executable installed for
// a client without invalidating such a shortcut. Similarly, we should
// be able to change the wording with which we present the client to the
// user without affecting how the client is identified in the protocol.
//
// The machine is responsible for establishing which executable in the
// installation corresponds to the requested client.
//
export type client = "iw4x" | "iw4x_mm";

// The views of the machine used when running in play mode.
//
// There is a somewhat different purpose to this mode from that of the
// main machine. By the time we get here, the user has already expressed
// their intention to start a particular client. What remains for us to
// do is to establish whether we can start it and to perform whatever
// work is necessary before doing so.
//
// For example, we may have to update the installation before starting
// the client. We want to give the user some indication of what is
// happening during this work, especially since they may have started
// the game from a shortcut and have little reason to expect to see
// Xi at all.
//
// Note that all these views carry the identity of the requested client.
// This allows the renderer to continue presenting which client we are
// attempting to start without having to retain this information from
// a preceding view.
//
// We assign these views kinds distinct from those of the main machine.
// This allows the renderer to distinguish any view that it receives
// without having to maintain some separate notion of which machine
// is currently running (see view below).
//
export type play_view =

  // We are establishing whether the requested client can be started
  // from the current installation and what, if anything, needs to be
  // done to the installation first.
  //
  // At this point we may not yet know whether we need to obtain
  // another release. The renderer can indicate that we are examining
  // the installation without making assumptions about what work is
  // going to follow.
  //
  | {readonly kind: "play_checking"; readonly client: client}

  // We established that some work needs to be done to bring the
  // installation up to date before we attempt to start the client.
  //
  // As with updating in the main machine, there may be portions of
  // the operation for which we don't yet have meaningful progress
  // to report in bytes. We use null for these portions.
  //
  // Note that completing the transfer of the files doesn't by itself
  // establish that we can start the client. We may still have some
  // work to do before the new installation is usable.
  //
  | {readonly kind:     "play_updating";
     readonly client:   client;
     readonly progress: progress | null}

  // We have reached the point where we are attempting to start the
  // requested client.
  //
  // Any work on the installation that we established was necessary
  // before starting the client has been dealt with. The renderer can
  // now indicate that the game is being started.
  //
  // Note that we have yet to establish the outcome of starting the
  // client. The fact that we are in this state doesn't guarantee that
  // the executable can be started successfully.
  //
  | {readonly kind: "launching"; readonly client: client}

  // Something prevented us from proceeding with the normal sequence
  // of starting the requested client.
  //
  // There is a fairly useful distinction we can make here which
  // depends on what happened to the installation in the course of
  // attempting to start the client.
  //
  // Consider, for example, a failure to communicate with the CDN
  // when checking whether there is another release available. If
  // we already have a usable installation, then the user may well
  // prefer to start the release they currently have installed.
  //
  // Compare this with a failure to communicate with the CDN after
  // we have already started modifying the files of the installation.
  // We cannot assume that the release described by the preceding
  // installation record can still be started in this case.
  //
  // Note that the failures may have exactly the same code and class
  // in these two cases. There is no reasonable way for the renderer
  // to work out from the failure alone whether offering to start
  // the existing installation makes sense.
  //
  // The machine has considerably more information about the state
  // in which we left the installation. It establishes whether we
  // can offer the user the choice of attempting to start the client
  // from that installation and indicates this with play_anyway.
  //
  // Of course, the machine still has to deal with any failure that
  // occurs in the course of carrying out the user's choice.
  //
  | {readonly kind:        "play_failed";
     readonly client:      client;
     readonly failure:     failure;
     readonly play_anyway: boolean}

  // We are in the process of closing Xi without proceeding with the
  // request to start the client.
  //
  // As with the main machine, we may have some work outstanding
  // which we need to deal with before we can exit the process.
  //
  // There is a case worth pointing out here in that an update may
  // still be in progress when the user asks us to close Xi. By the
  // time we get around to dealing with the outcome of the update,
  // the update may have completed successfully.
  //
  // In the normal course of things this would cause us to proceed
  // with starting the requested client. Once we have entered
  // play_closing, we mustn't do this. We deal with the outcome of
  // the update only to the extent necessary to leave the
  // installation in an appropriate state before exiting.
  //
  // The request to close Xi supersedes the preceding request to
  // start the client.
  //
  | {readonly kind: "play_closing"; readonly client: client};

// A view published by the main process.
//
// From the point of view of the machinery responsible for getting a
// presentation to the renderer, there is little difference between
// the two machines. In either case, we have a description of what the
// renderer needs to present to the user at a particular point in time.
//
// Since the kinds of the two sets of views are distinct, the renderer
// has enough information in the view itself to establish what it is
// dealing with. There is no need to communicate the mode in which Xi
// is running as another piece of state alongside the presentation.
//
// This also means that the machinery dealing with the generation of
// a presentation can remain independent of which machine produced
// its view (see presentation).
//
export type view = main_view | play_view;
