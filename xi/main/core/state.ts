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

// The machine's state: the counters that every step shares and the phase,
// which is one variant per state of the design's section 6, holding exactly
// what is meaningful in it. Nothing here is ever a secret (the password, the
// Steam Guard code and the token only pass through events and effects).
//

// The counters only grow, so an operation id, a generation and a choice id
// are never reused in a run.
//
export interface counters
{
  readonly next_op:     number;
  readonly generation:  generation;
  readonly next_choice: number;
}

export interface state
{
  readonly counters: counters;
  readonly phase:    phase;
}

// A signed-in account, through the session of its sign-in.
//
export interface signed_in
{
  readonly session: session_id;
  readonly account: string;
}

// Signed in, with MW2's depots planned.
//
export interface planned extends signed_in
{
  readonly depots:     readonly depot_plan[];
  readonly depot_size: number;
}

// A drive as the machine offers it, with the id the renderer refers to it
// by, the directory Xi would install in, and whether it has enough space
// for the installation.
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

// A release of the installed channel as the machine offers it to hold.
//
export interface offered_release
{
  readonly id:    release_id;
  readonly entry: history_entry;
}

// How a download gets its Steam access back: the session it had, the saved
// token, and none (the user signs in again).
//
export type steam_access =
  | {readonly kind: "session"; readonly session: session_id}
  | {readonly kind: "token"; readonly account: string}
  | {readonly kind: "none"};

// What to do again when the user asks to retry a failure (the design's
// section 6.2). It is a value, never a closure, and never holds a secret.
//
export type retry =
  | ({readonly kind: "plan"} & signed_in)
  | ({readonly kind: "resolve"; readonly channel: channel} & planned)
  | {readonly kind:    "abandon_session";
     readonly session: session_id;
     readonly account: string}
  | ({readonly kind:         "commit_installation";
      readonly installation: installation} & planned)
  | {readonly kind:         "download";
     readonly installation: installation;
     readonly access:       steam_access}
  | {readonly kind: "finish"; readonly installation: installation}
  | {readonly kind: "recover"; readonly installation: installation}
  | {readonly kind: "verify"; readonly installation: installation}
  | {readonly kind:         "update";
     readonly installation: installation;
     readonly to:           resolve_input}
  | {readonly kind:         "change_shortcuts";
     readonly installation: installation;
     readonly choice:       shortcut_choice}
  | {readonly kind:         "remove";
     readonly installation: installation;
     readonly settings:     boolean};

// The release history of the installed channel, as the ready view shows it.
//
export type history_state =
  | {readonly kind: "loading"; readonly op: op_id<"disposable">}
  | {readonly kind: "failed"; readonly failure: failure}
  | {readonly kind:     "loaded";
     readonly releases: readonly offered_release[]};

// Whether the shortcuts the user chose are all there, and the check that
// is looking, if one is.
//
export interface missing_state
{
  readonly status: "unknown" | "none" | "some";
  readonly op:     op_id<"disposable"> | null;
}

// What the ready phase and the operations started from it share. The
// installed release has its id from when we entered ready, and an offered
// release of the same build gets that id too.
//
export interface ready_fields
{
  readonly installation:    installation;
  readonly installed:       release_id;
  readonly history:         history_state;
  readonly missing:         missing_state;
  readonly steam_installed: boolean;
}

export type phase =
  // Starting and recovering at start.
  //
  | {readonly kind: "starting"; readonly op: op_id<"disposable">}
  | {readonly kind: "unreadable"; readonly failure: failure}
  | {readonly kind: "unsupported"}
  | {readonly kind:  "damaged";
     readonly kept:  string;
     readonly saved: string | null}
  | {readonly kind:         "recovering";
     readonly op:           op_id<"mutating">;
     readonly installation: installation}
  | {readonly kind:         "verifying";
     readonly op:           op_id<"mutating">;
     readonly installation: installation}

  // Installing Xi itself (Linux, from an AppImage).
  //
  | {readonly kind: "install_xi"; readonly destination: string}
  | {readonly kind: "installing_xi"; readonly op: op_id<"mutating">}
  | {readonly kind: "handing_over"; readonly op: op_id<"mutating">}
  | {readonly kind: "handover_failed"; readonly failure: failure}

  // Signing in. An installation being resumed without a saved token goes
  // through the same forms, and resume holds it.
  //
  //
  // Welcome knows the saved token's account, if any, and then begins by
  // signing in with the token.
  //
  | {readonly kind: "welcome"; readonly saved: string | null}
  | {readonly kind:             "sign_in";
     readonly account:          string | null;
     readonly previous_failure: sign_in_failure | null;
     readonly resume:           installation | null}
  | {readonly kind:    "signing_in";
     readonly op:      session_id;
     readonly account: string;
     readonly resume:  installation | null}
  | {readonly kind:       "steam_guard";
     readonly op:         session_id;
     readonly account:    string;
     readonly challenge:  steam_guard_challenge;
     readonly wrong_code: boolean;
     readonly resume:     installation | null}
  | {readonly kind:         "restoring";
     readonly op:           session_id;
     readonly account:      string;
     readonly installation: installation}

  // The onboarding questions.
  //
  | ({readonly kind: "checking_ownership";
      readonly op:   op_id<"disposable">} & signed_in)
  | {readonly kind:    "no_game";
     readonly session: session_id;
     readonly account: string;
     readonly op:      op_id<"mutating"> | null}
  | ({readonly kind:     "channel";
      readonly selected: channel | null} & planned)
  | ({readonly kind:     "resolving";
      readonly channel:  channel;
      readonly resolve:  op_id<"disposable"> | null;
      readonly survey:   op_id<"disposable"> | null;
      readonly resolved: resolve_value | null;
      readonly surveyed: survey_value | null;
      readonly mount:    string | null} & planned)
  | ({readonly kind:            "location";
      readonly channel:         channel;
      readonly resolved:        resolve_value;
      readonly steam_installed: boolean;
      readonly drives:          readonly offered_drive[];
      readonly required_size:   number;
      readonly selected:        drive_id | null} & planned)
  | ({readonly kind:            "shortcuts";
      readonly channel:         channel;
      readonly resolved:        resolve_value;
      readonly steam_installed: boolean;
      readonly drive:           offered_drive;
      readonly choice:          shortcut_choice} & planned)
  | ({readonly kind:         "committing";
      readonly op:           op_id<"mutating">;
      readonly installation: installation} & planned)

  // Installing.
  //
  | {readonly kind:         "downloading";
     readonly op:           op_id<"mutating">;
     readonly session:      session_id;
     readonly installation: installation;
     readonly progress:     download_progress | null}
  | {readonly kind:         "pausing";
     readonly op:           op_id<"mutating">;
     readonly session:      session_id;
     readonly installation: installation;
     readonly progress:     download_progress | null}
  | {readonly kind:         "paused";
     readonly session:      session_id;
     readonly installation: installation;
     readonly progress:     download_progress | null}
  | {readonly kind:         "finishing";
     readonly op:           op_id<"mutating">;
     readonly installation: installation}

  // Failures with a recovery of their own, and the rest.
  //
  | {readonly kind:            "rate_limited";
     readonly retry:           retry;
     readonly retry_at_ms:     number | null;
     readonly retry_available: boolean}
  | {readonly kind:          "no_space";
     readonly retry:         retry;
     readonly location:      string;
     readonly free_size:     number;
     readonly required_size: number}
  | {readonly kind:    "failed";
     readonly failure: failure;
     readonly retry:   retry}

  // Installed.
  //
  | ({readonly kind: "ready"} & ready_fields)
  | ({readonly kind:     "updating";
      readonly op:       op_id<"mutating">;
      readonly to:       resolve_input;
      readonly progress: download_progress | null} & ready_fields)
  | ({readonly kind:   "changing_shortcuts";
      readonly op:     op_id<"mutating">;
      readonly choice: shortcut_choice} & ready_fields)
  | ({readonly kind:     "removing";
      readonly op:       op_id<"mutating">;
      readonly settings: boolean} & ready_fields)

  // Closing, waiting for every live operation to end, and then for the
  // disconnection of the download's session, if there was a download.
  //
  | {readonly kind:       "closing";
     readonly live:       readonly op_id[];
     readonly disconnect: session_id | null};
