import type {
  build_id,
  component_name,
  content_index,
  directory_path,
  file_path,
  history,
  history_entry,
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
} from "../../shared/view";

// What the core and the operations agree on: an operation's identity, its
// signature, and its outcome. The operations and the services import this
// module as types only, so nothing here can depend on the rest of the core.
//

// Whether stopping an operation half way can leave the world changed. A
// disposable operation (planning, resolving a target, listing drives,
// fetching histories) changes nothing that matters, so the machine may
// abandon it. A mutating one (the installation, the record, the Steam
// library, Steam itself, Xi's own files) can only be asked to cancel, and
// its state keeps owning it until its outcome arrives.
//
export type operation_class = "disposable" | "mutating";

// The id of a started operation, which the machine allocates from a counter
// in its state. The class is part of the id's type, so an effect that only
// applies to disposable operations (abandoning one) can't be given a
// mutating one.
//
export type op_id<c extends operation_class = operation_class> =
  number & {readonly brand: "op_id"; readonly class: c};

// Return the id of the operation of class c (make_op_id<"mutating"> (n))
// that the machine starts with the n-th value of its counter.
//
export function
make_op_id<c extends operation_class> (n: number): op_id<c>
{
  // The counter only grows, so the number is a fresh id, and the class is
  // the one the caller names (see op_id).
  //
  return n as op_id<c>;
}

// The failure the runtime reports for an operation whose promise rejected,
// which is a bug in the operation and never an expected failure.
//
export interface internal_failure
{
  readonly kind: "internal";
}

// What an operation ends with. Cancelled means that it stopped at the
// recoverable point it documents. An error while stopping is a failure,
// never a cancellation.
//
export type outcome<value, failure> =
  | {readonly kind: "done"; readonly value: value}
  | {readonly kind: "cancelled"}
  | {readonly kind: "failed"; readonly failure: failure | internal_failure};

// An operation: its input, the signal by which it is asked to cancel, and
// the function through which it reports progress. Its expected failures are
// values in its outcome, never exceptions.
//
export type operation<input, value, progress, failure> = (
  x:      input,
  sig:    AbortSignal,
  report: (p: progress) => void
) => Promise<outcome<value, failure>>;

// The installation target (see the design's section 5): what is installed,
// resolved from a channel once and never changed after. A hold is the
// client release the user went back to.
//
export interface target
{
  readonly channel: channel;
  readonly hold:    history_entry | null;
  readonly builds:  readonly target_build[];
  readonly version: string;
}

export interface target_build
{
  readonly component: component_name;
  readonly build:     build_id;
}

// A depot to install from Steam, pinned to its manifest: the manifest's
// gid, a 64-bit number, as its decimal string, and the size of its files.
//
export interface depot_plan
{
  readonly depot:    number;
  readonly manifest: string;
  readonly size:     number;
}

// The installation the user authorized, as the record keeps it.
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

// The shortcuts the user wants, and whether they are still to be made.
//
export interface installation_shortcuts
{
  readonly wanted:  shortcut_choice;
  readonly pending: boolean;
}

export interface record
{
  readonly version:      2;
  readonly installation: installation | null;
}

// What the store found, the account of the saved token, if any (the token
// itself stays in the credential store), and whether the installation has
// a commit to finish.
//
export type load_status =
  | {readonly kind: "missing"}
  | {readonly kind: "loaded"; readonly record: record}
  | {readonly kind: "newer"}
  | {readonly kind: "damaged"; readonly kept: string};

export interface load_value
{
  readonly record:  load_status;
  readonly token:   {readonly account: string} | null;
  readonly journal: boolean;
}

// A Steam session, which is identified by the id of the sign-in that
// created it.
//
export type session_id = op_id<"disposable">;

export type sign_in_input =
  | {readonly kind:     "password";
     readonly account:  string;
     readonly password: secret}
  | {readonly kind: "token"};

export interface sign_in_value
{
  readonly account: string;
}

export type plan_value =
  | {readonly kind: "not_owned"}
  | {readonly kind:   "owned";
     readonly depots: readonly depot_plan[];
     readonly size:   number}
  | {readonly kind: "rate_limited"; readonly retry_at_ms: number | null};

export interface resolve_input
{
  readonly channel: channel;
  readonly hold:    history_entry | null;
}

export interface resolve_value
{
  readonly target: target;
  readonly size:   number;
}

// A drive as the system reports it, with the directory Xi would install in
// there (the platform decides that path). The machine gives each drive its
// id when it offers it.
//
export interface found_drive
{
  readonly label:     string;
  readonly mount:     string;
  readonly root:      string;
  readonly free_size: number;
}

// What the survey of the system finds: the drives, and whether Steam is
// installed, which the Steam shortcuts need.
//
export interface survey_value
{
  readonly drives:          readonly found_drive[];
  readonly steam_installed: boolean;
}

export interface find_missing_value
{
  readonly missing:         "none" | "some";
  readonly steam_installed: boolean;
}

export interface download_input
{
  readonly installation: installation;
  readonly session:      session_id;
}

export interface download_progress
{
  readonly phase: "depots" | "iw4x";
  readonly done:  number;
  readonly total: number;
}

export type download_value =
  | {readonly kind: "done"; readonly installation: installation}
  | {readonly kind: "rate_limited"; readonly retry_at_ms: number | null}
  | {readonly kind:          "no_space";
     readonly location:      string;
     readonly free_size:     number;
     readonly required_size: number};

// The time, and a timer, as the runtime gets them.
//
export interface clock
{
  now_ms (): number;

  // Call f once at the time given, and return a function that cancels it.
  //
  at (at_ms: number, f: () => void): () => void;
}

// Structured logging. A record is a lowercase fragment saying what
// happened, with the details as fields. An error is passed as it is, and
// the logger serializes only the fields it allows (name, message, code,
// errno, eresult, stack), so that one that carries credentials can't leak
// them.
//
export type log_value = string | number | boolean | null;

export type log_fields = Readonly<Record<string, log_value>>;

export interface logger
{
  debug (what: string, fields?: log_fields): void;
  info (what: string, fields?: log_fields): void;
  warn (what: string, fields?: log_fields): void;
  error (what: string, e: unknown, fields?: log_fields): void;
}

// The installation record's store (state.json). Commits are applied in
// call order, one at a time, and each is atomic and durable. Failures are
// values, with the error as it came, for the log: the operation that uses
// the store gives a failure its code.
//
export type store_load =
  | load_status
  | {readonly kind: "failed"; readonly error: unknown};

export type commit_result =
  | {readonly kind: "done"}
  | {readonly kind: "failed"; readonly error: unknown};

export interface store
{
  load (): Promise<store_load>;
  commit (r: record): Promise<commit_result>;
}

// The encryption of the saved token, which the composition root implements
// with Electron's safeStorage. It isn't available without a real secret
// store (safeStorage's basic_text backend on Linux is none).
//
export interface encryptor
{
  available (): Promise<boolean>;
  encrypt (text: string): Promise<Uint8Array>;

  // Reject if the data can't be decrypted (the keyring changed, say).
  //
  decrypt (data: Uint8Array): Promise<string>;
}

// The saved Steam refresh token and the account it belongs to.
//
export type credentials_load =
  | {readonly kind: "none"}
  | {readonly kind: "saved"; readonly account: string; readonly token: secret}
  | {readonly kind: "failed"; readonly error: unknown};

export interface credential_store
{
  load (): Promise<credentials_load>;
  save (account: string, token: secret): Promise<commit_result>;
  remove (): Promise<commit_result>;
}

// The IW4x CDN (see the content format). An error says what went wrong in
// the terms an operation classifies: the request was aborted, the network
// failed (after the retries), the server answered a status that won't
// pass, a document doesn't decode, and an object isn't its digest.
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

export interface cdn
{
  index (sig: AbortSignal): Promise<cdn_result<content_index>>;

  // The manifest of a channel's build, and of a build.
  //
  manifest (
    c:   component_name,
    at:  channel | build_id,
    sig: AbortSignal
  ): Promise<cdn_result<manifest>>;

  history (
    c:   component_name,
    ch:  channel,
    sig: AbortSignal
  ): Promise<cdn_result<history>>;

  // Download the object to the file at path, reporting the bytes written
  // so far. The file is removed unless the object is whole and verified.
  //
  object (
    digest: sha256_digest,
    size:   number,
    path:   string,
    sig:    AbortSignal,
    report: (bytes: number) => void
  ): Promise<cdn_result<null>>;
}

// An installation's files, under its root (see services/tree.ts). A path
// never goes through a link: one on the way fails the call with "link",
// and a file where a directory is needed with "blocked".
//
export type tree_entry =
  | {readonly kind: "none"}
  | {readonly kind: "file"; readonly size: number; readonly mtime_ms: number}
  | {readonly kind: "directory"}
  | {readonly kind: "other"};

export type tree_error =
  | {readonly kind: "link"; readonly path: string}
  | {readonly kind: "blocked"; readonly path: string}
  | {readonly kind:  "io";
     readonly code:  string | null;
     readonly cause: unknown};

export type tree_result<value> =
  | {readonly kind: "done"; readonly value: value}
  | {readonly kind: "failed"; readonly error: tree_error};

// The installation's own state, in its .xi directory: the depot journal,
// the IW4x engine's two files, and the depot manifests Xi keeps, by depot
// and gid.
//
export type state_name =
  | "journal.json"
  | "content.json"
  | "commit.json"
  | `manifests/${string}_${string}.json`;

// A file open for writes at offsets, which the depot download fills chunk
// by chunk, and for reads at offsets, with which it checks the chunks a
// file already has. A read gives fewer bytes at the end of the file.
//
export interface tree_file
{
  read (offset: number, size: number): Promise<tree_result<Uint8Array>>;
  write (offset: number, data: Uint8Array): Promise<tree_result<null>>;
  close (): Promise<tree_result<null>>;
}

export interface tree
{
  readonly root: string;

  stat (p: file_path | directory_path): Promise<tree_result<tree_entry>>;

  // The file's digest, null when there is none.
  //
  hash (p: file_path): Promise<tree_result<sha256_digest | null>>;

  // Open the file, creating it and its directories, at this size, keeping
  // what it has.
  //
  open (p: file_path, size: number): Promise<tree_result<tree_file>>;

  // Return the path where the object is staged, creating the staging
  // directory.
  //
  staging (digest: sha256_digest): Promise<tree_result<string>>;

  place (
    digest:     sha256_digest,
    to:         file_path,
    executable: boolean
  ): Promise<tree_result<null>>;

  copy (
    from:       file_path,
    to:         file_path,
    executable: boolean
  ): Promise<tree_result<null>>;

  move (from: file_path, to: file_path): Promise<tree_result<null>>;

  // Return whether there was a file, and an empty directory, to remove.
  //
  remove_file (p: file_path): Promise<tree_result<boolean>>;
  remove_directory (p: directory_path): Promise<tree_result<boolean>>;

  read_state (n: state_name): Promise<tree_result<string | null>>;
  write_state (n: state_name, text: string): Promise<tree_result<null>>;
  remove_state (n: state_name): Promise<tree_result<null>>;
  clear_staging (): Promise<tree_result<null>>;

  // Remove the whole installation, its root included.
  //
  remove_all (): Promise<tree_result<null>>;
}

// The places of the desktop and menu shortcuts that the user wants.
//
export interface shortcut_places
{
  readonly desktop: boolean;
  readonly menu:    boolean;
}

// The desktop and menu shortcuts (see services/shortcuts.ts). Each call
// throws the file system's error, which the operation classifies.
//
export interface desktop_shortcuts
{
  // Make the shortcuts in the places, for the installation at root.
  //
  make (root: string, p: shortcut_places): Promise<void>;

  remove (p: shortcut_places): Promise<void>;

  // Return true if a shortcut in one of the places isn't there.
  //
  missing (p: shortcut_places): Promise<boolean>;
}

// The Steam library's entries for the clients (see services/steam-library.ts),
// in every account's list. A change of the lists needs Steam to exit first,
// and a Steam that doesn't is a result of its own. File system errors are
// thrown, which the operation classifies.
//
export type library_result =
  | {readonly kind: "done"}
  | {readonly kind: "steam_running"};

export interface steam_library
{
  // Add the entries, and correct ours, for the installation at root.
  //
  add (root: string): Promise<library_result>;

  remove (): Promise<library_result>;

  // Return true if a list that we understand lacks a client's entry.
  //
  missing (): Promise<boolean>;
}

// Steam (see services/steam.ts): one session per sign-in, known by the
// sign-in's id, which the operations use to reach it. What Steam asks and
// gives along the way (a Steam Guard challenge, a renewed token) goes to
// the runtime as events.
//
export type steam_sign_in =
  | {readonly kind:     "password";
     readonly account:  string;
     readonly password: secret}
  | {readonly kind:    "token";
     readonly account: string;
     readonly token:   secret};

// What a call through a session ends with: its value, Steam's error (an
// EResult, a depot chunk that fails its check, and anything else it
// throws), a timeout, and a cancellation.
//
export type steam_error =
  | {readonly kind: "timeout"}
  | {readonly kind: "corrupt"}
  | {readonly kind: "eresult"; readonly eresult: number}
  | {readonly kind: "other"; readonly cause: unknown};

export type steam_result<value> =
  | {readonly kind: "done"; readonly value: value}
  | {readonly kind: "failed"; readonly error: steam_error}
  | {readonly kind: "cancelled"};

// What the account has, from its licenses.
//
export interface steam_ownership
{
  owns_app (id: number): boolean;
  owns_depot (id: number): boolean;
}

export interface steam_credentials
{
  readonly account: string;
  readonly token:   secret;
}

export type steam_sign_in_result =
  | {readonly kind: "done"; readonly account: string}
  | {readonly kind: "failed"; readonly failure: sign_in_failure}
  | {readonly kind: "cancelled"};

export interface steam_events
{
  guard (ss: session_id, c: steam_guard_challenge, wrong_code: boolean): void;
  token (ss: session_id, token: secret): void;
}

export interface steam
{
  sign_in (
    ss:  session_id,
    x:   steam_sign_in,
    sig: AbortSignal
  ): Promise<steam_sign_in_result>;

  submit_code (ss: session_id, code: secret): void;

  // Return the session's account and its latest token (the one it signed in
  // with, then each one Steam renews), and null if there is no session or
  // no token yet.
  //
  current (ss: session_id): steam_credentials | null;

  // Return what the account has, once Steam has told the session. A
  // session that doesn't exist is a contract violation, here and below.
  //
  ownership (
    ss:  session_id,
    sig: AbortSignal
  ): Promise<steam_result<steam_ownership>>;

  // Return the apps' appinfo, by app id, as steam-user parses it.
  //
  app_info (
    ss:   session_id,
    apps: readonly number[],
    sig:  AbortSignal
  ): Promise<steam_result<ReadonlyMap<number, unknown>>>;

  // Return the depot's manifest on the public branch, as steam-user parses
  // it, its file names decrypted.
  //
  manifest (
    ss:    session_id,
    app:   number,
    depot: number,
    gid:   string,
    sig:   AbortSignal
  ): Promise<steam_result<unknown>>;

  // Return the depot's chunk, decrypted, decompressed and checked.
  //
  chunk (
    ss:    session_id,
    app:   number,
    depot: number,
    sha:   string,
    sig:   AbortSignal
  ): Promise<steam_result<Uint8Array>>;

  // End the session, if there is one.
  //
  disconnect (ss: session_id): void;
}
