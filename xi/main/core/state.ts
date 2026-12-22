import type {
  history_entry,
} from "../../shared/content";

import type {
  channel,
  drive_id,
  release_id,
} from "../../shared/intent";

import type {
  generation,
} from "../../shared/message";

import type {
  client,
  failure,
  shortcut_choice,
  sign_in_failure,
  steam_guard_challenge,
} from "../../shared/view";

import type {
  depot_plan,
  download_progress,
  installation,
  op_id,
  resolve_input,
  resolve_value,
  session_id,
  survey_value,
} from "./contract";

// The state of the machine.
//
// The idea here is that by the time we get to a particular phase, we know
// certain things about the installation (or the installation we are about
// to make). So we arrange for each phase to contain what we know at that
// point and what we will need to proceed from it.
//
// For example, by the time we ask the user where to install the game, we
// have already established what needs to be downloaded. And by the time
// we start downloading, we have an installation to which the downloaded
// files belong. The code dealing with these phases can rely on this
// information being available.
//
// Note that we never keep a secret in the state. If we need a password
// to start an operation, then we pass it from the event that supplied it
// to the effect that starts the operation. Once the step returns, the
// machine has no reference to the password. Much the same applies to the
// Steam Guard code and the saved token.
//
// There is some state that we need regardless of which phase we are in,
// namely the counters from which we allocate the various ids. We keep
// these separately since otherwise we would have to arrange for every
// transition to carry them over to the new phase.
//
export interface counters
{
  // The next operation id to allocate. Note that an operation may still
  // be reporting back to us after we have moved on to another phase. So
  // we must never allocate an id that we have used earlier in this run
  // (otherwise a result from that operation could be taken for a result
  // from the new one).
  //
  readonly next_op: number;

  // The generation of the view currently presented by the machine.
  //
  // There may be a delay between the user doing something in the renderer
  // and the corresponding message getting to us. In the meantime we may
  // have moved on to a phase where what the user did no longer makes
  // sense. The generation allows us to establish whether we are still
  // dealing with the view from which the message originated.
  //
  readonly generation: generation;

  // The next id to use for a choice offered to the user.
  //
  // In particular, if we go back to a screen and construct a new set of
  // choices, then we don't want the id of one of the old choices to happen
  // to refer to one of the new ones.
  //
  readonly next_choice: number;
}

export type close_after =
  | {readonly kind: "quit"}
  | {readonly kind: "play"; readonly client: client}
  | {readonly kind: "restart"};

export interface state
{
  readonly counters: counters;
  readonly phase:    phase;
}

// What we need to carry around once we have signed in to Steam.
//
// The session identifies the sign-in that the runtime has established for
// us. When we subsequently need to do something on Steam (for example,
// obtain the depot manifests), we refer to this session and let the runtime
// arrange for the operation to use it.
//
// We keep the account name since we may need to refer to the account after
// we have disposed of the session.
//
export interface signed_in
{
  readonly session: session_id;
  readonly account: string;
}

// By the time we get to the channel selection screen, we have established
// that the user owns the game and have worked out what we need to obtain
// from Steam.
//
// Note that we are going to carry this information through the rest of
// the onboarding. In particular, going back from the installation location
// screen to select another IW4x channel shouldn't require us to go through
// the Steam part again.
//
// We keep the total size of the depots here since we will need to account
// for it when working out how much space the installation requires. At
// this point we don't yet know how much space the IW4x part will take.
//
export interface planned extends signed_in
{
  readonly depots:     readonly depot_plan[];
  readonly depot_size: number;
}

// A drive as offered to the user on the installation location screen.
//
// Note that by the time we offer a drive, we have already worked out where
// we would put the installation on it. This is the root below. The mount
// is the location by which we know the drive when surveying the host.
//
// We assign the drive an id so that all the renderer has to tell us is
// which of the offered drives the user selected. We can then get the
// installation directory from here.
//
// The amount of space available on the drive is what we observed when we
// surveyed it. Naturally, by the time we get around to installing the game,
// some of that space may have been used by another application. So the
// fact that enough is true here only tells us that it made sense to offer
// this drive to the user at the time.
//
export interface offered_drive
{
  readonly id:        drive_id;
  readonly label:     string;
  readonly mount:     string;
  readonly root:      string;
  readonly free_size: number;
  readonly enough:    boolean;
}

// A release from the history of the installed channel that we can offer
// to the user.
//
// Much like with the drives above, we keep the actual entry here and give
// the renderer an id by which to refer to it. If the user wants to hold
// the installation at this release, then we have the entry from which to
// work out what that entails.
//
export interface offered_release
{
  readonly id:    release_id;
  readonly entry: history_entry;
}

// How we can obtain access to Steam in order to continue downloading an
// installation.
//
// Normally we still have the session from the original sign-in. If we
// have restarted Xi in the meantime, then we may have a token saved for
// the account with which the installation was made. And if neither is
// available, we will have to ask the user to sign in again.
//
// Note that in the token case all we keep here is the name of the account.
// Obtaining the token itself is something we arrange for the runtime to
// do when we need it.
//
export type steam_access =
  | {readonly kind: "session"; readonly session: session_id}
  | {readonly kind: "token"; readonly account: string}
  | {readonly kind: "none"};

// What we need in order to retry an operation that has failed.
//
// Consider, for example, what happens if we fail to resolve the contents
// of an installation. At this point we have already signed in to Steam
// and have the plan for downloading the depots. We would like to retain
// the results of that work so that when the user asks us to try again,
// we can start with the operation that failed.
//
// One way to represent this would be to keep the phase we were in when
// the failure occurred. The trouble with doing that is that some of what
// we keep in a phase is only meaningful for the duration of an operation
// (its id, for example). By the time we are retrying the operation, that
// operation has completed and we will be starting a new one.
//
// So for each operation that can be retried we describe here what we
// would need in order to start it again. The step implementing the retry
// can then reconstruct the appropriate phase and allocate a new operation
// id.
//
// Note that this is part of the state and as such the same restriction
// with respect to secrets applies here.
//
export type retry =
  // We have signed in but failed to obtain the plan for downloading the
  // game. We still have the session with which to try again.
  //
  | ({readonly kind: "plan"} & signed_in)

  // We have the Steam part of the installation planned and know which
  // IW4x channel the user selected. What remains is to establish what
  // installing that channel entails.
  //
  | ({readonly kind: "resolve"; readonly channel: channel} & planned)

  // We were in the process of disposing of a session. Keep the account
  // associated with it since we may still need to refer to it once the
  // session has been disposed of.
  //
  | {readonly kind:    "abandon_session";
     readonly session: session_id;
     readonly account: string}

  // The user has answered all the onboarding questions and we have made
  // an installation out of the answers. We failed to commit it, so keep
  // the installation together with what we need to start downloading it
  // once the commit succeeds.
  //
  | ({readonly kind:         "commit_installation";
      readonly installation: installation} & planned)

  // By this point the installation has been committed. There may already
  // be some of its files on disk, so we want to continue with this same
  // installation.
  //
  // We may have to establish another Steam session before we can do that
  // (see steam_access above).
  //
  | {readonly kind:         "download";
     readonly installation: installation;
     readonly access:       steam_access}

  // We have downloaded the installation and failed somewhere in the
  // course of finishing it. There is no need to retain the Steam session
  // for this.
  //
  | {readonly kind: "finish"; readonly installation: installation}

  // An installation we were trying to bring into a usable state when
  // starting Xi. We may have made some progress recovering it before
  // encountering the failure.
  //
  | {readonly kind: "recover"; readonly installation: installation}

  // Much the same as recovery except that we were verifying the
  // installation.
  //
  | {readonly kind: "verify"; readonly installation: installation}

  // Keep the installation together with the description of what we were
  // trying to update it to. In particular, if the user had asked to hold
  // a release, then we want to retry updating to that release.
  //
  | {readonly kind:         "update";
     readonly installation: installation;
     readonly to:           resolve_input}

  // We failed to apply the user's new shortcut selection. The installation
  // describes what we started with and choice describes what the user
  // wanted to change it to.
  //
  | {readonly kind:         "change_shortcuts";
     readonly installation: installation;
     readonly choice:       shortcut_choice}

  // Remember whether the user wanted to remove the settings as part of
  // removing the installation. By the time we get here we may already
  // have removed some of the installation.
  //
  | {readonly kind:         "remove";
     readonly installation: installation;
     readonly settings:     boolean};

// The release history of the channel to which the installation currently
// belongs.
//
// We obtain the history independently of the installation itself since
// there is no reason why we shouldn't let the user use an otherwise usable
// installation if, for example, the CDN happens to be inaccessible at the
// moment.
//
// This means that we may be in the ready phase without having the history
// yet. If obtaining it fails, then we record the failure here and remain
// in ready.
//
// Note that once we have obtained the history we keep the entries together
// with the ids we have assigned them. The same ids should continue to
// refer to the same entries for as long as we are offering this history
// to the user.
//
export type history_state =
  | {readonly kind: "loading"; readonly op: op_id<"disposable">}
  | {readonly kind: "failed"; readonly failure: failure}
  | {readonly kind:     "loaded";
     readonly releases: readonly offered_release[]};

// Whether all the shortcuts that the user has chosen are still present.
//
// Note that it is quite possible for the installation to be usable and
// for some of its shortcuts to have disappeared (the user could have
// deleted them outside of Xi, for example). So we check for this
// independently of the installation.
//
// We start out not knowing whether anything is missing. If we are in the
// process of checking, then op identifies the check whose result we are
// expecting.
//
// We must arrange to invalidate the result of this check if the shortcut
// selection changes. The result we obtained for the old selection tells
// us very little about whether the shortcuts in the new selection are
// present.
//
export interface missing_state
{
  readonly status: "unknown" | "none" | "some";
  readonly op:     op_id<"disposable"> | null;
}

// What we know about an installed game and what we keep around when we
// start doing something to it from the ready screen.
//
// The reason we factor this out is that some of the operations started
// from ready can take a fair amount of time and during that time we still
// want to be able to present much the same information to the user.
//
// We would otherwise have to work out some of this information again
// every time we came back to ready from one of these operations.
//
export interface ready_fields
{
  readonly installation: installation;

  // We assign the installed release an id when we enter ready. At that
  // point we may not have obtained the history of its channel yet.
  //
  // When we do obtain the history, we use this same id for the entry
  // corresponding to the installed build. This way the renderer can
  // refer to the installed release in exactly the same way it refers to
  // any other release offered to the user.
  //
  // @@ Check what happens if the history contains more than one entry
  //    for the installed build (for example, if the build was promoted
  //    with another version).
  //
  readonly installed: release_id;

  readonly history: history_state;
  readonly missing: missing_state;

  // Whether Steam was found on the host when we last established this.
  // We need this when offering to change the shortcut selection since
  // one of the shortcuts we can offer is a shortcut in Steam.
  //
  readonly steam_installed: boolean;
}

export type phase =

  // Starting Xi.
  //
  // At this point we don't yet know whether there is an installation to
  // work with. We have to establish what was left on disk the last time
  // Xi ran before we can decide where to go from here.
  //
  // In particular, the fact that we have an installation record doesn't
  // necessarily mean that the installation is in a usable state. We may
  // have been interrupted somewhere in the course of changing it.
  //
  | {readonly kind: "starting"; readonly op: op_id<"disposable">}

  // There is something on disk which we would normally use to establish
  // the state of the installation but we couldn't read it. We cannot
  // proceed on the assumption that there is no installation.
  //
  | {readonly kind: "unreadable"; readonly failure: failure}

  // We cannot proceed with the host on which Xi was started.
  //
  | {readonly kind: "unsupported"}

  // We found installation information that we couldn't use.
  //
  // We keep the location of what was preserved so that we can tell the
  // user where to find it. If we have another saved copy, then we keep
  // its location here as well.
  //
  | {readonly kind:  "damaged";
     readonly kept:  string;
     readonly saved: string | null}

  // We have an installation record but there is some work left over from
  // the previous run that needs to be dealt with before we can use it.
  //
  // Note that recovery may itself make changes on disk, which is why we
  // treat it as a mutating operation. We have much the same problem if
  // Xi is closed in the course of recovering as we do if it is closed
  // in the course of installing.
  //
  | {readonly kind:         "recovering";
     readonly op:           op_id<"mutating">;
     readonly installation: installation}

  // We have an installation whose state on disk we need to establish
  // before proceeding.
  //
  // Verification is treated as a mutating operation here. The rest of
  // the machine must therefore account for it when arranging to close Xi.
  //
  // @@ It would be useful to document in the operation contract what
  //    verification may change on disk.
  //
  | {readonly kind:         "verifying";
     readonly op:           op_id<"mutating">;
     readonly installation: installation}

  // Once the verify operation has found something to download and started
  // reporting progress, we move from verifying to repairing. The operation
  // itself carries on as before (note that we carry its op id over). What
  // changes from the user's point of view is that there is now progress to
  // show and a download that they can pause, much like when installing the
  // game for the first time.
  //
  // When the user asks to pause, we need to give the operation a chance to
  // leave the installation in a state from which another verify operation
  // can carry on. So we retain the operation in repair_pausing until it
  // reports completion. By the time we get to repair_paused there is no
  // operation running, and resuming amounts to starting another verify
  // operation on this installation.
  //
  // We keep the last progress report around in repair_paused since we want
  // the user to see how far the repair got before it was paused (see also
  // downloading).
  //
  | {readonly kind:         "repairing";
     readonly op:           op_id<"mutating">;
     readonly installation: installation;
     readonly progress:     download_progress}
  | {readonly kind:         "repair_pausing";
     readonly op:           op_id<"mutating">;
     readonly installation: installation;
     readonly progress:     download_progress}
  | {readonly kind:         "repair_paused";
     readonly installation: installation;
     readonly progress:     download_progress}

  // Installing Xi itself.
  //
  // This is the case where we were started from an AppImage on Linux.
  // We want the user to work with an installed copy of Xi, so before
  // getting into installing the game we may have to arrange for that
  // copy to exist and hand over to it.
  //
  | {readonly kind: "install_xi"; readonly destination: string}
  | {readonly kind: "installing_xi"; readonly op: op_id<"mutating">}

  // There is now an installed copy of Xi to which we can hand over (it
  // may have been there when we started).
  //
  // At this point the current instance is concerned with getting the
  // installed instance started. The game installation is left to that
  // instance.
  //
  | {readonly kind: "handing_over"; readonly op: op_id<"mutating">}
  | {readonly kind: "handover_failed"; readonly failure: failure}

  // Signing in to Steam.
  //
  // There are two occasions on which we need to go through this part
  // of the machine. The user may be making a new installation, in which
  // case we need to establish that they own the game. Or we may have
  // an installation that we need to continue downloading and for which
  // we no longer have access to Steam.
  //
  // In the latter case we carry the installation through the sign-in
  // phases in resume. This way we know what we were trying to do once
  // the user has signed in and can get back to doing it.
  //
  // Note that the forms we present to the user in either case are much
  // the same.
  //

  // We may have a token from an earlier sign-in. If that's the case,
  // then we know the name of the account for which we have it and can
  // attempt to sign in with it once the user proceeds from welcome.
  //
  | {readonly kind: "welcome"; readonly saved: string | null}

  // The account may already be known to us, for example, if the user is
  // trying again after a failed sign-in. On the first sign-in we may
  // have nothing to put in the account field.
  //
  // Note that we can tell the user why the previous attempt failed
  // without keeping any of what they entered for that attempt.
  //
  | {readonly kind:             "sign_in";
     readonly account:          string | null;
     readonly previous_failure: sign_in_failure | null;
     readonly resume:           installation | null}

  // We have started signing in and are waiting to hear back from Steam.
  //
  // Note that op here is a session id. A sign-in may involve several
  // exchanges with Steam (see steam_guard below) and they all belong
  // to the same session.
  //
  // By the time we get here we have passed the credentials supplied by
  // the user to the runtime and have no further use for them in the
  // machine.
  //
  | {readonly kind:    "signing_in";
     readonly op:      session_id;
     readonly account: string;
     readonly resume:  installation | null}

  // Steam wants something more from the user before it will let us sign
  // in.
  //
  // We keep the ID of the session in which this happened so that when
  // the user supplies the code, we can pass it to that session. There
  // is no need to start the sign-in from the beginning.
  //
  // The challenge tells us what we need to ask the user for. If they
  // supplied a code and Steam didn't accept it, then we can indicate
  // this using wrong_code.
  //
  | {readonly kind:       "steam_guard";
     readonly op:         session_id;
     readonly account:    string;
     readonly challenge:  steam_guard_challenge;
     readonly wrong_code: boolean;
     readonly resume:     installation | null}

  // We have initiated QR authentication with Steam and are waiting for
  // it to complete.
  //
  // Initially we don't have a challenge to present to the user. Once
  // we receive one, challenge contains the URL from which the renderer
  // can generate the QR code. Note that this URL may change several
  // times over the lifetime of the authentication operation.
  //
  // Scanning the code doesn't complete the sign-in. We record this
  // separately so that we can tell the user what to do once they have
  // scanned it and are waiting to approve the sign-in on their phone.
  //
  // Note that account here is the account we had before initiating QR
  // authentication, if any. In particular, there is nothing preventing
  // the user from scanning the code with a different account. We retain
  // this primarily for the purposes of returning to the regular sign-in
  // page.
  //
  | {readonly kind:      "signing_in_qr";
     readonly op:        session_id;
     readonly account:   string | null;
     readonly challenge: string | null;
     readonly scanned:   boolean;
     readonly resume:    installation | null}

  // The QR authentication operation has completed unsuccessfully.
  //
  // Note the absence of the operation ID and the challenge here. At this
  // point neither is of much use to us since trying again involves
  // establishing another authentication session and obtaining another
  // challenge from Steam.
  //
  // We retain the failure so that we can explain to the user what
  // happened to the previous attempt. The account and installation
  // information are retained for much the same reason as above: the
  // user may still decide to go back to the regular sign-in page.
  //
  | {readonly kind:    "qr_failed";
     readonly account: string | null;
     readonly failure: sign_in_failure;
     readonly resume:  installation | null}

  // We have an installation that needs access to Steam and a saved token
  // with which we are attempting to establish a session for it.
  //
  // If we cannot do that, then we may have to go through the sign-in
  // forms above. We will carry installation over to resume in that case
  // so that we can get back to the installation once signed in.
  //
  | {readonly kind:         "restoring";
     readonly op:           session_id;
     readonly account:      string;
     readonly installation: installation}

  // The onboarding.
  //
  // From here on we have a signed-in Steam session. We first establish
  // that we can obtain the game with this session and then work out what
  // we are going to install.
  //
  // We accumulate the information needed to make an installation as we
  // go through the questions. By the time we get to committing, we should
  // have enough information to describe the installation independently
  // of the screens through which the user got there.
  //

  // We have signed in but don't yet know whether we can obtain the game's
  // depots using this account.
  //
  | ({readonly kind: "checking_ownership";
      readonly op:   op_id<"disposable">} & signed_in)

  // The account with which we signed in doesn't own the game.
  //
  // We keep the session since it has to be disposed of before we can
  // proceed with another sign-in. Once we have started doing that, op
  // identifies the operation whose completion we are waiting for.
  //
  | {readonly kind:    "no_game";
     readonly session: session_id;
     readonly account: string;
     readonly op:      op_id<"mutating"> | null}

  // We have established what needs to be obtained from Steam and can now
  // ask the user which IW4x channel they would like to install.
  //
  // Note that we can get here by going back from one of the subsequent
  // screens. In this case we may already have a channel selected, which
  // we can offer to the user as their previous choice.
  //
  | ({readonly kind:     "channel";
      readonly selected: channel | null} & planned)

  // We know which channel the user wants and now need to work out what
  // installing it would entail on this host.
  //
  // There are two pieces of work to be done here. We need to resolve
  // the contents of the channel and we need to find out where we could
  // put the resulting installation.
  //
  // These can be done independently of each other. In particular, we
  // can start surveying the host without waiting for the result from
  // the CDN. The survey by itself doesn't tell us whether we have
  // enough space for the installation since at that point we may not
  // know how much space we need.
  //
  // We keep the result of whichever operation finishes first and proceed
  // to location once we have both. The nullable operation ids allow us
  // to account for the operations whose results we are still expecting.
  //
  // Note that we may be resolving another channel after the user went
  // back from location. In this case mount identifies the previously
  // selected drive that we would like to select again if it is still
  // suitable.
  //
  // We use the mount for this since the ids we assign to the offered
  // drives belong to the particular set of choices we constructed.
  //
  | ({readonly kind:     "resolving";
      readonly channel:  channel;
      readonly resolve:  op_id<"disposable"> | null;
      readonly survey:   op_id<"disposable"> | null;
      readonly resolved: resolve_value | null;
      readonly surveyed: survey_value | null;
      readonly mount:    string | null} & planned)

  // At this point we know what needs to be installed and have surveyed
  // the host. So we can work out which drives have enough space and
  // present the resulting choices to the user.
  //
  // We retain the resolved contents of the channel since this is what
  // we are going to make the installation from once the user has answered
  // the remaining questions. There is no reason to resolve it again in
  // the course of answering these questions.
  //
  // Note that the selected drive, if any, is one of drives below. When
  // handling the user's choice we have to find it in this array before
  // we can proceed.
  //
  | ({readonly kind:            "location";
      readonly channel:         channel;
      readonly resolved:        resolve_value;
      readonly steam_installed: boolean;
      readonly drives:          readonly offered_drive[];
      readonly required_size:   number;
      readonly selected:        drive_id | null;
      readonly recommended:     drive_id | null} & planned)

  // We now know where the installation is going to go.
  //
  // Note that we carry the actual drive here since we have already
  // established which of the offered drives the user selected. We will
  // need its root when constructing the installation.
  //
  // The presence of Steam determines whether it makes sense to offer
  // the user the option of adding the game to Steam.
  //
  // We keep the shortcut selection here until the user is ready to
  // proceed with the installation.
  //
  | ({readonly kind:            "shortcuts";
      readonly channel:         channel;
      readonly resolved:        resolve_value;
      readonly steam_installed: boolean;
      readonly drive:           offered_drive;
      readonly choice:          shortcut_choice} & planned)

  // The user has answered the questions and we have constructed the
  // installation from the answers.
  //
  // We need to commit it before we start doing the actual installing.
  // Consider what would happen if we started downloading the game and
  // Xi was closed before we had recorded what we were installing. The
  // next time we started we would have files on disk without an
  // installation describing what they belong to.
  //
  // So by the time we start downloading, there must already be enough
  // information on disk for a subsequent run of Xi to establish what
  // we were doing.
  //
  // We still need the Steam session and the depot plan to start the
  // download once the commit succeeds, hence planned.
  //
  | ({readonly kind:         "committing";
      readonly op:           op_id<"mutating">;
      readonly installation: installation} & planned)

  // Installing the game.
  //
  // From here on we have an installation that has been committed. If
  // something goes wrong, then we should normally be able to continue
  // working on this installation without asking the user to go through
  // the onboarding again.
  //

  // The operation is downloading the contents of the installation.
  //
  // We retain the Steam session since we may need it again if we stop
  // the download before it has completed.
  //
  // Note that we may not have received any progress from the operation
  // yet. In particular, when we first enter this phase, the operation
  // may still be working out what remains to be downloaded. There is
  // nothing meaningful for us to report in that case.
  //
  | {readonly kind:         "downloading";
     readonly op:           op_id<"mutating">;
     readonly session:      session_id;
     readonly installation: installation;
     readonly progress:     download_progress | null}

  // The user has asked us to pause the download and we have requested
  // that the operation stop.
  //
  // Note that requesting this doesn't mean the operation has stopped
  // changing the installation on disk. It may have some work in progress
  // that it needs to finish before it can return.
  //
  // So we keep the operation id and continue accounting for this
  // operation until it reports back to us. In particular, we mustn't
  // let the user resume the download yet since we could end up with two
  // operations working on the same installation.
  //
  // There may still be progress coming from the operation in the
  // meantime.
  //
  | {readonly kind:         "pausing";
     readonly op:           op_id<"mutating">;
     readonly session:      session_id;
     readonly installation: installation;
     readonly progress:     download_progress | null}

  // The download operation has stopped and we can now let the user
  // resume it.
  //
  // Note that there is no operation id here. When the user resumes the
  // download we will start another operation working on the same
  // installation, possibly using the same Steam session.
  //
  // We keep the last progress we received from the download so that
  // there is something meaningful to show the user for the duration of
  // the pause.
  //
  | {readonly kind:         "paused";
     readonly session:      session_id;
     readonly installation: installation;
     readonly progress:     download_progress | null}

  // We have finished downloading the contents of the installation but
  // there is still some work to be done before we can regard it as ready
  // for use.
  //
  // Note that at this point we no longer need the Steam session. If we
  // fail to finish the installation, we should be able to try finishing
  // it again without having to sign in to Steam.
  //
  | {readonly kind:         "finishing";
     readonly op:           op_id<"mutating">;
     readonly installation: installation}

  // An operation has failed but we have enough information to try it
  // again.
  //
  // Note that we may have several ways of presenting such a failure to
  // the user. For example, if we ran out of disk space, we can tell the
  // user how much space they need to free before trying again.
  //
  // As far as retrying the operation is concerned, it makes no difference
  // which of these pages the user ends up on. So we represent what is
  // needed to retry the operation in the same way for all of them.
  //

  // We have been rate-limited.
  //
  // If we have some indication of when we can try again, then we keep
  // it in retry_at_ms. We may not have been given such an indication,
  // in which case there is no meaningful time to present to the user.
  //
  // We keep track of whether retrying is currently permitted in the
  // state itself. This way it is the machine that decides whether to
  // act on a retry intent.
  //
  // @@ The case where retry_at_ms is null deserves some explanation.
  //    In particular, how do we decide when to make retry_available
  //    true if we don't know when the rate limit expires?
  //
  | {readonly kind:            "rate_limited";
     readonly retry:           retry;
     readonly retry_at_ms:     number | null;
     readonly retry_available: boolean}

  // An operation couldn't proceed for lack of space.
  //
  // Note that this can happen after the user has selected a drive that
  // appeared to have enough space when we surveyed it.
  //
  // We keep what we know about the shortage so that we can tell the user
  // where they need to make room. Once they have done that, we can try
  // the operation again using retry below.
  //
  | {readonly kind:          "no_space";
     readonly retry:         retry;
     readonly location:      string;
     readonly free_size:     number;
     readonly required_size: number}

  // The remaining failures for which we can offer the user a retry.
  //
  // We keep enough information about the failure to present it to the
  // user and enough information about the operation to start it again.
  //
  | {readonly kind:    "failed";
     readonly failure: failure;
     readonly retry:   retry}

  // We have a usable installation.
  //
  // Note that there may still be some work going on in the background
  // (obtaining the release history, for example). Such work doesn't
  // prevent the installation from being used.
  //
  | ({readonly kind: "ready"} & ready_fields)

  // We are changing the installation to the one described by to.
  //
  // We retain ready_fields so that we can still present the installation
  // from which we are updating. The information in these fields pertains
  // to that installation until the update has completed and we have
  // established what the resulting installation is.
  //
  // Much like when installing for the first time, we may not have
  // received any progress from the operation yet.
  //
  | ({readonly kind:     "updating";
      readonly op:       op_id<"mutating">;
      readonly to:       resolve_input;
      readonly progress: download_progress | null} & ready_fields)

  // The user has asked us to change the shortcuts associated with the
  // installation.
  //
  // Note that choice is what the user would like the shortcut selection
  // to become. The selection in installation still describes what we
  // had when we started the operation.
  //
  // Once the operation has completed successfully we can return to ready
  // with the new selection and arrange to check whether any of its
  // shortcuts are missing.
  //
  | ({readonly kind:   "changing_shortcuts";
      readonly op:     op_id<"mutating">;
      readonly choice: shortcut_choice} & ready_fields)

  // The user has asked us to remove the installation.
  //
  // We keep the information about the installation for the duration of
  // the removal. In particular, if we fail somewhere in the course of
  // removing it, we will need this information to arrange for the
  // removal to be continued.
  //
  // The settings flag tells the operation whether the user wanted their
  // settings removed along with the game.
  //
  | ({readonly kind:     "removing";
      readonly op:       op_id<"mutating">;
      readonly settings: boolean} & ready_fields)

  // We are closing Xi.
  //
  // Getting here doesn't necessarily mean that we are in a position to
  // terminate the process. Consider, for example, what happens if the
  // user closes Xi in the middle of downloading the game. There may be
  // an operation in the process of changing the installation on disk.
  // We need to give it a chance to leave the installation in a state
  // from which the next run of Xi can proceed.
  //
  // So when we enter this phase we retain the ids of the operations
  // that are still live. We can then account for their completion
  // without having to retain the phase in which they were started.
  //
  // We may have a Steam session to dispose of as well. Note that if
  // there was a download in progress, then that download may still
  // be using the session when we enter closing. We have to wait for
  // the operation to finish before we can disconnect the session.
  //
  // Once there are no more live operations and we have dealt with the
  // session, there should be nothing left for the machine to do.
  //
  | {readonly kind:       "closing";
     readonly live:       readonly op_id[];
     readonly disconnect: session_id | null;
     readonly after:      close_after};
