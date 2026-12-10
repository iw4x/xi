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
  resolve_value,
  session_id,
  sign_in_value,
  survey_value,
} from "./contract";

// Everything that can happen to the machine (the design's section 3.7).
//

// An intent as the machine gets it: decoded, with the password and the
// Steam Guard code wrapped in secret.
//
export type secured_intent =
  | Exclude<intent, {readonly kind: "sign_in" | "submit_code"}>
  | {readonly kind:     "sign_in";
     readonly account:  string;
     readonly password: secret}
  | {readonly kind: "submit_code"; readonly code: secret};

// The outcome of each operation, typed for that operation.
//
export interface outcome_map
{
  readonly load:                outcome<load_value, failure>;
  readonly sign_in:             outcome<sign_in_value, sign_in_failure>;
  readonly plan:                outcome<plan_value, failure>;
  readonly resolve:             outcome<resolve_value, failure>;
  readonly survey:              outcome<survey_value, failure>;
  readonly commit_installation: outcome<null, failure>;
  readonly download:            outcome<download_value, failure>;
  readonly finish:              outcome<installation, failure>;
  readonly recover:             outcome<installation, failure>;
  readonly verify:              outcome<installation, failure>;
  readonly update:              outcome<installation, failure>;
  readonly change_shortcuts:    outcome<installation, failure>;
  readonly remove:              outcome<null, failure>;
  readonly fetch_history:       outcome<history, failure>;
  readonly find_missing:        outcome<find_missing_value, failure>;
  readonly abandon_session:     outcome<null, failure>;
  readonly disconnect:          outcome<null, failure>;
  readonly install_xi:          outcome<null, failure>;
  readonly hand_over:           outcome<null, failure>;
  readonly launch:              outcome<null, failure>;
}

// An outcome with the operation it is of. It is spelled as an index into a
// mapped type so that code generic in the operation's name can get its
// outcome type (outcome_map[n]) from a result of that operation.
//
export type result_of<n extends keyof outcome_map> = {
  readonly operation: n;
  readonly outcome:   outcome_map[n];
};

export type result = {
  readonly [n in keyof outcome_map]: result_of<n>
}[keyof outcome_map];

export type event =
  | {readonly kind:       "intent";
     readonly generation: generation;
     readonly intent:     secured_intent}
  | {readonly kind: "outcome"; readonly op: op_id; readonly result: result}
  | {readonly kind:     "progress";
     readonly op:       op_id;
     readonly progress: download_progress}
  | {readonly kind:       "guard";
     readonly op:         session_id;
     readonly challenge:  steam_guard_challenge;
     readonly wrong_code: boolean}
  | {readonly kind: "token"; readonly op: session_id; readonly token: secret}
  | {readonly kind: "tick"; readonly at_ms: number}
  | {readonly kind: "close"}
  | {readonly kind: "second_instance"; readonly client: client | null};
