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

// What the machine asks the runtime to do (the design's section 3.7). An
// effect is a description, and the runtime carries the effects of a step
// out in order.
//

// An operation to start, by name, with its input. The name decides the
// operation's class, which the id given with it must have (see start).
//
export type request =
  | {readonly operation: "load"}
  | {readonly operation: "sign_in"; readonly input: sign_in_input}
  | {readonly operation: "plan"; readonly session: session_id}
  | {readonly operation: "resolve"; readonly input: resolve_input}
  | {readonly operation: "survey"}
  | {readonly operation: "commit_installation";
     readonly record:    record;
     readonly session:   session_id}
  | {readonly operation: "download"; readonly input: download_input}
  | {readonly operation: "finish"; readonly installation: installation}
  | {readonly operation: "recover"; readonly installation: installation}
  | {readonly operation: "verify"; readonly installation: installation}
  | {readonly operation:    "update";
     readonly installation: installation;
     readonly to:           resolve_input}
  | {readonly operation:    "change_shortcuts";
     readonly installation: installation;
     readonly choice:       shortcut_choice}
  | {readonly operation:    "remove";
     readonly installation: installation;
     readonly settings:     boolean}
  | {readonly operation: "fetch_history"; readonly channel: channel}
  | {readonly operation: "find_missing"; readonly choice: shortcut_choice}
  | {readonly operation: "abandon_session"; readonly session: session_id}
  | {readonly operation: "disconnect"; readonly session: session_id}
  | {readonly operation: "install_xi"}
  | {readonly operation: "hand_over"}
  | {readonly operation:    "launch";
     readonly installation: installation;
     readonly client:       client};

export type operation_name = request["operation"];

// The class of each operation (the design's section 3.7).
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

export type effect =
  | {readonly kind: "start"; readonly op: op_id; readonly request: request}
  | {readonly kind: "cancel"; readonly op: op_id}
  | {readonly kind: "abandon"; readonly op: op_id<"disposable">}
  | {readonly kind: "submit_code";
     readonly op:   session_id;
     readonly code: secret}
  | {readonly kind:    "save_token";
     readonly session: session_id;
     readonly token:   secret}
  | {readonly kind: "schedule"; readonly at_ms: number}
  | {readonly kind: "focus"}
  | {readonly kind: "quit"};
