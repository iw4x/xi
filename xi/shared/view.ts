import type {
  channel,
  drive_id,
  release_id,
} from "./intent";

// The part of the machine's state that we make available to the renderer.
// For each state of the machine we have a corresponding view with the same
// name and with enough information for the renderer to present that state
// to the user.
//
// The idea here is that the renderer can reconstruct its presentation from
// the current view without having to know how we ended up in this state.
// For example, if we return to the sign-in view after an unsuccessful
// attempt, then whatever we want to tell the user about that attempt must
// be in the view.
//
// Note that we never pass the machine's state itself to the renderer. In
// particular, any secrets that we obtain in the course of signing in to
// Steam remain in the main process. We have to be somewhat careful about
// this when constructing views for failures since the information returned
// by the underlying operation may contain some of these secrets.
//
// Note also that the view types describe the fields we are allowed to pass
// to the renderer. TypeScript doesn't prevent an object of one of these
// types from having additional properties, and IPC will serialize these
// properties along with the ones declared here. So when constructing a
// view, we explicitly select the information that is to leave the main
// process, for every object in it. In particular, we mustn't pass an object
// from the machine's state on the assumption that returning it as a view
// will have the effect of removing any of its other fields.
//
// The views are meant to be self-contained descriptions of what the user
// sees at a particular point in time. It is up to the machine to decide
// what the user can actually do at that point (see intent).
//

// The information about a failure that we can make available to the user.
//
// We assign each failure a code that identifies it independently of how we
// describe it to the user. This way, for example, someone reporting a
// failure can give us the code without having to reproduce the wording
// used by a particular version of Xi. Once assigned, the meaning of a
// code should remain the same across releases.
//
// The class gives the renderer enough information to choose the wording of
// the failure. Whether we can recover from the failure depends on the
// operation and on what happened to the installation in the course of
// performing it. This is something the machine has to establish. We expect
// most failures peculiar to the implementation to fall into other and be
// presented using the same general wording.
//
// Note that there is deliberately no message here. An error originating
// somewhere in the implementation may have a fairly arbitrary message
// which we cannot assume is suitable for showing to the user (or, for
// that matter, for passing to the renderer). The wording of the failure
// is the renderer's responsibility.
//
export interface failure
{
  readonly code:  failure_code;
  readonly class: "network" | "no_space" | "in_use" | "other";
}

// The codes we assign to failures. The code is what the user quotes when
// asking for help, so it says roughly where it went wrong without them
// having to send us a log.
//
//   XI-0000  An error that nothing classifies.
//   XI-0001  A contract violation (a bug).
//   XI-0002  An operation's internal failure (a bug).
//   XI-1nnn  Steam refused, nnn is its EResult (XI-1043 is AccountDisabled).
//   XI-2000  Steam can't be reached.
//   XI-2001  Steam's app info isn't what we expect.
//   XI-2002  A depot chunk keeps failing verification.
//   XI-2003  A depot manifest names an invalid path.
//   XI-3000  The drive is full.
//   XI-3001  We aren't allowed to write.
//   XI-3002  Any other file system error.
//   XI-3003  A file that we have to replace is in use.
//   XI-3004  A path in the installation goes through a link.
//   XI-3005  A file is where the installation needs a directory, and the
//            reverse.
//   XI-4000  The CDN can't be reached.
//   XI-4001  A document on the CDN doesn't decode.
//   XI-4002  An object from the CDN keeps failing verification.
//   XI-4003  The CDN answers a status that won't pass.
//   XI-4004  The release to hold isn't in the channel's history.
//   XI-4005  The CDN's documents don't make one installation.
//   XI-5001  The client's executable isn't there.
//   XI-5002  The client wouldn't start.
//   XI-5003  Nothing on Linux can run the client.
//   XI-6001  Steam didn't exit for the library's change.
//   XI-7000  The installed Xi wouldn't start.
//
// Note that a code, once assigned, keeps its meaning, since users quote
// them in their reports.
//
export type failure_code =
  | "XI-0000" | "XI-0001" | "XI-0002"
  | `XI-1${string}`
  | "XI-2000" | "XI-2001" | "XI-2002" | "XI-2003"
  | "XI-3000" | "XI-3001" | "XI-3002" | "XI-3003" | "XI-3004" | "XI-3005"
  | "XI-4000" | "XI-4001" | "XI-4002" | "XI-4003" | "XI-4004" | "XI-4005"
  | "XI-5001" | "XI-5002" | "XI-5003"
  | "XI-6001"
  | "XI-7000";

// The user's choice of shortcuts for the installation. We use the same
// representation when asking the user which shortcuts to create during
// installation and when presenting the choices for an existing installation.
//
// Note that whether a particular kind of shortcut can be created on the
// system is a separate matter (see steam_installed below).
//
export interface shortcut_choice
{
  readonly desktop: boolean;
  readonly menu:    boolean;
  readonly steam:   boolean;
}

// A drive that the machine offers as a candidate installation location. A
// drive without enough space is still a valid member of the list. Its label
// may be empty for an unnamed volume, in which case the renderer can fall
// back to the mount.
//
// The id is how the renderer refers to this choice when sending an intent.
// The mount is provided for presentation purposes, with the actual choice
// of the installation location being made by the main process.
//
// We leave it to the main process to establish whether there is enough
// space on the drive. The renderer uses enough to decide whether the user
// can proceed with the installation on this drive. In particular, it
// shouldn't attempt to arrive at this decision by comparing free_size with
// the size of the installation. Note that we check this again before
// committing to the installation, since the amount of free space may have
// changed in the meantime.
//
// Note that free_size is the amount of space that was available at the
// time we examined the drive. By the time the user makes their choice,
// some of this space may have been used by another application.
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
// The id is how the renderer refers to the release in an intent, with
// version being the version as we would normally show it to the user.
// The machine is responsible for resolving the id to a release that can
// actually be installed.
//
// We represent the publication time as an integral number of milliseconds
// since the Unix epoch. The value must be representable as a JavaScript
// Date. This leaves the interpretation of the time in terms of the user's
// locale and time zone to the renderer.
//
export interface release
{
  readonly id:           release_id;
  readonly version:      string;
  readonly published_ms: number;
}

// The progress of an operation in terms of the number of bytes completed
// out of the total number of bytes for that operation.
//
// Note that what constitutes the operation depends on the view in which
// we use this information. In particular, during the initial installation
// we report progress for the current phase of the download (see below).
// The renderer should take this into account when presenting consecutive
// progress updates.
//
// Both values are non-negative safe integers (in the JavaScript sense),
// with done never exceeding total. A zero total denotes an operation for
// which there are no bytes to transfer. The
// counts pertain to the current operation (or its current phase), and
// they needn't remain comparable across a restart of that operation.
//
// Some operations have portions for which we cannot report meaningful
// byte progress. For example, we may still be resolving what needs to
// be downloaded, or we may have finished downloading it and be doing
// the work necessary to commit the installation. In such cases the
// view has a null progress (see updating below).
//
export interface progress
{
  readonly done:  number;
  readonly total: number;
}

// The state of obtaining the release history for the installed channel.
//
// We may have enough information about the installation to present the
// ready view before we have managed to obtain its release history. There
// is little reason to delay presenting the rest of the installation in
// this case, especially since the user may simply want to start the game.
//
// Similarly, a failure to obtain the history needn't render the entire
// installation unavailable. We represent such a failure here so that the
// renderer can deal with it in the part of the view concerned with the
// history.
//
// Note that a loaded history with no releases is a valid representation
// of an empty history. The releases are in the order in which the renderer
// presents them, newest first, and every one of them is a release the user
// can hold. The machine still checks the id when it gets the intent.
//
export type history_status =
  | {readonly kind: "loading"}
  | {readonly kind: "failed"; readonly failure: failure}
  | {readonly kind: "loaded"; readonly releases: readonly release[]};

// The information about an existing installation that we present in the
// ready view. We need much the same information in the views corresponding
// to operations that the user can initiate from there. For example, during
// an update we still want to show which version is currently installed.
//
// When performing an operation that modifies the installation (updating,
// changing the shortcuts, removing), we continue to present the information
// from the last committed installation record. Some of the changes may have
// already been made on disk by the time we present such a view.
//
// Note that having this information available to the renderer doesn't
// imply that the installation is still in a state in which we could start
// the game. We only start describing the new installation once an update
// has succeeded: merely starting to download a release doesn't make it the
// installed release.
//
export interface ready_fields
{
  readonly channel: channel;
  readonly version: string;

  // The committed build of the installation within channel, which is how
  // the renderer identifies the installed release in the history. During
  // an update it still identifies the preceding build.
  //
  // Note that the renderer must never use the version for this: nothing
  // guarantees that a version is unique within a channel's history.
  //
  readonly installed: release_id;

  // The release at which the installation is being held, or null if the
  // installation is following its channel.
  //
  // We provide the release itself since we may need to present information
  // about it before we have obtained the release history for the channel.
  //
  // If the installation is being held, then held describes the installed
  // release (that is, held.id is installed). We commit the hold together
  // with the installation of the corresponding release.
  //
  readonly held: release | null;

  // The current choice of shortcuts for the installation. We need this
  // information both to show the user which shortcuts they have chosen
  // and to provide the initial values when they decide to change this
  // choice.
  //
  // Note that this is the choice recorded for the installation. It
  // doesn't necessarily mean that the corresponding shortcuts still
  // exist on the system (the user may have removed them by hand).
  //
  readonly shortcuts: shortcut_choice;

  // Whether Steam is installed, which the Steam shortcuts need. This is
  // independent of the recorded choice: the choice may include Steam after
  // Steam has been removed. The machine checks again when it changes the
  // shortcuts.
  //
  readonly steam_installed: boolean;

  // What we currently know about the presence of the shortcuts that the
  // user has chosen for this installation (see shortcuts above). We
  // establish this in the background since there is little reason to
  // delay presenting the ready view until we have this information.
  //
  // Note that we are only concerned here with the shortcuts that the user
  // has chosen to have. A shortcut that the user hasn't chosen isn't
  // considered missing.
  //
  // We reset this information to unknown whenever we perform an operation
  // that may change the shortcuts on the system or when we start another
  // check.
  //
  // Note that we may still have a check outstanding at this point. We must
  // discard its result since it pertains to the shortcuts as they were
  // before we started this work.
  //
  readonly missing_shortcuts: "unknown" | "none" | "some";

  // The release history is for the installed channel only. In particular,
  // presenting the ready view doesn't require obtaining the histories of
  // the other channels. Should the user decide to switch channels, we
  // resolve the installation target as part of that operation.
  //
  readonly history: history_status;

  // The directory that we are going to remove in its entirety should the
  // user decide to remove the installation.
  //
  // We make the directory available to the renderer so that it can tell
  // the user what is about to be removed. This is particularly relevant
  // if the user has put some of their own files in this directory since
  // these files will be removed along with the game.
  //
  // The removal operation takes care of removing the shortcuts created
  // for the installation. The user can choose whether to have their
  // settings removed as part of the same operation.
  //
  // Note that the intent authorizing the removal doesn't contain a path.
  // The machine already knows which installation we are removing and
  // derives the path from that installation. Before removing anything, it
  // establishes that the directory really is the installation's, since a
  // damaged record could name something broader, and it asks the user again
  // if the directory has changed since this view.
  //
  readonly root: string;
}

// The reason why the preceding attempt to sign in was unsuccessful.
//
// We distinguish the cases where we can tell the user something useful
// about what they should do next. If Steam rejected the credentials, for
// example, then it makes sense to suggest checking what was entered. If
// Steam is restricting sign-ins, then asking the user to enter the same
// information again is unlikely to accomplish much.
//
// We have other for failures which we cannot reasonably attribute to any
// of the known cases. In particular, we should only use network if we
// have established that the failure has something to do with reaching
// Steam. The known cases are expected conditions and need no code, while
// other is unexpected and carries one, for the user to report.
//
// Note that other means we couldn't reduce the failure to one of the
// conditions we normally encounter when signing in. We may still know
// something about its cause (see the class in failure).
//
export type sign_in_failure =
  | {readonly reason: "credentials" | "attempts" | "network"}
  | {readonly reason: "other"; readonly failure: failure};

// The Steam Guard challenge. The domain is that of the email address to
// which Steam sent the code, which only exists for an email challenge. A
// device challenge asks for the code generated by Steam's mobile app.
//
// @@ Steam can also approve a sign-in through the mobile app without any
//    code, which we don't represent yet.
//
export type steam_guard_challenge =
  | {readonly method: "email"; readonly domain: string | null}
  | {readonly method: "device"};

// The progress of the download, within its current phase (see downloading
// below).
//
export interface download_fields extends progress
{
  readonly phase: "depots" | "iw4x";
}

// The views of the main machine.
//
export type main_view =

  // We couldn't read the information necessary to establish the state of
  // the installation. The renderer has enough information to present
  // the failure without having to know anything about how this
  // information is stored.
  //
  | {readonly kind: "unreadable"; readonly failure: failure}

  // We need to install Xi itself before proceeding with the installation
  // of the game. The destination is where the main process is going to
  // install Xi should the user agree to proceed.
  //
  | {readonly kind: "install_xi"; readonly destination: string}
  | {readonly kind: "installing_xi"}

  // We found an existing installation of Xi to which we can hand over
  // control. The running instance will close once the handover has
  // succeeded.
  //
  // Note that failure to start the installed instance leaves us with
  // nowhere to hand over control, so we need a view in which we can
  // present this failure.
  //
  | {readonly kind: "handing_over"}
  | {readonly kind: "handover_failed"; readonly failure: failure}

  | {readonly kind: "welcome"}

  // We may return to the sign-in view several times in the course of
  // obtaining authorization from Steam. In this case we can populate
  // the account field from the information we already have and indicate
  // why the preceding attempt failed.
  //
  // Note that these two pieces of information are independent. We can
  // have an account name to suggest without there having been an
  // unsuccessful sign-in attempt.
  //
  // There is intentionally no provision for populating the password
  // field from the view. Whatever happens to a password that was used
  // in an attempt to sign in is a matter for the main process.
  //
  | {readonly kind:             "sign_in";
     readonly account:          string | null;
     readonly previous_failure: sign_in_failure | null}

  | {readonly kind: "signing_in"; readonly account: string}

  // Steam requires some additional information before it will authorize
  // the sign-in. The method indicates which kind of Steam Guard challenge
  // we are currently dealing with.
  //
  // We may know the domain of the email address to which Steam has sent
  // the code. This is useful for telling the user where to expect the
  // email, but we must be able to present the challenge without this
  // information.
  //
  // As with the sign-in view, we may return here after an unsuccessful
  // attempt, in which case we indicate that the preceding code was
  // rejected without including the code itself in the view. While Steam
  // checks a submitted code we are in signing_in, so the user can't submit
  // another one meanwhile.
  //
  | ({readonly kind:       "steam_guard";
      readonly wrong_code: boolean} & steam_guard_challenge)

  // Having signed in successfully doesn't yet tell us whether we can
  // proceed with the installation. We still need to establish that the
  // account has access to the game.
  //
  // If it doesn't, we show which account was used. This should help with
  // the fairly common situation where someone has more than one Steam
  // account and has inadvertently signed in with the wrong one.
  //
  | {readonly kind: "checking_ownership"}
  | {readonly kind: "no_game"; readonly account: string}

  // The choice of the channel to install. We can have a selected channel
  // without having resolved the release that will be installed from it.
  // It is during resolution that we establish what the installation
  // will actually consist of.
  //
  | {readonly kind: "channel"; readonly selected: channel | null}
  | {readonly kind: "resolving"; readonly channel: channel}

  // At this point we have established how much space the installation
  // requires and can offer the user a choice of where to put it.
  //
  // The selected drive, if any, is identified in terms of the same ids
  // that appear in drives. The renderer uses these ids to associate the
  // selection with one of the choices. The ids are unique within drives,
  // and if selected is not null, then there is a drive with this id in
  // drives: if a drive that the user had selected is no longer available
  // when we next examine the drives, we clear the selection. A selected
  // drive that no longer has enough space stays selected, but the user
  // can't confirm it.
  //
  // We provide required_size (in bytes) separately from the information
  // about each drive since we may need to tell the user how much space is
  // required without reference to any particular drive.
  //
  | {readonly kind:          "location";
     readonly drives:        readonly drive[];
     readonly required_size: number;
     readonly selected:      drive_id | null}

  // Besides the current choice of shortcuts, the renderer needs to know
  // whether creating shortcuts in Steam is applicable to this system.
  // We have this information separately since an unchecked choice doesn't
  // tell us whether the user can actually select it.
  //
  | {readonly kind:            "shortcuts";
     readonly choice:          shortcut_choice;
     readonly steam_installed: boolean}

  | {readonly kind: "committing"}
  | {readonly kind: "restoring"; readonly account: string}

  // We use the same representation of progress throughout downloading
  // and the two states involved in pausing the download. In all three
  // cases we want to show the user how far the installation has progressed
  // within its current phase.
  //
  // Note that requesting a pause doesn't necessarily cause the underlying
  // operation to stop at that very instant. There may still be some work
  // in progress which needs to finish before the operation can acknowledge
  // the pause. As a result, the progress we report in pausing may continue
  // to advance. Once we get to paused, it should remain unchanged until
  // we resume the operation.
  //
  // We report progress separately for the two phases of the download.
  // In particular, upon switching from depots to iw4x, both done and
  // total pertain to the IW4x download. The renderer shouldn't interpret
  // this change in the byte counts as a regression in the progress of
  // the preceding phase.
  //
  | ({readonly kind: "downloading"} & download_fields)
  | ({readonly kind: "pausing"} & download_fields)
  | ({readonly kind: "paused"} & download_fields)

  // We have finished downloading what we need for the installation and
  // are performing whatever work remains before we can present it as
  // ready. Reaching the end of the download by itself doesn't mean that
  // the installation is ready for use.
  //
  | {readonly kind: "finishing"}

  // An operation failed and we don't have a more specific view in which to
  // present the failure. By the time we get here, the machine must have
  // established what we can safely do about the failed operation, and it
  // retains whatever information it needs to retry it.
  //
  // We may know very little about the cause of the failure itself. This
  // needn't prevent us from making another attempt if we know that doing
  // so is safe.
  //
  // Note that the renderer needn't know which operation we were
  // performing in order to request a retry. The interpretation of such
  // a request is a matter for the machine, which knows where we failed
  // and what needs to be done to continue from there.
  //
  | {readonly kind: "failed"; readonly failure: failure}

  // A rate limit that prevents us from proceeding with an operation.
  // Depending on what we have been told by the service imposing the
  // limit, we may or may not know when we can expect to retry.
  //
  // If we have a retry time, it is an absolute time expressed as an
  // integral number of milliseconds since the Unix epoch, representable as
  // a JavaScript Date. The renderer can use it to indicate approximately
  // how much longer the user has to wait.
  //
  // Note that the decision to make retry available belongs to the
  // machine. The retry time is our current estimate of when the operation
  // may become available again, and reaching it doesn't mean that we have
  // established that another attempt can be made. The renderer uses
  // retry_available to decide whether to offer another attempt, and a
  // change in it arrives like any other change to the view.
  //
  | {readonly kind:            "rate_limited";
     readonly retry_at_ms:     number | null;
     readonly retry_available: boolean}

  // We couldn't proceed with an operation on account of insufficient
  // space at the location where it needs to take place.
  //
  // We need to identify the location since the space requirements of
  // an operation may concern a different location from the one the user
  // originally selected for the installation.
  //
  // The sizes are in bytes and reflect what we established when the
  // operation encountered this condition. The user may have freed some
  // space by the time they see this view.
  //
  // The required_size is the amount of free space that we need at this
  // location in order to proceed with the operation. The difference between
  // it and free_size is how much additional space the user would have had
  // to free at the time we made this determination. Note that we may have
  // already written some of the files by this point, so this needn't be the
  // original space requirement of the installation.
  //
  // If the system reports that the storage is exhausted without us being
  // able to establish the shortfall, we present the failure in failed.
  //
  | {readonly kind:          "no_space";
     readonly location:      string;
     readonly free_size:     number;
     readonly required_size: number}

  // We have encountered a condition under which this version of Xi
  // cannot proceed.
  //
  // We distinguish this case from an ordinary failure since repeating
  // the operation is unlikely to accomplish anything. The condition
  // that prevents us from proceeding must first be resolved.
  //
  // Currently there is exactly one such condition, an installation record
  // written by a newer version of Xi, so the view needs nothing more.
  //
  | {readonly kind: "unsupported"}

  // We found a damaged installation and have kept something from it that
  // the user may need to examine or recover. We make its location
  // available to the renderer so that we can tell the user where it is.
  //
  // We only enter this state once we have successfully made the copy at
  // the location reported here.
  //
  | {readonly kind: "damaged"; readonly kept: string}

  // We found an installation that requires some recovery work before
  // we can establish its state. This can happen, for example, if Xi
  // was terminated in the middle of an operation that modifies the
  // installation.
  //
  // The machine takes care of the recovery before presenting any of
  // the views from which the user can operate on the installation.
  //
  | {readonly kind: "recovering"}

  // We are establishing whether the installation is in a usable state.
  // Until this work is complete, we don't necessarily have enough
  // information to present the installation as ready.
  //
  // Note that we don't currently report progress for this operation.
  // The renderer can indicate that verification is taking place
  // without making any assumptions about how much work remains.
  //
  | {readonly kind: "verifying"}

  // We retain the information presented in the ready view for operations
  // that originate from it. For example, during removal the renderer
  // still needs to know which installation we are removing.
  //
  // The kind identifies what is currently happening to the installation
  // and consequently what interaction is appropriate. The fact that
  // these views contain the same information as ready doesn't imply that
  // the intents normally available in ready can be acted upon in any of
  // these states.
  //
  | ({readonly kind: "ready"} & ready_fields)
  | ({readonly kind: "changing_shortcuts"} & ready_fields)
  | ({readonly kind: "removing"} & ready_fields)

  // During an update we have information about two things: the last
  // committed installation (see ready_fields above) and the progress of
  // the operation that is going to change it. The progress is null during
  // the portions of the update for which we have no meaningful byte counts
  // to report.
  //
  // Keeping the two in the same view allows us to continue presenting
  // the existing installation without having to retain a preceding ready
  // view in the renderer.
  //
  | ({readonly kind:     "updating";
      readonly progress: progress | null} & ready_fields)

  // The machine is in the process of shutting down. Depending on what
  // we were doing when the user requested that Xi close, there may
  // still be some work to complete before we can exit the process.
  //
  // We have a separate view for this interval so that the renderer
  // can indicate that the request is being acted upon. At this point
  // we no longer offer the user any operations on the installation.
  //
  | {readonly kind: "closing"};

// The client that Xi is asked to start when invoked in play mode
// (xi --play <client>).
//
// These names are part of the protocol. We should be able to change the
// name under which we install a client's executable without having to
// change how the client is identified here. The same applies to the
// name under which we present the client to the user.
//
export type client = "iw4x" | "iw4x_mm";

// The views used when running in play mode.
//
// In this mode the user has already expressed their intention to start
// a particular client. We present what is happening in the course of
// fulfilling that request, including any work that needs to be done to
// the installation before the client can be started.
//
// The kinds are named apart from the main views', so that a view of
// either machine is one view (see below).
//
export type play_view =
  | {readonly kind: "play_checking"; readonly client: client}
  | {readonly kind:     "play_updating";
     readonly client:   client;
     readonly progress: progress | null}
  | {readonly kind: "launching"; readonly client: client}

  // Something prevented us from proceeding with the normal sequence of
  // starting the client.
  //
  // Depending on what failed, we may still be able to start the client
  // from the existing installation. The machine establishes whether
  // this is possible and indicates it here so that the renderer can
  // offer the user the choice of proceeding.
  //
  // Note that the class of the failure by itself is insufficient for
  // making this decision. We need to know what happened to the
  // installation in the course of the failed operation.
  //
  | {readonly kind:        "play_failed";
     readonly client:      client;
     readonly failure:     failure;
     readonly play_anyway: boolean}

  // As in the main view, the process may still have work to complete
  // before it can exit. Once here, we no longer start the client, even if
  // an outstanding update then succeeds.
  //
  | {readonly kind: "play_closing"; readonly client: client};

// A view of either machine, which is what the main process publishes.
//
export type view = main_view | play_view;
