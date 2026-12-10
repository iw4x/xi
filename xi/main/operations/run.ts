import {
  make_commit_installation,
} from "./commit-installation";

import {
  make_download,
} from "./download";

import {
  make_fetch_history,
} from "./fetch-history";

import {
  make_hand_over,
  make_install_xi,
} from "./install-xi";

import {
  make_launch,
} from "./launch";

import {
  make_load,
} from "./load";

import {
  make_plan,
} from "./plan";

import {
  make_remove,
} from "./remove";

import {
  make_resolve,
} from "./resolve";

import {
  make_abandon_session,
  make_disconnect,
} from "./session";

import {
  make_change_shortcuts,
  make_find_missing,
  make_finish,
} from "./shortcuts";

import {
  make_sign_in,
} from "./sign-in";

import {
  make_survey,
} from "./survey";

import {
  make_recover,
  make_update,
  make_verify,
} from "./update";

import {
  contract_error,
} from "../../shared/contract-error";

import {
  make_op_id,
} from "../core/contract";

import type {
  download_deps,
} from "./download";

import type {
  install_xi_deps,
} from "./install-xi";

import type {
  launch_deps,
} from "./launch";

import type {
  remove_deps,
} from "./remove";

import type {
  shortcuts_deps,
} from "./shortcuts";

import type {
  survey_deps,
} from "./survey";

import type {
  update_deps,
} from "./update";

import type {
  download_progress,
  op_id,
} from "../core/contract";

import type {
  request,
} from "../core/effect";

import type {
  result,
} from "../core/event";

// The runtime's run (): the operation each request names, built once from
// the services, started under the request's id.
//

export type run_deps =
  download_deps & remove_deps & shortcuts_deps & survey_deps & update_deps &
  {
    // What installing Xi needs, when Xi runs from an AppImage that isn't
    // the installed one, and null otherwise: the machine only asks for
    // install_xi and hand_over when it booted that way.
    //
    readonly installer: install_xi_deps | null;

    // What starting a client needs.
    //
    readonly launcher: launch_deps;
  };

export type run = (
  op:     op_id,
  rq:     request,
  sig:    AbortSignal,
  report: (p: download_progress) => void
) => Promise<result>;

export function
make_run (deps: run_deps): run
{
  const load                = make_load (deps);
  const sign_in             = make_sign_in (deps);
  const plan                = make_plan (deps);
  const resolve             = make_resolve (deps);
  const survey              = make_survey (deps);
  const commit_installation = make_commit_installation (deps);
  const download            = make_download (deps);
  const finish              = make_finish (deps);
  const recover             = make_recover (deps);
  const verify              = make_verify (deps);
  const update              = make_update (deps);
  const change_shortcuts    = make_change_shortcuts (deps);
  const remove              = make_remove (deps);
  const fetch_history       = make_fetch_history (deps);
  const find_missing        = make_find_missing (deps);
  const abandon_session     = make_abandon_session (deps);
  const disconnect          = make_disconnect (deps);

  const i          = deps.installer;
  const install_xi = i !== null ? make_install_xi (i) : null;
  const hand_over  = i !== null ? make_hand_over (i) : null;
  const start      = make_launch (deps.launcher);

  const none = (): void => {};

  return async (op, rq, sig, report) =>
  {
    switch (rq.operation)
    {
      case "load":
        return {operation: rq.operation,
                outcome:   await load (null, sig, none)};

      // The sign-in's id is its session's: the machine starts it as a
      // disposable operation, and knows the session by that id from then
      // on.
      //
      case "sign_in":
        return {operation: rq.operation,
                outcome:   await sign_in (make_op_id<"disposable"> (op)) (
                  rq.input, sig, none)};

      case "plan":
        return {operation: rq.operation,
                outcome:   await plan (rq.session, sig, none)};
      case "resolve":
        return {operation: rq.operation,
                outcome:   await resolve (rq.input, sig, none)};
      case "survey":
        return {operation: rq.operation,
                outcome:   await survey (null, sig, none)};
      case "commit_installation":
        return {operation: rq.operation,
                outcome:   await commit_installation (
                  {record: rq.record, session: rq.session}, sig, none)};
      case "download":
        return {operation: rq.operation,
                outcome:   await download (rq.input, sig, report)};
      case "finish":
        return {operation: rq.operation,
                outcome:   await finish (rq.installation, sig, none)};
      case "recover":
        return {operation: rq.operation,
                outcome:   await recover (rq.installation, sig, none)};
      case "verify":
        return {operation: rq.operation,
                outcome:   await verify (rq.installation, sig, report)};
      case "update":
        return {operation: rq.operation,
                outcome:   await update (
                  {installation: rq.installation, to: rq.to}, sig, report)};
      case "change_shortcuts":
        return {operation: rq.operation,
                outcome:   await change_shortcuts (
                  {installation: rq.installation, choice: rq.choice},
                  sig,
                  none)};
      case "remove":
        return {operation: rq.operation,
                outcome:   await remove (
                  {installation: rq.installation, settings: rq.settings},
                  sig,
                  none)};
      case "fetch_history":
        return {operation: rq.operation,
                outcome:   await fetch_history (rq.channel, sig, none)};
      case "find_missing":
        return {operation: rq.operation,
                outcome:   await find_missing (rq.choice, sig, none)};
      case "abandon_session":
        return {operation: rq.operation,
                outcome:   await abandon_session (rq.session, sig, none)};
      case "disconnect":
        return {operation: rq.operation,
                outcome:   await disconnect (rq.session, sig, none)};

      case "install_xi":
      {
        if (install_xi === null)
          throw new contract_error ("install_xi isn't available");

        return {operation: rq.operation,
                outcome:   await install_xi (null, sig, none)};
      }
      case "launch":
        return {operation: rq.operation,
                outcome:   await start ({installation: rq.installation,
                                         client:       rq.client},
                                        sig,
                                        none)};

      case "hand_over":
      {
        if (hand_over === null)
          throw new contract_error ("hand_over isn't available");

        return {operation: rq.operation,
                outcome:   await hand_over (null, sig, none)};
      }
    }
  };
}
