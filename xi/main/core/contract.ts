import type {
  build_id,
  component_name,
  content_index,
  directory_path,
  file_path,
  history,
  history_entry,
  link_target,
  manifest,
  sha256_digest,
} from "../../shared/content";

import type {
  channel,
} from "../../shared/intent";

import type {
  secret,
} from "../../shared/secret";

import type {
  shortcut_choice,
  sign_in_failure,
  steam_guard_challenge,
  steam_installation,
} from "../../shared/view";

// The part of the core that the operations and the services are allowed to
// know about.
//
// The idea here is that the machine should be able to describe what it wants
// done without knowing how it is done. Similarly, an operation should be able
// to do its work without knowing what state the machine happens to be in or
// what it intends to do with the result.
//
// Note that the operations and the services import this module for its types
// only. Keep it independent of the rest of the core so that implementing one
// of these interfaces does not introduce a dependency on the machine.
//

// The distinction we make here has to do with what the machine can assume
// about the state of things after it has stopped waiting for an operation.
//
// For a disposable operation, we can discard its eventual result and carry
// on with another state. For example, if the user goes back from the location
// selection page, there is no reason for us to wait for the survey of the
// system to finish. Whatever it finds is no longer of interest to us.
//
// For a mutating operation, we have to find out how far it got before we can
// decide what to do next. Consider cancelling the download just as it is
// committing the installation's record. Depending on which side of the
// commit we are on, the next state may have a different installation to
// deal with.
//
// So in this case we ask the operation to stop and keep the state that owns
// it around until we get its outcome. It is up to the operation to arrange
// for a point at which it can safely stop.
//
// @@ The sign-in is disposable as far as the machine is concerned but can
//    leave a Steam session behind. The runtime will need to arrange for the
//    disposal of such a session, including one whose sign-in succeeds just
//    as we abandon it.
//
export type operation_class = "disposable" | "mutating";

// The identity of an operation started by the machine.
//
// We allocate these from a counter in the machine's state. In particular,
// starting another operation of the same kind does not give it the identity
// of the previous one. We need to be able to tell whose result we are
// looking at if the previous operation is still winding down by the time
// we start the next one.
//
// We encode the operation's class in the type of its id so that the
// machinery for abandoning a disposable operation cannot accidentally be
// used with a mutating one.
//
// Note that there is only a number at runtime. The brand and the class are
// properties of the TypeScript type.
//
export type op_id<c extends operation_class = operation_class> =
  number & {readonly brand: "op_id"; readonly class: c};

// Make an operation id from the counter in the machine's state. The caller
// supplies the class of the operation it is about to start (for example,
// make_op_id<"mutating"> (n)).
//
export function
make_op_id<c extends operation_class> (n: number): op_id<c>
{
  // There is nothing to allocate here. By the time we get here the machine
  // has already selected the value of its counter and it is responsible
  // for advancing it before allocating another id.
  //
  // We can consequently get away with just branding the number. Checking
  // the number here would tell us very little since what makes it a valid
  // id is its relationship to the other ids allocated by the machine.
  //
  // Note that the class is supplied by the caller. We have no way of
  // establishing from n which class of operation it is going to identify.
  //
  // @@ The counter must stay in the range of integers that can be represented
  //    exactly as a number. Presumably we will never get anywhere near the
  //    end of that range during the lifetime of Xi.
  //
  return n as op_id<c>;
}

// The failure synthesized by the runtime if an operation's promise rejects.
//
// An operation is expected to have dealt with the failures that can occur
// in the course of doing its work by the time it returns its outcome. So
// getting here means that something escaped the operation's handling of
// failures, presumably a bug.
//
// We still need to deliver an outcome to the machine in this case. In
// particular, we don't want a state waiting indefinitely for a mutating
// operation whose promise has already rejected.
//
// The details of the exception belong in the log. From the machine's point
// of view all we know at this stage is that the operation failed internally.
//
// Note that this failure tells us nothing about how far the operation got.
// We cannot assume that an operation which failed in this way has left the
// installation in the state it found it in.
//
export interface internal_failure
{
  readonly kind: "internal";
}

// The final outcome of an operation.
//
// Note that there is a distinction between asking an operation to stop and
// getting a cancelled outcome from it. By the time the cancellation request
// reaches the operation, it may already be past the point where it can stop
// without completing its work. In this case we may still get a done outcome.
//
// Getting cancelled means the operation has stopped at the point described
// by its contract, and the machine can proceed on that basis. For a download,
// for example, this may mean that we have some of the installation on disk
// and can pick up from where we left off later.
//
// If something goes wrong in the course of arranging for cancellation,
// then we need to know about it. Such an operation returns failed since
// it could not establish the conditions under which it returns cancelled.
//
export type outcome<value, failure> =
  | {readonly kind: "done"; readonly value: value}
  | {readonly kind: "cancelled"}
  | {readonly kind: "failed"; readonly failure: failure | internal_failure};

// The signature of an operation as seen by the runtime.
//
// The operation gets all the state it needs to do its work in x (together
// with the services supplied to its implementation). There is no need for
// it to consult the machine as it goes, and in fact the machine may have
// moved on to another state by then.
//
// The abort signal is how the runtime asks the operation to stop. Just
// receiving the signal does not relieve the operation of its obligations
// with respect to the outcome (see above).
//
// The report function is for information we would like to have before the
// operation finishes. The runtime knows which operation is making the
// report and can associate its id with the progress before delivering it
// to the machine. The operation does not need to know its id for this
// purpose.
//
// Expected failures are returned as part of the outcome. Any exception
// that makes it all the way out of the operation will be dealt with by the
// runtime as an internal failure.
//
export type operation<input, value, progress, failure> = (
  x:      input,
  sig:    AbortSignal,
  report: (p: progress) => void
) => Promise<outcome<value, failure>>;

// The IW4x part of the installation as resolved at a particular point in
// time.
//
// We resolve the channel to a set of builds before presenting the
// installation to the user. From that point on we work with these builds
// so that what we install is the same thing we resolved, irrespective of
// what gets published to the channel in the meantime.
//
// Note that this matters across invocations of Xi. If we get interrupted
// halfway through installing a build and the channel moves on before we
// start again, we must still be able to finish the installation we started.
//
// The hold, if present, records the client release the user selected from
// the channel's history. We keep this information in the target since
// knowing which build was installed is insufficient to tell whether the
// user intended to stay at that release.
//
// The version is the release name we present to the user. It comes from
// the client component at the point we resolve the target.
//
// Note that a promotion may give an existing build another version, so
// obtaining the build's manifest later may give us a different version
// from the one we recorded here.
//
export interface target
{
  readonly channel: channel;
  readonly hold:    history_entry | null;
  readonly builds:  readonly target_build[];
  readonly version: string;
}

// The build of a component selected for a target.
//
// The identity of the build is relative to the component it belongs to.
// With these two values we can obtain the build's manifest without having
// to consult any of the channel documents again.
//
export interface target_build
{
  readonly component: component_name;
  readonly build:     build_id;
}

// The Steam equivalent of a target_build, with the size of the depot
// included for the purposes of planning the installation.
//
// In particular, we record which manifest of the depot we are going to
// install. Resolving the current manifest again when resuming the download
// could give us a different set of files from the one we already have
// partially on disk.
//
// Steam represents the manifest's gid as an unsigned 64-bit integer. We
// keep its decimal representation here since there are values in this
// range that cannot be represented exactly as a JavaScript number.
//
// The size is the size of the depot's files in bytes.
//
export interface depot_plan
{
  readonly depot:    number;
  readonly manifest: string;
  readonly size:     number;
}

// The description of the installation that we have committed to the
// installation record.
//
// There are two parts to the state of an installation in progress. We need
// to know what we are trying to get to (target) and, if there was already
// an installation there, what we started with (installed).
//
// Consider an update from build A to build B. Once we commit the intention
// to update, target describes B but we still need the information about A
// to carry out the update. In particular, we may need it to determine which
// of the files belonging to A are no longer part of the installation.
//
// For an initial installation there is no preceding target and installed
// is null. Once we have finished installing, installed describes the
// target we have successfully installed.
//
// The depot plans are kept here for much the same reason as the resolved
// IW4x target (see depot_plan above). We want to be able to resume an
// installation using the same manifests we started with.
//
// Note that this record describes the installation as far as we know it
// to have progressed. Its presence on disk is no proof that the files it
// describes are still there. Someone could have removed the directory
// since the last time we ran.
//
// We keep the retry time here since Steam's rate limit does not go away
// just by restarting Xi. If Steam did not give us a time at which we can
// try again, we have no such value to record.
//
export interface installation
{
  readonly root:        string;
  readonly target:      target;
  readonly depots:      readonly depot_plan[];
  readonly phase:       "installing" | "installed";
  readonly retry_at_ms: number | null;
  readonly installed:   target | null;
  readonly shortcuts:   installation_shortcuts;
}

// The user's choice of shortcuts, together with enough information to
// tell whether we still need to act on that choice.
//
// Making the shortcuts involves changes outside the installation's own
// directory. We may have committed the user's choice to the record by
// the time something prevents us from making all the shortcuts.
//
// Keeping pending in the record gives us a way to finish this work the
// next time we get a chance to do so.
//
// Note that pending being false only tells us that we finished applying
// the choice at some point. It is quite possible for the user to have
// removed one of the shortcuts since then.
//
export interface installation_shortcuts
{
  readonly wanted:  shortcut_choice;
  readonly pending: boolean;
}

// The persistent record of Xi's installation.
//
// An installation being null is a perfectly valid state of the record.
// For example, we can get here after removing an installation. This is
// distinct from never having had a record in the first place.
//
// Note that the version here is the version of the record's representation
// on disk. It has nothing to do with the release of Xi that wrote it or
// the release of IW4x it describes.
//
export interface record
{
  readonly version:      2;
  readonly installation: installation | null;
}

// What we can establish about the installation record when opening the
// store.
//
// A missing record is an ordinary situation for a new installation of
// Xi. Finding a record written in a format newer than the one we know
// about is a different situation. We must leave it alone since there
// may be an installation that we simply don't know how to describe.
//
// If we find a damaged record, we keep it at the path returned in kept.
// Apart from being useful for figuring out what went wrong, the record
// may still contain information that would be useful in recovering the
// installation manually.
//
export type load_status =
  | {readonly kind: "missing"}
  | {readonly kind: "loaded"; readonly record: record}
  | {readonly kind: "newer"}
  | {readonly kind: "damaged"; readonly kept: string};

// What we found out about Xi's persistent state during startup.
//
// We include just the account from the saved Steam credentials. This is
// enough for the machine to offer to sign in using the saved credentials
// without having to hold the token in the state from this point until the
// user actually decides to use it.
//
// The operation that signs in using the token will obtain it from the
// credential store when it needs it.
//
// The journal flag tells us whether there is a commit that we still need
// to finish. It is quite possible to load an otherwise valid record and
// find that we were interrupted in the course of applying a change to
// the installation.
//
export interface load_value
{
  readonly record:  load_status;
  readonly token:   {readonly account: string} | null;
  readonly journal: boolean;
}

// The identity of a Steam session.
//
// We use the id of the sign-in operation for this since each sign-in
// creates a session and the machine already has a unique id for it.
//
// One useful property of doing it this way is that we have an identity
// for the session before the sign-in has finished. We need this to
// associate the Steam Guard challenge that we may receive in the course
// of signing in with the sign-in that is waiting for it.
//
// Note that the lifetime of the session may extend well past the lifetime
// of the operation whose id we are using.
//
export type session_id = op_id<"disposable">;

// What the machine supplies to the sign-in operation.
//
// In the password case the credentials have come from the user and we
// already have them. In the token case the operation will obtain the
// credentials from the credential store.
//
// In particular, the absence of an account in the token case is
// intentional. The store supplies the account to which the token belongs
// together with the token itself.
//
export type sign_in_input =
  | {readonly kind:     "password";
     readonly account:  string;
     readonly password: secret}
  | {readonly kind: "token"}
  | {readonly kind: "qr"};

// What the machine needs to know about a successful sign-in.
//
// The session itself is already identified by the operation's id (see
// session_id). There is no need to return another reference to it.
//
// We get the account from the sign-in so that the machine has the account
// we actually signed in with. This is particularly useful in the token
// case where the machine did not supply the account in the first place.
//
export interface sign_in_value
{
  readonly account: string;
}

// What we found out in the course of establishing whether we can install
// the game using this Steam account.
//
// Getting not_owned means we have established that the account does not
// have the required ownership. There is little point in treating this as
// a failed operation since finding this out was part of its job.
//
// For an account that owns the game we go on to establish which depots
// we need and which manifests of those depots we are going to install.
// We return the size of the resulting plan in bytes so that the machine
// can account for the Steam part of the installation when offering the
// user a location.
//
// Steam may prevent us from obtaining the information we need at this
// point by rate limiting the account. In this case the machine needs
// to retain enough information to let the user try again later.
//
// A null retry time means we don't know when Steam will let us proceed.
//
export type plan_value =
  | {readonly kind: "not_owned"}
  | {readonly kind:   "owned";
     readonly depots: readonly depot_plan[];
     readonly size:   number}
  | {readonly kind: "rate_limited"; readonly retry_at_ms: number | null};

// The user's choice of release, prior to resolving it to a target.
//
// With no hold we resolve the build currently selected by the channel.
// If there is a hold then the choice of client build has already been
// made by the user and we must account for that when resolving the
// target.
//
// Note that we still need to do the resolution in the latter case to
// establish what the complete IW4x installation consists of.
//
export interface resolve_input
{
  readonly channel: channel;
  readonly hold:    history_entry | null;
}

// The result of resolving the user's choice of release.
//
// Keep the size together with the target we obtained it from. The machine
// uses the two to establish what it is going to install and whether there
// is room for it at the locations it is about to offer.
//
// We don't want to have to consult the channel again to establish the
// size since by that time it may describe another build.
//
export interface resolve_value
{
  readonly target: target;
  readonly size:   number;
}

// A location at which the platform can potentially accommodate an
// installation.
//
// The mount identifies the volume as we found it on the system and the
// root is where we would actually put the installation on that volume.
// The two are usually different since we want to give the installation
// a directory of its own at a location appropriate for the platform.
//
// Note that the amount of free space is what we found at the time of
// doing the survey. By the time the user selects this location, something
// else may have used some of the space.
//
// The drive has no id at this point. The machine allocates one when it
// constructs the set of locations it is going to offer to the user.
//
export interface found_drive
{
  readonly label:     string;
  readonly mount:     string;
  readonly root:      string;
  readonly free_size: number;
}

// What we need to know about the system before offering the user a
// location for the installation.
//
// Since we are going to ask about shortcuts shortly afterwards, we find
// out at the same time whether there is a Steam installation in which
// we could make the Steam shortcuts.
//
// Note that having Steam installed locally has no bearing on whether
// the account used by Xi owns the game.
//
export interface survey_value
{
  readonly drives: readonly found_drive[];
  readonly steam:  steam_installation;
}

// What we found when checking the shortcuts for an existing installation.
//
// The installation record tells us which shortcuts the user wants. It
// cannot tell us whether those shortcuts are still present on the system,
// which is what we are interested in here.
//
// The machine only needs to know whether there is something missing at
// this point. If the user asks us to restore the shortcuts, we can apply
// the choice from the installation record again.
//
// We check whether Steam is still installed since that may have changed
// since we last looked, too.
//
export interface find_missing_value
{
  readonly missing: "none" | "some";
  readonly steam:   steam_installation;
}

// Everything the download operation needs from the machine.
//
// The installation has already been resolved and committed to the record
// by the time we get here. In particular, the download does not get to
// choose a different build of a component or a newer manifest of a depot.
//
// We refer to the Steam session through which the depots are to be
// downloaded. The session is kept by the Steam service so there is no
// need to give the download the credentials used to establish it.
//
export interface download_input
{
  readonly installation: installation;
  readonly session:      session_id;
}

// Progress of a download operation in terms of its current phase.
//
// Both amounts are in bytes and are relative to the phase. So, for
// example, once we are done downloading the Steam depots and move on to
// downloading IW4x, we start reporting progress against a different total.
// It is up to the recipient to account for the progress of the preceding
// phase if it wants to present the two as a single download.
//
// @@ We should probably count the bytes that we find already in place
//    and usable as part of done. Consider resuming a download that was
//    almost complete: presumably we want to show the user that there is
//    very little left to download, with the progress picking up roughly
//    where we left off.
//
// Note that we distinguish between downloading IW4x as part of putting
// together an installation of a particular release (iw4x) and bringing
// an existing installation up to a newer release of its channel (update).
// Much of the work involved is the same, but we want to tell the user
// which of the two we are doing (see verify_result below).
//
export type download_progress =
  | {readonly step:  "fetching";
     readonly phase: "depots" | "iw4x" | "update";
     readonly done:  number;
     readonly total: number}
  | {readonly step:  "finishing";
     readonly phase: "iw4x" | "update";
     readonly total: number};

// The result of checking an installation at startup.
//
// We can usually deal with an incomplete installation as part of the check
// itself. In particular, if some of the IW4x files are missing, we can fetch
// them without involving the user and return an installation that is ready
// to use (verified).
//
// Note that we do the check before signing in to Steam. So if we find that
// we are missing some of the game's files, there is only so much we can do
// here. We commit the installation back to the installing state and return
// it to the state machine (steam), which can then go through the motions
// of signing in to Steam and completing the installation.
//
// In this case we return the name of the account for which we have a saved
// token, if any. This is how the state machine knows whether it can attempt
// to sign in on its own or needs to ask the user to do so.
//
export type verify_result =
  | {readonly kind: "verified"; readonly installation: installation}
  | {readonly kind:         "steam";
     readonly installation: installation;
     readonly account:      string | null};

// The situations in which the download operation can return normally to
// the machine.
//
// Once the download finishes, we return the resulting installation since
// the work may have involved committing changes to its record. The
// machine can then proceed with the installation as it exists at this
// point.
//
// There are a couple of situations in which the download cannot proceed
// but we know what the machine can do about it. Steam may have rate
// limited us, in which case we can let the user try again later. We
// may run out of space, in which case we can tell the user how much
// more room we need at the affected location.
//
// Note that either of these can happen after we have downloaded a
// substantial part of the installation. The operation must leave the
// installation in a state from which we can resume before returning
// such a result.
//
// The outer outcome (see operation above) still accounts for cancellation
// and for failures from which we cannot proceed in this way.
//
export type download_value =
  | {readonly kind: "done"; readonly installation: installation}
  | {readonly kind: "rate_limited"; readonly retry_at_ms: number | null}
  | {readonly kind:          "no_space";
     readonly location:      string;
     readonly free_size:     number;
     readonly required_size: number};

// The runtime's source of time.
//
// We go through this interface so that the time on which the machine's
// decisions are based comes from the same source as the time at which
// the runtime delivers its timer events.
//
// It is particularly useful to be able to substitute another clock in
// the tests. We can arrange for a retry time to arrive without having
// to wait that long for it on the system clock.
//
export interface clock
{
  // The current time in milliseconds since the Unix epoch.
  //
  now_ms (): number;

  // Arrange to call f once at the specified time and return a function
  // with which the runtime can cancel the call.
  //
  // The runtime needs to be able to cancel a timer when the state for
  // which it was set ceases to be interested in it. Consider the user
  // leaving a page on which we are waiting for a retry time to arrive.
  //
  // @@ We should specify what happens if at_ms is already in the past.
  //    In particular, the runtime should probably be able to assume
  //    that f won't be called before at() returns the cancellation
  //    function.
  //
  at (at_ms: number, f: () => void): () => void;
}

// The values we allow as fields of a log record.
//
// The idea is to have the caller say what happened in a short lowercase
// fragment and supply the values relevant to that occurrence separately.
// This way we can recognize occurrences of the same event irrespective
// of the particular values involved.
//
// Keep the fields simple so that the caller has to decide which parts
// of an object belong in the log. We don't want logging an object to
// implicitly log everything that happens to be reachable through it.
//
// Note that the caller is still responsible for what goes into these
// fields. A string can contain a password just as easily as it can
// contain the name of an operation.
//
export type log_value = string | number | boolean | null;

export type log_fields = Readonly<Record<string, log_value>>;

export interface logger
{
  debug (what: string, fields?: log_fields): void;

  info (what: string, fields?: log_fields): void;

  warn (what: string, fields?: log_fields): void;

  // Pass the error as it came from the failing call so that we have a
  // common place in which to decide what information about an error
  // makes it into the log.
  //
  // In particular, we only extract the properties of the error that
  // the logger knows about. There may be other properties attached to
  // an error from a third-party library that contain information we
  // have no business logging (the request that failed, for example).
  //
  // @@ Restricting the properties we extract does not quite solve the
  //    problem. There is nothing preventing a library from including
  //    part of a request in the error's message, which may then make
  //    it into the stack as well. We will need to account for this in
  //    the logger's implementation.
  //
  error (what: string, e: unknown, fields?: log_fields): void;
}

// The result of attempting to load the installation record from the
// store.
//
// We distinguish the states of the record that we know how to deal
// with (see load_status) from a failure to establish what state the
// record is in.
//
// For example, not having permission to open the record does not tell
// us whether it is valid or damaged. We must report the failure to
// open it without drawing any conclusions about its contents.
//
export type store_load =
  | load_status
  | {readonly kind: "failed"; readonly error: unknown};

// The result of a change to one of the persistent stores.
//
// We keep the underlying error here so that the operation making the
// change can log what actually went wrong. It is the operation that
// knows what we were trying to accomplish at the time, and so it is
// in a position to assign a failure code meaningful in that context.
//
export type commit_result =
  | {readonly kind: "done"}
  | {readonly kind: "failed"; readonly error: unknown};

// The store of the installation record (state.json).
//
// We serialize commits in the order in which they are requested. This
// way a later commit cannot get overtaken by an earlier one that happened
// to take longer to complete.
//
// Note that each commit is atomic with respect to the record. If we
// get interrupted in the course of writing it, the next invocation of
// Xi must be able to read a complete record.
//
// A successful commit means the new record has been made durable. There
// may be another part of the installation procedure which relies on the
// record being there by the time it starts making changes of its own.
//
// @@ We should document what the caller can assume about the record
//    after a failed commit. In particular, a failure to establish the
//    durability of a replacement that has already taken place is
//    possible.
//
export interface store
{
  load (): Promise<store_load>;

  commit (r: record): Promise<commit_result>;
}

// What the credential store needs in order to keep a Steam token on
// disk without keeping it in plain text.
//
// The composition root supplies an implementation using Electron's
// safeStorage. We keep that detail out of the credential store so it
// can deal with the representation and lifetime of the credentials
// without having to know about Electron.
//
// Note that safeStorage being present does not necessarily mean we have
// a suitable means of storing a secret on this system. On Linux, for
// example, the basic_text backend does not give us the protection we
// expect from the credential store.
//
export interface encryptor
{
  // Return whether we can encrypt credentials using a suitable secret
  // store on this system.
  //
  available (): Promise<boolean>;

  // Encrypt the supplied text for storage on disk.
  //
  // The caller is expected to have established that encryption is available
  // (see available() above). Note that this does not guarantee that the
  // encryption will succeed since the secret store may have become
  // inaccessible in the meantime.
  //
  // Reject if the text cannot be encrypted. It is up to the credential
  // store to deal with this as a failure to save the credentials.
  //
  encrypt (text: string): Promise<Uint8Array>;

  // Recover the text from the encrypted data.
  //
  // Note that having been able to encrypt the data at some point does
  // not guarantee that we can decrypt it now. The user may have removed
  // or replaced the keyring that held the key we used, for example.
  //
  // Reject if we cannot decrypt the data. The credential store will
  // deal with this in the context of loading the saved credentials.
  //
  decrypt (data: Uint8Array): Promise<string>;
}

// What the credential store found when asked for the saved credentials.
//
// There is a distinction between having no saved credentials and being
// unable to obtain credentials that we have previously saved. In the
// latter case there is something we may need to report to the user or
// account for in the log.
//
// The account and token belong together. In particular, the caller must
// not take the token from here and use it with an account obtained from
// some other source.
//
export type credentials_load =
  | {readonly kind: "none"}
  | {readonly kind: "saved"; readonly account: string; readonly token: secret}
  | {readonly kind: "failed"; readonly error: unknown};

// The persistent copy of the Steam credentials.
//
// Note that these are separate from the installation record. Most of the
// operations that need the installation record have no reason to have
// access to the user's credentials.
//
// There is at most one saved account from the point of view of the
// caller. Saving credentials replaces what was previously saved, which
// may have belonged to another account.
//
export interface credential_store
{
  load (): Promise<credentials_load>;

  save (account: string, token: secret): Promise<commit_result>;

  remove (): Promise<commit_result>;
}

// Failures that can occur in the course of obtaining something from
// the IW4x CDN.
//
// We do some of the classification here since it is the CDN service
// that knows whether it could complete the request and whether what it
// got back conforms to the content format.
//
// The operation has a bit more context. For example, failing to obtain
// a channel's history may be something we can live with at a particular
// point, whereas failing to obtain the manifest of a build we have
// committed to installing is something we have to deal with.
//
// In the network case the service has already made whatever retry
// attempts it is going to make for this request.
//
// In the invalid case we obtained a document but could not decode it
// according to the content format. In the corrupt case we obtained an
// object whose contents do not agree with its identity.
//
export type cdn_error =
  | {readonly kind: "aborted"}
  | {readonly kind: "network"; readonly cause: unknown}
  | {readonly kind: "status"; readonly status: number}
  | {readonly kind: "invalid"; readonly what: string}
  | {readonly kind: "corrupt"};

export type cdn_result<value> =
  | {readonly kind: "done"; readonly value: value}
  | {readonly kind: "failed"; readonly error: cdn_error};

// Access to the documents and objects published on the IW4x CDN (see
// the content format).
//
// The service establishes that what it returns conforms to the format
// of the document we asked for. Establishing that the documents we
// obtained describe a coherent installation is the job of the operation
// that selects them.
//
// In particular, a number of requests made in the course of resolving
// a target do not necessarily observe the same state of the CDN.
//
export interface cdn
{
  // Obtain the index of components available from the CDN.
  //
  index (sig: AbortSignal): Promise<cdn_result<content_index>>;

  // Obtain either the manifest currently published for a channel or
  // the manifest of a particular build of the component.
  //
  // We need the former in the course of resolving the user's choice of
  // release. Once we have established which build we are going to
  // install, we can use its id to obtain the latter.
  //
  // Note that the channel's copy of the manifest may have been given
  // another version in the course of promoting the build. The manifest
  // of the build itself retains the version it was published with.
  //
  manifest (
    c:   component_name,
    at:  channel | build_id,
    sig: AbortSignal
  ): Promise<cdn_result<manifest>>;

  // Obtain the history of the component in the specified channel.
  //
  // The entries describe the builds that were selected for the channel
  // at various points in time. The version associated with an entry is
  // the version the build had in the channel at that point.
  //
  history (
    c:   component_name,
    ch:  channel,
    sig: AbortSignal
  ): Promise<cdn_result<history>>;

  // Download the object identified by digest into the file at path.
  //
  // The caller supplies the expected size from the manifest. We have
  // enough information here to establish whether we got the object we
  // asked for without having to involve the caller in checking it.
  //
  // The file is only retained if we have obtained the complete object
  // and established that it agrees with its digest. A failed request
  // must not leave a partial object where a later invocation could
  // mistake it for an object we have already downloaded.
  //
  // We report the number of bytes written to the file so far so that
  // the caller can account for this object in the progress through the
  // installation.
  //
  // Note that receiving a report accounting for all the bytes of the
  // object does not mean we have finished verifying it.
  //
  // @@ If we fail to remove the partial file, we need to make sure
  //    subsequent use of the staging area cannot mistake it for a
  //    verified object.
  //
  object (
    digest: sha256_digest,
    size:   number,
    path:   string,
    sig:    AbortSignal,
    report: (bytes: number) => void
  ): Promise<cdn_result<null>>;
}

// What we found at a path in the installation's directory tree.
//
// For an ordinary file we include the information the installation
// engine may be able to use in deciding whether the file needs to be
// examined further.
//
// Note that having the expected size and modification time is no proof
// that the file has the expected contents. The engine decides under
// what circumstances it is prepared to rely on this information.
//
// There may be things in the directory tree which are neither ordinary
// files nor directories. We report a symbolic link with its target and
// the rest as other, subject to the tree's rules concerning links.
//
export type tree_entry =
  | {readonly kind: "none"}
  | {readonly kind:       "file";
     readonly size:       number;
     readonly mtime_ms:   number;
     readonly executable: boolean | null}
  | {readonly kind: "directory"}
  | {readonly kind: "link"; readonly target: string}
  | {readonly kind: "other"};

// Failures encountered in the installation's directory tree.
//
// We make the distinction here since the tree service is in a position
// to establish why we cannot get to a path.
//
// If we encounter a link then proceeding through it could take the
// operation outside the installation. The tree must refuse to do so,
// irrespective of what the link happens to point to at the time.
//
// We may find that part of a path at which we expect a directory is
// occupied by something else. In this case the tree reports the path
// that prevents us from proceeding so that the operation can account
// for it.
//
// For other failures we retain the underlying error and its code, if
// available, so that the operation can classify the failure in the
// context of what it was doing.
//
export type tree_error =
  | {readonly kind: "link"; readonly path: string}
  | {readonly kind: "blocked"; readonly path: string}
  | {readonly kind:  "io";
     readonly code:  string | null;
     readonly cause: unknown};

export type tree_result<value> =
  | {readonly kind: "done"; readonly value: value}
  | {readonly kind: "failed"; readonly error: tree_error};

// The names of the files in the part of the installation that Xi uses
// to keep track of its work (the .xi directory).
//
// The depot journal belongs to the Steam part of the installation. The
// content and commit files belong to the IW4x installation engine. We
// keep the depot manifests here as well since they may be needed to
// resume the installation without having to obtain them from Steam
// again.
//
// Note that we keep a manifest under a name that includes its gid. We
// may have obtained another manifest for the same depot since the last
// time we worked with it.
//
// @@ The template literal type here is for the convenience of the
//    caller. It does not constrain the strings substituted into it to
//    decimal integers, so the tree implementation must still establish
//    that the resulting name is a valid path within .xi.
//
export type state_name =
  | "journal.json"
  | "content.json"
  | "commit.json"
  | `manifests/${string}_${string}.json`;

// A file open for access at specified offsets.
//
// The Steam downloader works in terms of chunks of a file and the chunks
// need not arrive in the order in which they occur in the file. We
// need to be able to put a chunk where the manifest says it belongs
// without having to have written everything before it first.
//
// We need much the same facility for reading the file when resuming a
// download. Given the offset and size of a chunk from the manifest, we
// can examine that part of the file to see whether we already have it.
//
// Keeping the file open allows the service to retain the underlying
// file handle for the duration of this work.
//
export interface tree_file
{
  // Read size bytes starting at offset. If the end of the file is
  // reached, return what we managed to read.
  //
  // In particular, getting fewer bytes than requested is not by itself
  // an I/O failure. When checking the contents of a partially downloaded
  // file, this may simply mean that the chunk we were looking for has
  // yet to be written.
  //
  read (offset: number, size: number): Promise<tree_result<Uint8Array>>;

  // Write the supplied bytes starting at offset.
  //
  // A successful result means the whole buffer has been written. The
  // caller should not need to deal with the partial writes that may
  // occur in the underlying file system API.
  //
  // @@ We will need to establish at what point the writes are durable
  //    for the purposes of committing the depot journal.
  //
  write (offset: number, data: Uint8Array): Promise<tree_result<null>>;

  // Release the file handle. The caller is responsible for doing this
  // even if the work it opened the file for did not complete.
  //
  close (): Promise<tree_result<null>>;
}

// Access to an installation's files within its root (see services/tree.ts).
//
// The root is established when constructing the tree. The paths given
// to its methods identify things relative to that root.
//
// One of the reasons for having all this functionality here is that we
// don't want each operation that works on the installation to have to
// implement the rules for accessing its files safely.
//
// In particular, no access through a path supplied to the tree may follow
// a link. We may be dealing with an installation whose directory was
// modified since the last time we ran and we cannot assume the directory
// structure we established then is still in place.
//
// @@ We will need to account for changes to the directory tree occurring
//    between checking a path and using it. Checking for links on the
//    way to a file is insufficient if a directory can be replaced with
//    a link before we actually open the file.
//
export interface tree
{
  readonly root: string;

  // Find out what is currently at the path.
  //
  // The absence of the entry is a valid result since this is often
  // precisely what the caller is trying to establish. Failures to
  // establish its presence must still be reported as failures.
  //
  stat (p: file_path | directory_path): Promise<tree_result<tree_entry>>;

  // Calculate the digest of the file at p, returning null if there is
  // no such file.
  //
  // This distinction is useful to the installation engine since it may
  // be examining a path at which it intends to put an object. A missing
  // file simply means we have yet to put anything there.
  //
  // A failure to read an existing file does not tell us that the file
  // is missing and must be reported separately.
  //
  hash (p: file_path): Promise<tree_result<sha256_digest | null>>;

  // Open the file for access at offsets, creating the directories
  // leading up to it if necessary, and bring it to the specified size.
  //
  // We may already have some of the chunks of the file from a previous
  // download attempt. We want to retain as much of its existing contents
  // as fits in the resulting file so that the downloader has a chance
  // to establish which chunks it still needs.
  //
  // Note that setting the size of a file does not establish that we have
  // any of its contents. The caller still needs to check the individual
  // chunks against the depot manifest.
  //
  open (p: file_path, size: number): Promise<tree_result<tree_file>>;

  // Return the path at which we stage the object identified by digest,
  // creating the staging directory if necessary.
  //
  // The CDN service downloads the object into this file and verifies
  // its contents before the installation engine puts it in its intended
  // location in the installation.
  //
  // We use a native path here since the file will be opened by the CDN
  // service, which does not have access to the tree's relative path
  // representation.
  //
  // Note that obtaining the path does not establish that there is a
  // verified object at it.
  //
  staging (digest: sha256_digest): Promise<tree_result<string>>;

  // Put the staged object at the specified location in the installation,
  // with the requested executability.
  //
  // By the time we get here the caller has established which object
  // belongs at this path and that the staged object is usable.
  //
  // Note that the executability is a property of the file described by
  // the manifest. There is nothing in the contents of an object that
  // tells us whether a particular file made from it should be executable.
  //
  // @@ We should specify whether placing an object consumes the staged
  //    copy. There may be several files in the manifest referring to
  //    the same object.
  //
  place (
    digest:     sha256_digest,
    to:         file_path,
    executable: boolean
  ): Promise<tree_result<null>>;

  // Make a file from the contents of another file already present in
  // the installation.
  //
  // We may already have the object we need in the form of a file at
  // another path. If the caller has established this, there is little
  // point in obtaining another copy of the object from the CDN.
  //
  // The executability of the resulting file is supplied separately since
  // the two files may have different requirements in this respect.
  //
  copy (
    from:       file_path,
    to:         file_path,
    executable: boolean
  ): Promise<tree_result<null>>;

  set_mode (p: file_path, executable: boolean): Promise<tree_result<null>>;

  // Move a file within the installation.
  //
  // The installation engine may have established that a file which
  // used to belong at one path now belongs at another. It is responsible
  // for working out the order in which such moves can be performed
  // without losing a file that is still needed.
  //
  // @@ The replacement semantics at to need to be specified here,
  //    particularly for the case where a move was interrupted and we
  //    are trying to recover it.
  //
  move (from: file_path, to: file_path): Promise<tree_result<null>>;

  link (p: file_path, target: link_target): Promise<tree_result<null>>;

  remove_link (p: file_path): Promise<tree_result<boolean>>;

  // Remove the file at p, returning whether there was a file to remove.
  //
  // We may be repeating part of the removal of a previous installation
  // after being interrupted. In this case finding that the file is
  // already gone is quite normal.
  //
  // Finding a directory at this path must not result in the directory
  // and its contents being removed.
  //
  remove_file (p: file_path): Promise<tree_result<boolean>>;

  // Remove an empty directory, returning whether we removed it.
  //
  // Having removed the files we know about from a previous installation,
  // we may want to tidy up the directories that contained them. There
  // could still be something in one of these directories which does not
  // belong to the installation as we know it.
  //
  // This operation is limited to removing an empty directory.
  //
  // @@ We should specify whether finding a non-empty directory gives
  //    us false or a failure.
  //
  remove_directory (p: directory_path): Promise<tree_result<boolean>>;

  // Read a file from the installation's private state directory,
  // returning null if it is absent.
  //
  // The tree deals with accessing the file. Decoding its contents and
  // establishing what they tell us about the installation is left to
  // the caller.
  //
  read_state (n: state_name): Promise<tree_result<string | null>>;

  // Write a file in the installation's private state directory.
  //
  // Note that some of these files are used to establish how far we got
  // if interrupted in the course of making changes to the installation.
  // We need to be quite precise about when the contents can be relied
  // upon to be on disk.
  //
  // @@ Specify the atomicity and durability guarantees here once we have
  //    settled on the commit protocol used by the installation engine.
  //
  write_state (n: state_name, text: string): Promise<tree_result<null>>;

  // Remove a file belonging to the installation's private state.
  //
  // In particular, removing a journal after completing the work it
  // describes is part of the commit protocol. The caller must have
  // established that it no longer needs the information in the journal
  // to recover the installation.
  //
  remove_state (n: state_name): Promise<tree_result<null>>;

  // Discard the objects in the staging area.
  //
  // We may have accumulated objects in the course of an installation
  // attempt which are no longer needed. It is up to the caller to
  // establish that nothing still in progress depends on these files.
  //
  clear_staging (): Promise<tree_result<null>>;

  // Remove the installation in its entirety, including the root.
  //
  // This is the operation we use when the user has authorized the
  // removal of the installation itself. Note that the scope of the
  // removal includes files that we may know nothing about.
  //
  // The caller must have established that root is the directory
  // belonging to the installation which the user authorized us to
  // remove.
  //
  // The tree's rules concerning links apply here as well. In particular,
  // removing the installation must never remove the contents of a
  // directory outside it by following a link encountered in the course
  // of the removal.
  //
  remove_all (): Promise<tree_result<null>>;
}

// The part of the user's choice of shortcuts that the desktop shortcut
// service is concerned with.
//
// The Steam shortcuts are dealt with separately since making a shortcut
// in Steam involves changing the Steam library and has a different
// procedure associated with it.
//
export interface shortcut_places
{
  readonly desktop: boolean;
  readonly menu:    boolean;
}

// The shortcuts managed by Xi on the desktop and in the application's
// menu (see services/shortcuts.ts).
//
// We leave the classification of file system failures to the operation
// using this service. For example, the operation changing the user's
// choice of shortcuts may need to account for the failure differently
// from the operation removing the installation.
//
// The service throws the underlying error in these cases.
//
export interface desktop_shortcuts
{
  // Make the shortcuts at the requested places for the installation at
  // root.
  //
  // The caller may be applying a choice of shortcuts that was only
  // partially applied on a previous invocation. We should be able to
  // make the same shortcuts again and bring the ones that are already
  // there up to date with the supplied installation.
  //
  // Note that the operation may be dealing with an installation at a
  // different location from the one for which the shortcuts were
  // previously made.
  //
  make (root: string, p: shortcut_places): Promise<void>;

  // Remove Xi's shortcuts from the specified places.
  //
  // We may have already removed some of them in the course of a
  // previous attempt at applying the user's choice. Having nothing to
  // remove at one of the places is a valid situation.
  //
  remove (p: shortcut_places): Promise<void>;

  // Return true if any of the shortcuts expected at the specified
  // places is missing.
  //
  // This is for the benefit of the machine when it checks the current
  // installation. The check must leave the user's shortcuts as it
  // found them. It is up to the machine to decide whether we are going
  // to restore the missing ones.
  //
  missing (p: shortcut_places): Promise<boolean>;
}

// The outcome of attempting to change the Steam library.
//
// We need Steam to stop using the files we are going to change before
// we can proceed with the change. If we cannot get it to stop, then the
// operation has a situation that it can explain to the user and let
// them do something about.
//
// File system failures are still reported by throwing the underlying
// error.
//
export type library_result =
  | {readonly kind: "done"}
  | {readonly kind: "steam_running"}
  | {readonly kind: "access_refused"};

// Access to the non-Steam game shortcuts for the clients in the local
// Steam installation (see services/steam-library.ts).
//
// There may be more than one account which has used Steam on the
// system. We manage the shortcuts in each of the accounts' lists so
// that their presence does not depend on which account was last used
// to sign in to Steam.
//
// Note that the account used by Xi to establish ownership of the game
// need not be one of these accounts. The service deals with the local
// Steam installation independently of Xi's sign-in session.
//
// Since Steam can have its own copy of a shortcut list in memory, we
// need it to exit before modifying the files containing these lists.
//
export interface steam_library
{
  // Make the entries for the installation at root.
  //
  // The list may already contain entries made by Xi, possibly for an
  // installation at another location. We bring those entries up to
  // date so that applying the same choice again does not result in
  // another set of shortcuts appearing in the library.
  //
  // We must leave the user's other library entries alone.
  //
  add (root: string): Promise<library_result>;

  // Remove the entries managed by Xi from the accounts' lists.
  //
  // Note that we do not need the installation to still exist at this
  // point. We may be finishing its removal after the installation's
  // directory has already been removed.
  //
  remove (root: string): Promise<library_result>;

  // Return true if one of the lists we know how to examine is missing
  // an entry for a client.
  //
  // Note that being unable to interpret a particular list gives us
  // no information about the presence of the shortcuts in that list.
  //
  // @@ We should settle what we return if there are no lists we can
  //    examine. In this case false would mean we found no missing
  //    entries in the lists we examined, which may be taken by the
  //    caller to mean that all the shortcuts are present.
  //
  missing (): Promise<boolean>;
}

// The credentials with which to establish a Steam session.
//
// By this point the sign-in operation has established where to get the
// credentials from. In particular, if it is signing in using a saved
// token, it has obtained both the token and its account from the
// credential store.
//
// So from the point of view of the Steam service there is no need to
// know anything about how the credentials were obtained.
//
export type steam_sign_in =
  | {readonly kind:     "password";
     readonly account:  string;
     readonly password: secret}
  | {readonly kind:    "token";
     readonly account: string;
     readonly token:   secret}
  | {readonly kind: "qr"};

export type qr_report =
  | {readonly kind: "challenge"; readonly url: string}
  | {readonly kind: "scanned"};

// Failures we can distinguish in the course of communicating with
// Steam through an established session.
//
// If Steam gives us an EResult then we retain its value since there
// are decisions the operation may be able to make based on it.
//
// The service can establish that the contents of a chunk disagree with
// what we asked Steam for. We report this as corrupt so that the caller
// does not have to try to deduce what went wrong from an exception
// thrown by the library.
//
// For failures we don't know how to classify at this level, we retain
// the underlying error for the caller.
//
export type steam_error =
  | {readonly kind: "timeout"}
  | {readonly kind: "corrupt"}
  | {readonly kind: "eresult"; readonly eresult: number}
  | {readonly kind: "other"; readonly cause: unknown};

// The result of a request made through a Steam session.
//
// Note that cancelling one of these requests does not by itself say
// anything about whether the operation making the request has stopped.
// The operation may still have local work to finish before it can
// return its own cancelled outcome to the machine.
//
export type steam_result<value> =
  | {readonly kind: "done"; readonly value: value}
  | {readonly kind: "failed"; readonly error: steam_error}
  | {readonly kind: "cancelled"};

// What Steam has told us about the account's ownership of applications
// and depots.
//
// The information we obtain from Steam is expressed largely in terms
// of the packages for which the account has licenses. For the purposes
// of planning an installation, we are interested in what ownership
// of these packages entitles the account to.
//
// We expose this information in the form of queries so that the planning
// operation can concern itself with the requirements of the game. In
// particular, it needn't have any knowledge of how steam-user represents
// the account's licenses or how the contents of the corresponding
// packages are obtained.
//
// There is an important distinction between having established that the
// account does not own something and having been unable to obtain the
// ownership information in the first place. By the time we have an
// instance of steam_ownership, we expect to have successfully obtained
// sufficient information from Steam to make these determinations.
//
// If, for example, the connection to Steam was lost in the course of
// obtaining this information, the operation responsible for constructing
// steam_ownership must deal with this as a failure of the query.
//
export interface steam_ownership
{
  // Application ownership is what we are primarily interested in when
  // establishing whether the account owns MW2 or one of its DLCs.
  //
  owns_app (id: number): boolean;

  // Having established ownership of an application, we may still need
  // to know which of the depots associated with it are available to
  // the account. This is of particular interest to us in the case of
  // the language-specific depots, of which we need to select one when
  // constructing an installation of MW2.
  //
  owns_depot (id: number): boolean;

  // Make the underlying license information available for diagnostics.
  //
  // In particular, should the ownership determination above produce
  // a surprising result for a particular account, we would quite like
  // to know what Steam actually reported about the account's licenses
  // without having to reproduce the circumstances under which the
  // determination was made.
  //
  licenses (): readonly steam_license[];
}

// A license held by the account together with what we managed to
// establish about the contents of the corresponding Steam package.
//
// We retain some of the information from the license that isn't
// immediately useful to the planning operation. There may, for example,
// be some peculiarity in the way Steam issues licenses for regional
// editions of MW2 that we will only become aware of once someone tries
// to install the game using such an account.
//
export interface steam_license
{
  readonly package:   number;
  readonly flags:     number;
  readonly territory: number;
  readonly country:   string;

  // Note that knowing that the account holds a license for a package
  // and knowing what the package contains are two separate things.
  //
  // It is possible to have obtained the license from Steam without
  // having obtained the corresponding package information. We represent
  // the latter as null so that we can distinguish such a case from one
  // where we have established that the package contains no applications
  // or depots, respectively.
  //
  readonly apps:      readonly number[] | null;
  readonly depots:    readonly number[] | null;
}

// The current credentials of an established Steam session.
//
// Note that the token may have changed since we signed in. Steam can
// give us a new token in the course of establishing and using the
// session, and we want to be able to obtain the most recent one when
// saving the credentials.
//
export interface steam_credentials
{
  readonly account: string;
  readonly token:   secret;
}

// The result of establishing a Steam session.
//
// We have a separate result for the sign-in since we are interested
// in the failures that can occur in the course of establishing the
// session from the user's point of view. For example, an incorrect
// password is something the machine can let the user correct.
//
// The account returned on success is the account associated with the
// established session.
//
export type steam_sign_in_result =
  | {readonly kind: "done"; readonly account: string}
  | {readonly kind: "failed"; readonly failure: sign_in_failure}
  | {readonly kind: "cancelled"};

// The events Steam can give us outside the completion of a request.
//
// In particular, we may receive a Steam Guard challenge in the course
// of signing in. We need to be able to get this information to the
// machine without completing the sign-in operation since that operation
// is still waiting for the answer to the challenge.
//
// A session may receive a new token at a point at which the operation
// that signed in has already finished.
//
// We include the identity of the session in each event so that the
// runtime can associate it with the right sign-in. There may still be
// an event on its way to us from a session the machine has ceased to
// be interested in.
//
export interface steam_events
{
  // Report a challenge that the session is waiting to have answered.
  //
  // If Steam rejected a previously submitted code then we include this
  // information so that the machine can explain why it is asking the
  // user for a code again.
  //
  guard (ss: session_id, c: steam_guard_challenge, wrong_code: boolean): void;

  // Report that Steam has given the session a token.
  //
  // Note that receiving a token does not establish that the machine
  // wants us to retain it persistently. That decision still belongs
  // to the machinery responsible for saving the credentials.
  //
  token (ss: session_id, token: secret): void;

  qr (ss: session_id, r: qr_report): void;
}

// The Steam functionality used by Xi (see services/steam.ts).
//
// We keep the sessions in the service so that the operations can refer
// to them without having to deal with the lifetime of the underlying
// Steam client objects.
//
// A session is identified by the id of the sign-in which created it.
// The id is known to the machine before the sign-in starts and remains
// the identity of the session for as long as the service keeps it.
//
// Note that the lifetime of a request made through a session is quite
// independent of the lifetime of the session. Cancelling a request for
// a manifest, for example, need not result in signing out of Steam.
//
export interface steam
{
  // Establish a session with the supplied identity and credentials.
  //
  // The sign-in may involve getting the user to answer a challenge
  // from Steam. In this case we report the challenge through the
  // events interface and continue waiting for the answer supplied
  // through submit_code().
  //
  // Note that we only complete the sign-in once we know its outcome.
  // A challenge is part of the work of establishing the session and
  // does not by itself constitute an outcome.
  //
  // @@ We should specify the lifetime of the session if the sign-in
  //    fails or is cancelled. Presumably the service can dispose of
  //    the failed session itself.
  //
  sign_in (
    ss:  session_id,
    x:   steam_sign_in,
    sig: AbortSignal
  ): Promise<steam_sign_in_result>;

  // Supply the answer to the challenge the session is currently
  // waiting for.
  //
  // The answer is passed to the pending sign-in. If Steam asks for
  // another code, then the service will report another challenge.
  //
  // @@ We need to settle what happens if the session has ceased to
  //    exist or is no longer waiting for a code by the time this call
  //    reaches the service.
  //
  submit_code (ss: session_id, code: secret): void;

  // Return the account associated with the session together with the
  // most recent token we have for it.
  //
  // For a session established using a token we have one from the
  // outset. Steam may give us another one later, in which case this
  // function returns that one.
  //
  // Return null if the session no longer exists or if we have yet to
  // obtain a token for it.
  //
  // This is useful when dealing with the persistence of credentials.
  // By the time we come to save them, the token we received earlier
  // in an event may no longer be the one we want to save.
  //
  current (ss: session_id): steam_credentials | null;

  // Obtain the account's ownership information.
  //
  // Signing in and receiving the account's licenses need not happen
  // at the same point in time. If we have not yet received the latter,
  // then we have to wait for Steam to provide them before we can give
  // the caller a meaningful answer.
  //
  // Note that a session that doesn't exist is a contract violation
  // here and in the subsequent requests made through a session. It is
  // up to the machine and the runtime to keep the session around for
  // the duration of the operations that depend on it.
  //
  ownership (
    ss:  session_id,
    sig: AbortSignal
  ): Promise<steam_result<steam_ownership>>;

  // Obtain the specified manifest of the depot on the public branch.
  //
  // Note that the caller supplies the gid of the manifest. We are
  // interested in the manifest we selected for the installation, which
  // may no longer be the one currently published for the depot.
  //
  // The result is the manifest as interpreted by steam-user, with the
  // file names decrypted. We leave the caller to establish whether
  // the manifest conforms to what the installation engine expects.
  //
  // In particular, being able to decrypt a file name does not establish
  // that it is a name we can safely use in the installation's directory
  // tree.
  //
  manifest (
    ss:    session_id,
    app:   number,
    depot: number,
    gid:   string,
    sig:   AbortSignal
  ): Promise<steam_result<unknown>>;

  // Obtain the chunk identified by sha from the specified depot.
  //
  // We take care of decrypting and decompressing the chunk here, and
  // establish that we got the chunk we asked for before returning it.
  // If we find that it is corrupt, then the caller gets a corrupt
  // failure (see steam_error above).
  //
  // The caller gets the contents of the chunk in the form in which
  // they belong in the file. It knows from the manifest where in the
  // file the chunk belongs and is responsible for putting it there.
  //
  // Note that obtaining a chunk successfully tells us nothing about
  // whether it has subsequently made it into the file on disk.
  //
  chunk (
    ss:    session_id,
    app:   number,
    depot: number,
    sha:   string,
    sig:   AbortSignal
  ): Promise<steam_result<Uint8Array>>;

  // Dispose of the session identified by ss, if it still exists.
  //
  // In particular, we must be able to ask for the disposal of a
  // session associated with a sign-in that we have abandoned without
  // having to establish how far the sign-in got first.
  //
  // Having disposed of the session, the service must not let further
  // activity associated with that session affect another session.
  //
  // @@ We should specify how pending requests through the session
  //    complete when it is disconnected. They must not be left waiting
  //    for a response from a Steam client that we have disposed of.
  //
  disconnect (ss: session_id): void;
}
