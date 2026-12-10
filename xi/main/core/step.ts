import {
  contract_error,
  expect,
  unreachable,
} from "../../shared/contract-error";

import {
  make_drive_id,
  make_release_id,
} from "../../shared/intent";

import {
  make_generation,
} from "../../shared/message";

import {
  make_op_id,
} from "./contract";

import {
  operation_classes,
} from "./effect";

import type {
  channel,
} from "../../shared/intent";

import type {
  failure,
  shortcut_choice,
  sign_in_failure,
} from "../../shared/view";

import type {
  installation,
  internal_failure,
  load_value,
  op_id,
  operation_class,
  outcome,
  plan_value,
  resolve_input,
  resolve_value,
  session_id,
  sign_in_value,
  survey_value,
} from "./contract";

import type {
  effect,
  operation_name,
  request,
} from "./effect";

import type {
  event,
  outcome_map,
  secured_intent,
  result,
  result_of,
} from "./event";

import type {
  counters,
  offered_drive,
  offered_release,
  phase,
  planned,
  ready_fields,
  retry,
  state,
  steam_access,
} from "./state";

// The machine: the next state and the effects for every state and event.
// It is pure and total, and the only thing it throws is a contract_error,
// for an event that the runtime can't have produced (an outcome of one
// operation reported under the id of another, for example).
//
export interface transition
{
  readonly state:   state;
  readonly effects: readonly effect[];
}

// How Xi was started, which the composition root knows: installed, and on
// Linux, an AppImage that isn't the installed Xi, with no installed Xi
// (install_xi, with where it would go) and with one (hand_over).
//
export type boot_mode =
  | {readonly kind: "installed"}
  | {readonly kind: "install_xi"; readonly destination: string}
  | {readonly kind: "hand_over"};

// Return the machine's first state and the effects to carry out with it.
//
export function
boot (b: boot_mode): transition
{
  const cs: counters = {
    next_op:     0,
    generation:  make_generation (0),
    next_choice: 0,
  };

  switch (b.kind)
  {
    case "installed":
    {
      const started = launch (cs, "disposable", {operation: "load"});

      return {state:   {counters: started.counters,
                        phase:    {kind: "starting", op: started.op}},
              effects: [started.effect]};
    }
    case "install_xi":
      return {state:   {counters: cs,
                        phase:    {kind:        "install_xi",
                                   destination: b.destination}},
              effects: []};

    case "hand_over":
    {
      const started = launch (cs, "mutating", {operation: "hand_over"});

      return {state:   {counters: started.counters,
                        phase:    {kind: "handing_over", op: started.op}},
              effects: [started.effect]};
    }
    default:
      return unreachable (b);
  }
}

export function
step (s: state, e: event): transition
{
  switch (e.kind)
  {
    case "intent":          return step_intent (s, e);
    case "outcome":         return step_outcome (s, e);
    case "progress":        return step_progress (s, e);
    case "guard":           return step_guard (s, e);
    case "token":           return step_token (s, e);
    case "tick":            return step_tick (s, e);
    case "close":           return close (s);
    case "second_instance": return {state: s, effects: [{kind: "focus"}]};
    default:                return unreachable (e);
  }
}

// Return the state unchanged, with no effects: a refused intent and a
// dropped outcome.
//
function
stay (s: state): transition
{
  return {state: s, effects: []};
}

// Return the transition to the phase, with the counters given (which may
// have claimed operations on the way). The generation increments when the
// phase's kind changes, which is how a view from before the change goes
// stale.
//
function
go (s: state,
    cs: counters,
    p: phase,
    fx: readonly effect[]): transition
{
  return {
    state:   {counters: p.kind === s.phase.kind ? cs : advance (cs), phase: p},
    effects: fx,
  };
}

// Return the counters with the next generation, for a change within a
// phase's kind that changes what it offers.
//
export function
advance (cs: counters): counters
{
  return {...cs, generation: make_generation (cs.generation + 1)};
}

// Claim the next operation id for the request and return it with the
// counters after it and the effect that starts it. Since the transition
// that calls this names the id in its new phase, the operation is owned
// before anything can run.
//
export interface launch<c extends operation_class>
{
  readonly op:       op_id<c>;
  readonly counters: counters;
  readonly effect:   effect;
}

export function
launch<c extends operation_class> (cs: counters,
                                   c: c,
                                   rq: request): launch<c>
{
  // The id's class is the request's, which is what keeps a mutating
  // operation from being abandoned.
  //
  expect (operation_classes[rq.operation] === c,
          `${rq.operation} is a ${c} operation`);

  const op = make_op_id<c> (cs.next_op);

  return {
    op,
    counters: {...cs, next_op: cs.next_op + 1},
    effect:   {kind: "start", op, request: rq},
  };
}

// Return the failure as a view shows it.
//
export function
to_failure (f: failure | internal_failure): failure
{
  return "kind" in f ? {code: "XI-0002", class: "other"} : f;
}

function
to_sign_in_failure (f: sign_in_failure | internal_failure): sign_in_failure
{
  return "kind" in f
    ? {reason: "other", failure: to_failure (f)}
    : f;
}

// Return true if the result is the given operation's.
//
function
reports<n extends operation_name> (r: result,
                                   n: n): r is result & result_of<n>
{
  return r.operation === n;
}

// Return the outcome of the operation that the result must be for. The
// runtime reports each outcome under the id it started the operation with,
// so a mismatch is a bug.
//
export function
outcome_of<n extends operation_name> (r: result,
                                      n: n): outcome_map[n]
{
  if (!reports (r, n))
    throw new contract_error (`${n} outcome instead of ${r.operation}`);

  return r.outcome;
}

// Intents.
//
function
step_intent (s: state, e: Extract<event, {kind: "intent"}>): transition
{
  const p = s.phase;
  const it = e.intent;

  // Refuse an intent from any view but the current one. Starting has no
  // view, and closing refuses everything.
  //
  if (p.kind === "starting"            ||
      p.kind === "closing"             ||
      e.generation !== s.counters.generation)
    return stay (s);

  if (it.kind === "request_close")
    return close (s);

  switch (p.kind)
  {
    case "unreadable":
    {
      if (it.kind !== "retry")
        return stay (s);

      return load (s);
    }
    // The store has already set the damaged file aside, so starting over is
    // a first run.
    //
    case "damaged":
    {
      if (it.kind !== "start_over")
        return stay (s);

      return go (s, s.counters, {kind: "welcome", saved: p.saved}, []);
    }
    case "welcome":
    {
      if (it.kind !== "begin")
        return stay (s);

      // With a saved token, sign in with it, and a refused one lands on
      // the form with the account.
      //
      if (p.saved !== null)
      {
        const started = launch (s.counters, "disposable", {
          operation: "sign_in",
          input:     {kind: "token"},
        });

        return go (s, started.counters, {kind:    "signing_in",
                                         op:      started.op,
                                         account: p.saved,
                                         resume:  null}, [started.effect]);
      }

      return go (s, s.counters, {kind:             "sign_in",
                                 account:          null,
                                 previous_failure: null,
                                 resume:           null}, []);
    }
    case "sign_in":
    {
      // The decoding of the intent has made sure that the account and the
      // password aren't empty.
      //
      if (it.kind === "sign_in")
      {
        const started = launch (s.counters, "disposable", {
          operation: "sign_in",
          input:     {kind:     "password",
                      account:  it.account,
                      password: it.password},
        });

        return go (s, started.counters, {kind:    "signing_in",
                                         op:      started.op,
                                         account: it.account,
                                         resume:  p.resume}, [started.effect]);
      }

      // Back at welcome the user is choosing the account, so begin shows
      // the form again.
      //
      if (it.kind === "go_back" && p.resume === null)
        return go (s, s.counters, {kind: "welcome", saved: null}, []);

      return stay (s);
    }
    case "steam_guard":
    {
      // The code goes to the sign-in that asked for it, which settles, and
      // asks again when the code is wrong.
      //
      if (it.kind === "submit_code")
        return go (s, s.counters, {kind:    "signing_in",
                                   op:      p.op,
                                   account: p.account,
                                   resume:  p.resume},
                   [{kind: "submit_code", op: p.op, code: it.code}]);

      // Going back cancels the sign-in.
      //
      if (it.kind === "go_back")
        return go (s, s.counters, {kind:             "sign_in",
                                   account:          p.account,
                                   previous_failure: null,
                                   resume:           p.resume},
                   [{kind: "abandon", op: p.op}]);

      return stay (s);
    }
    case "no_game":
    {
      // The account is abandoned before the user can sign in with another
      // one.
      //
      if (it.kind !== "go_back" || p.op !== null)
        return stay (s);

      return go (s, s.counters, {kind:             "sign_in",
                                 account:          null,
                                 previous_failure: null,
                                 resume:           null}, []);
    }
    case "channel":
    {
      if (it.kind === "choose_channel")
        return resolve (s, to_planned (p), it.channel);

      // The session lives on until the next sign-in ends it.
      //
      if (it.kind === "go_back")
        return go (s, s.counters, {kind:             "sign_in",
                                   account:          p.account,
                                   previous_failure: null,
                                   resume:           null}, []);

      return stay (s);
    }
    case "resolving":
    {
      if (it.kind !== "go_back")
        return stay (s);

      return go (s, s.counters, {kind:     "channel",
                                 selected: p.channel,
                                 ...to_planned (p)}, abandon_resolving (p));
    }
    case "location":
    {
      if (it.kind === "choose_location")
      {
        const d = p.drives.find ((d) => d.id === it.drive);

        if (d === undefined || !d.enough)
          return stay (s);

        return go (s, s.counters, {
          kind:            "shortcuts",
          channel:         p.channel,
          resolved:        p.resolved,
          steam_installed: p.steam_installed,
          drive:           d,
          choice:          default_choice (p.steam_installed),
          ...to_planned (p),
        }, []);
      }

      if (it.kind === "go_back")
        return go (s, s.counters, {kind:     "channel",
                                   selected: p.channel,
                                   ...to_planned (p)}, []);

      return stay (s);
    }
    case "shortcuts":
    {
      if (it.kind === "choose_shortcuts")
      {
        // The Steam entries need Steam.
        //
        if (it.steam && !p.steam_installed)
          return stay (s);

        return commit (s, p, {desktop: it.desktop,
                              menu:    it.menu,
                              steam:   it.steam});
      }

      // Look at the drives again, keeping the target and the drive.
      //
      if (it.kind === "go_back")
      {
        const started = launch (s.counters, "disposable", {
          operation: "survey",
        });

        return go (s, started.counters, {kind:     "resolving",
                                         channel:  p.channel,
                                         resolve:  null,
                                         survey:   started.op,
                                         resolved: p.resolved,
                                         surveyed: null,
                                         mount:    p.drive.mount,
                                         ...to_planned (p)}, [started.effect]);
      }

      return stay (s);
    }
    case "downloading":
    {
      // Ask the download to stop at a recoverable point. It stays owned
      // until it says that it has.
      //
      if (it.kind !== "pause")
        return stay (s);

      return go (s, s.counters, {kind:         "pausing",
                                 op:           p.op,
                                 session:      p.session,
                                 installation: p.installation,
                                 progress:     p.progress},
                 [{kind: "cancel", op: p.op}]);
    }
    case "paused":
    {
      if (it.kind !== "resume")
        return stay (s);

      return download (s, p.installation, p.session);
    }
    case "failed":
    case "no_space":
    {
      return it.kind === "retry" ? retry (s, p.retry) : stay (s);
    }
    case "rate_limited":
    {
      // Retry is offered once Steam's time has come (see step_tick()).
      //
      if (it.kind !== "retry" || !p.retry_available)
        return stay (s);

      return retry (s, p.retry);
    }
    case "install_xi":
    case "handover_failed":
    {
      if (it.kind !== (p.kind === "install_xi" ? "install_xi" : "repair_xi"))
        return stay (s);

      const started = launch (s.counters, "mutating", {
        operation: "install_xi",
      });

      return go (s, started.counters, {kind: "installing_xi",
                                       op:   started.op}, [started.effect]);
    }
    case "ready":
      return step_ready (s, p, it);

    default:
      return stay (s);
  }
}

// The intents of ready. Each one starts a mutating operation, which the
// state that it goes to owns, and the history and the check go on.
//
function
step_ready (s: state,
            p: Extract<phase, {kind: "ready"}>,
            it: secured_intent): transition
{
  const f = to_ready_fields (p);
  const tg = p.installation.target;

  switch (it.kind)
  {
    case "switch_channel":
    {
      // The installed channel only to drop a hold, and follow it again.
      //
      if (it.channel === tg.channel && tg.hold === null)
        return stay (s);

      return update (s, s.counters, f, [], {channel: it.channel, hold: null});
    }
    case "hold_release":
    {
      // Only an offered release other than the installed one.
      //
      if (p.history.kind !== "loaded" || it.release === p.installed)
        return stay (s);

      const rl = p.history.releases.find ((r) => r.id === it.release);

      if (rl === undefined)
        return stay (s);

      return update (s, s.counters, f, [], {channel: tg.channel,
                                            hold:    rl.entry});
    }
    case "change_shortcuts":
    {
      const c: shortcut_choice = {desktop: it.desktop,
                                  menu:    it.menu,
                                  steam:   it.steam};
      const w = p.installation.shortcuts.wanted;

      // The choice must differ from the current one, unless some of the
      // current ones are missing, which the same choice puts back. The
      // Steam entries need Steam.
      //
      const same = c.desktop === w.desktop &&
                   c.menu    === w.menu    &&
                   c.steam   === w.steam;

      if ((same && p.missing.status !== "some") ||
          (c.steam && !p.steam_installed))
        return stay (s);

      return change_shortcuts (s, s.counters, f, [], c);
    }
    case "remove_xi":
      return remove (s, s.counters, f, [], it.settings);

    case "retry":
    {
      // Fetch the history again after a failure.
      //
      if (p.history.kind !== "failed")
        return stay (s);

      const started = launch (s.counters, "disposable", {
        operation: "fetch_history",
        channel:   tg.channel,
      });

      return {
        state:   {counters: advance (started.counters),
                  phase:    {...p,
                             history: {kind: "loading", op: started.op}}},
        effects: [started.effect],
      };
    }
    default:
      return stay (s);
  }
}

// Start loading the store and the credentials.
//
function
load (s: state): transition
{
  const started = launch (s.counters, "disposable", {operation: "load"});
  return go (s,
             started.counters,
             {kind: "starting", op: started.op},
             [started.effect]);
}

// Outcomes. An outcome whose operation the phase doesn't own is dropped.
//
function
step_outcome (s: state, e: Extract<event, {kind: "outcome"}>): transition
{
  const p = s.phase;

  switch (p.kind)
  {
    case "starting":
    {
      return e.op === p.op
        ? settle_load (s, outcome_of (e.result, "load"))
        : stay (s);
    }
    case "signing_in":
    case "steam_guard":
    case "restoring":
    {
      return e.op === p.op
        ? settle_sign_in (s, p, outcome_of (e.result, "sign_in"))
        : stay (s);
    }
    case "checking_ownership":
    {
      return e.op === p.op
        ? settle_plan (s, p, outcome_of (e.result, "plan"))
        : stay (s);
    }
    case "no_game":
    {
      if (e.op !== p.op)
        return stay (s);

      const o = outcome_of (e.result, "abandon_session");

      switch (o.kind)
      {
        // Going back is offered now.
        //
        case "done":
          return {state: {counters: advance (s.counters),
                          phase:    {...p, op: null}},
                  effects: []};

        case "failed":
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind:    "abandon_session",
                      session: p.session,
                      account: p.account},
          }, []);

        // Nothing but closing cancels it, and then closing owns it.
        //
        case "cancelled":
          throw new contract_error ("abandon_session cancelled by no_game");

        default:
          return unreachable (o);
      }
    }
    case "resolving":
    {
      if (e.op === p.resolve)
        return settle_resolve (s, p, outcome_of (e.result, "resolve"));

      if (e.op === p.survey)
        return settle_survey (s, p, outcome_of (e.result, "survey"));

      return stay (s);
    }
    case "committing":
    {
      return e.op === p.op
        ? settle_commit (s, p, outcome_of (e.result, "commit_installation"))
        : stay (s);
    }
    case "downloading":
    case "pausing":
    {
      return e.op === p.op
        ? settle_download (s, p, outcome_of (e.result, "download"))
        : stay (s);
    }
    case "finishing":
    case "recovering":
    case "verifying":
    {
      if (e.op !== p.op)
        return stay (s);

      const o = outcome_of (e.result, runs[p.kind]);

      switch (o.kind)
      {
        // Finishing the commit goes on to verify; the others are done.
        //
        case "done":
          return p.kind === "recovering"
            ? run (s, "verifying", o.value)
            : ready (s, o.value);

        case "failed":
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind: runs[p.kind], installation: p.installation},
          }, []);

        // Nothing but closing cancels them, and then closing owns them.
        //
        case "cancelled":
          throw new contract_error (`${runs[p.kind]} cancelled`);

        default:
          return unreachable (o);
      }
    }
    case "installing_xi":
    case "handing_over":
    {
      if (e.op !== p.op)
        return stay (s);

      const o = outcome_of (e.result,
                            p.kind === "installing_xi"
                              ? "install_xi"
                              : "hand_over");

      switch (o.kind)
      {
        // The installed copy has started and takes over.
        //
        case "done":
          return wait (s, s.counters, [], null, []);

        case "failed":
          return go (s, s.counters, {kind:    "handover_failed",
                                     failure: to_failure (o.failure)}, []);

        case "cancelled":
          throw new contract_error (`${p.kind} cancelled`);

        default:
          return unreachable (o);
      }
    }
    case "ready":
    case "updating":
    case "changing_shortcuts":
    case "removing":
      return settle_ready (s, p, e);

    case "closing":
    {
      if (!p.live.includes (e.op))
        return stay (s);

      return wait (s,
                   s.counters,
                   p.live.filter ((op) => op !== e.op),
                   p.disconnect,
                   []);
    }
    default:
      return stay (s);
  }
}

// Decide where to go from what the load found.
//
function
settle_load (s: state, o: outcome<load_value, failure>): transition
{
  switch (o.kind)
  {
    case "failed":
      return go (s, s.counters, {kind:    "unreadable",
                                 failure: to_failure (o.failure)}, []);

    // Nothing but closing abandons the load, and then no phase owns it.
    //
    case "cancelled":
      throw new contract_error ("load cancelled without a request");

    case "done":
      break;

    default:
      return unreachable (o);
  }

  const v = o.value;
  const status = v.record;
  const saved = v.token === null ? null : v.token.account;

  switch (status.kind)
  {
    case "missing": return go (s, s.counters, {kind: "welcome", saved}, []);
    case "newer":   return go (s, s.counters, {kind: "unsupported"}, []);
    case "damaged": return go (s, s.counters, {kind:  "damaged",
                                               kept:  status.kept,
                                               saved}, []);
    case "loaded":  break;
    default:        return unreachable (status);
  }

  const i = status.record.installation;

  if (i === null)
    return go (s, s.counters, {kind: "welcome", saved}, []);

  // An installation that was interrupted. If Steam had throttled it, wait
  // for the time Steam gave first (a tick for a past time comes at once).
  //
  if (i.phase === "installing")
  {
    const access: steam_access = v.token === null
      ? {kind: "none"}
      : {kind: "token", account: v.token.account};

    if (i.retry_at_ms !== null)
      return go (s, s.counters, {kind:            "rate_limited",
                                 retry:           {kind:         "download",
                                                   installation: i,
                                                   access},
                                 retry_at_ms:     i.retry_at_ms,
                                 retry_available: false},
                 [{kind: "schedule", at_ms: i.retry_at_ms}]);

    return resume (s, i, access);
  }

  // An installation that is in place. Finish an interrupted commit first,
  // then the shortcuts, and otherwise check it.
  //
  const k: run_kind = v.journal
    ? "recovering"
    : i.shortcuts.pending ? "finishing" : "verifying";

  return run (s, k, i);
}

// Get Steam access back for an installation, then download.
//
function
resume (s: state, i: installation, a: steam_access): transition
{
  switch (a.kind)
  {
    case "session":
      return download (s, i, a.session);

    case "token":
    {
      const started = launch (s.counters, "disposable", {
        operation: "sign_in",
        input:     {kind: "token"},
      });

      return go (s, started.counters, {kind:         "restoring",
                                       op:           started.op,
                                       account:      a.account,
                                       installation: i}, [started.effect]);
    }

    case "none":
      return go (s, s.counters, {kind:             "sign_in",
                                 account:          null,
                                 previous_failure: null,
                                 resume:           i}, []);

    default:
      return unreachable (a);
  }
}

function
download (s: state, i: installation, ss: session_id): transition
{
  const started = launch (s.counters, "mutating", {
    operation: "download",
    input:     {installation: i, session: ss},
  });

  return go (s, started.counters, {kind:         "downloading",
                                   op:           started.op,
                                   session:      ss,
                                   installation: i,
                                   progress:     null}, [started.effect]);
}

// The room the installation needs on a drive besides the depots and the
// target: the staging of IW4x's objects and Xi's own state.
//
// @@ A round figure, to be measured on a real installation.
//
const margin_size = 1024 * 1024 * 1024;

// The shortcuts we suggest: all of them, the Steam entries only when Steam
// is installed.
//
function
default_choice (steam_installed: boolean): shortcut_choice
{
  return {desktop: true, menu: true, steam: steam_installed};
}

// Return the fields that say who signed in and what MW2 needs, from a phase
// that has more.
//
function
to_planned (p: planned): planned
{
  return {
    session:    p.session,
    account:    p.account,
    depots:     p.depots,
    depot_size: p.depot_size,
  };
}

// Resolve the channel's target and survey the drives, both at once.
//
function
resolve (s: state, pl: planned, c: channel): transition
{
  const rs = launch (s.counters, "disposable", {
    operation: "resolve",
    input:     {channel: c, hold: null},
  });
  const sv = launch (rs.counters, "disposable", {operation: "survey"});

  return go (s, sv.counters, {kind:     "resolving",
                              channel:  c,
                              resolve:  rs.op,
                              survey:   sv.op,
                              resolved: null,
                              surveyed: null,
                              mount:    null,
                              ...pl}, [rs.effect, sv.effect]);
}

// Return the effects that abandon what resolving still waits for.
//
function
abandon_resolving (p: Extract<phase, {kind: "resolving"}>): effect[]
{
  const fx: effect[] = [];

  if (p.resolve !== null)
    fx.push ({kind: "abandon", op: p.resolve});

  if (p.survey !== null)
    fx.push ({kind: "abandon", op: p.survey});

  return fx;
}

// The plan settled: MW2 is owned, or it isn't, or Steam throttled us.
//
function
settle_plan (s: state,
             p: Extract<phase, {kind: "checking_ownership"}>,
             o: outcome<plan_value, failure>): transition
{
  const si = {session: p.session, account: p.account};

  switch (o.kind)
  {
    case "done":
      break;

    case "failed":
      return go (s, s.counters, {kind:    "failed",
                                 failure: to_failure (o.failure),
                                 retry:   {kind: "plan", ...si}}, []);

    // Nothing but closing abandons the plan, and then no phase owns it.
    //
    case "cancelled":
      throw new contract_error ("plan cancelled without a request");

    default:
      return unreachable (o);
  }

  const v = o.value;

  switch (v.kind)
  {
    case "owned":
      return go (s, s.counters, {kind:       "channel",
                                 selected:   null,
                                 depots:     v.depots,
                                 depot_size: v.size,
                                 ...si}, []);

    // Abandon the account (its session, and its token if one is saved)
    // before the user can try another one.
    //
    case "not_owned":
    {
      const started = launch (s.counters, "mutating", {
        operation: "abandon_session",
        session:   p.session,
      });

      return go (s, started.counters, {kind:    "no_game",
                                       op:      started.op,
                                       ...si}, [started.effect]);
    }

    // Without a time from Steam there is nothing to wait for, and retry is
    // offered at once.
    //
    case "rate_limited":
      return go (s, s.counters, {
        kind:            "rate_limited",
        retry:           {kind: "plan", ...si},
        retry_at_ms:     v.retry_at_ms,
        retry_available: v.retry_at_ms === null,
      }, v.retry_at_ms === null
        ? []
        : [{kind: "schedule", at_ms: v.retry_at_ms}]);

    default:
      return unreachable (v);
  }
}

// One of resolving's operations settled. On a failure, abandon the other
// one, if it still runs (the phase given has the settled one cleared).
// Once both are done, offer the drives.
//
function
settle_resolve (s: state,
                p: Extract<phase, {kind: "resolving"}>,
                o: outcome<resolve_value, failure>): transition
{
  switch (o.kind)
  {
    case "done":
      return offer_drives (s, {...p, resolve: null, resolved: o.value});

    case "failed":
      return fail_resolving (s, {...p, resolve: null}, o.failure);

    case "cancelled":
      throw new contract_error ("resolve cancelled without a request");

    default:
      return unreachable (o);
  }
}

function
settle_survey (s: state,
               p: Extract<phase, {kind: "resolving"}>,
               o: outcome<survey_value, failure>): transition
{
  switch (o.kind)
  {
    case "done":
      return offer_drives (s, {...p, survey: null, surveyed: o.value});

    case "failed":
      return fail_resolving (s, {...p, survey: null}, o.failure);

    case "cancelled":
      throw new contract_error ("survey cancelled without a request");

    default:
      return unreachable (o);
  }
}

function
fail_resolving (s: state,
                p: Extract<phase, {kind: "resolving"}>,
                f: failure | internal_failure): transition
{
  return go (s, s.counters, {
    kind:    "failed",
    failure: to_failure (f),
    retry:   {kind: "resolve", channel: p.channel, ...to_planned (p)},
  }, abandon_resolving (p));
}

// Offer the drives once the target and the survey are both in, each with
// a new id and whether it has room for the installation. The drive chosen
// before going back stays selected if it is still there.
//
function
offer_drives (s: state, p: Extract<phase, {kind: "resolving"}>): transition
{
  if (p.resolved === null || p.surveyed === null)
    return {state: {...s, phase: p}, effects: []};

  const required = p.depot_size + p.resolved.size + margin_size;

  let n = s.counters.next_choice;

  const drives: offered_drive[] = p.surveyed.drives.map ((d) => ({
    id:        make_drive_id (n++),
    label:     d.label,
    mount:     d.mount,
    root:      d.root,
    free_size: d.free_size,
    enough:    d.free_size >= required,
  }));

  return go (s, {...s.counters, next_choice: n}, {
    kind:            "location",
    channel:         p.channel,
    resolved:        p.resolved,
    steam_installed: p.surveyed.steam_installed,
    drives,
    required_size:   required,
    selected:        drives.find ((d) => d.mount === p.mount)?.id ?? null,
    ...to_planned (p),
  }, []);
}

// Commit the installation the user authorized, which also saves the
// session's token.
//
function
commit (s: state,
        p: Extract<phase, {kind: "shortcuts"}>,
        c: shortcut_choice): transition
{
  const i: installation = {
    root:        p.drive.root,
    target:      p.resolved.target,
    depots:      p.depots,
    phase:       "installing",
    retry_at_ms: null,
    installed:   null,
    shortcuts:   {wanted: c, pending: true},
  };

  const started = launch (s.counters, "mutating", {
    operation: "commit_installation",
    record:    {version: 2, installation: i},
    session:   p.session,
  });

  return go (s, started.counters, {kind:         "committing",
                                   op:           started.op,
                                   installation: i,
                                   ...to_planned (p)}, [started.effect]);
}

function
settle_commit (s: state,
               p: Extract<phase, {kind: "committing"}>,
               o: outcome<null, failure>): transition
{
  switch (o.kind)
  {
    case "done":
      return download (s, p.installation, p.session);

    case "failed":
      return go (s, s.counters, {
        kind:    "failed",
        failure: to_failure (o.failure),
        retry:   {kind:         "commit_installation",
                  installation: p.installation,
                  ...to_planned (p)},
      }, []);

    // A store commit can't be cancelled.
    //
    case "cancelled":
      throw new contract_error ("commit_installation cancelled");

    default:
      return unreachable (o);
  }
}

// The states that own one mutating operation on the installation, and the
// operation each one owns.
//
type run_kind = "finishing" | "recovering" | "verifying";

const runs: {
  readonly finishing:  "finish";
  readonly recovering: "recover";
  readonly verifying:  "verify";
} = {
  finishing:  "finish",
  recovering: "recover",
  verifying:  "verify",
};

function
run (s: state, k: run_kind, i: installation): transition
{
  const started = launch (s.counters, "mutating", {operation:    runs[k],
                                                   installation: i});

  return go (s, started.counters, {kind:         k,
                                   op:           started.op,
                                   installation: i}, [started.effect]);
}

// The download settled, while downloading and while pausing.
//
function
settle_download (s: state,
                 p: Extract<phase, {kind: "downloading" | "pausing"}>,
                 o: outcome_map["download"]): transition
{
  const again: retry = {
    kind:         "download",
    installation: p.installation,
    access:       {kind: "session", session: p.session},
  };

  switch (o.kind)
  {
    case "done":
      break;

    case "failed":
      return go (s, s.counters, {kind:    "failed",
                                 failure: to_failure (o.failure),
                                 retry:   again}, []);

    // The download stopped at a recoverable point, which is what pausing
    // asked for. Nothing else cancels it but closing, which owns it then.
    //
    case "cancelled":
    {
      if (p.kind !== "pausing")
        throw new contract_error ("download cancelled while downloading");

      return go (s, s.counters, {kind:         "paused",
                                 session:      p.session,
                                 installation: p.installation,
                                 progress:     p.progress}, []);
    }

    default:
      return unreachable (o);
  }

  const v = o.value;

  switch (v.kind)
  {
    case "done":
      return run (s, "finishing", v.installation);

    case "rate_limited":
      return go (s, s.counters, {
        kind:            "rate_limited",
        retry:           again,
        retry_at_ms:     v.retry_at_ms,
        retry_available: v.retry_at_ms === null,
      }, v.retry_at_ms === null
        ? []
        : [{kind: "schedule", at_ms: v.retry_at_ms}]);

    case "no_space":
      return go (s, s.counters, {kind:          "no_space",
                                 retry:         again,
                                 location:      v.location,
                                 free_size:     v.free_size,
                                 required_size: v.required_size}, []);

    default:
      return unreachable (v);
  }
}

// What entering ready starts: the history of the installed channel and,
// unless the shortcuts are about to change, the check for missing ones,
// with the installed release's id.
//
interface ready_entry
{
  readonly counters: counters;
  readonly fields:   ready_fields;
  readonly effects:  readonly effect[];
}

function
enter_ready (cs: counters,
             i: installation,
             steam_installed: boolean,
             check = true): ready_entry
{
  const h = launch (cs, "disposable", {operation: "fetch_history",
                                       channel:   i.target.channel});

  const m = check
    ? launch (h.counters, "disposable", {operation: "find_missing",
                                         choice:    i.shortcuts.wanted})
    : null;

  const c = m === null ? h.counters : m.counters;
  const n = c.next_choice;

  return {
    counters: {...c, next_choice: n + 1},
    fields:   {installation:    i,
               installed:       make_release_id (n),
               history:         {kind: "loading", op: h.op},
               missing:         {status: "unknown",
                                 op:     m === null ? null : m.op},
               steam_installed},
    effects:  m === null ? [h.effect] : [h.effect, m.effect],
  };
}

// Go to ready with the installation, after the effects given.
//
function
ready (s: state,
       i: installation,
       steam_installed = false,
       fx: readonly effect[] = []): transition
{
  const en = enter_ready (s.counters, i, steam_installed);

  return go (s, en.counters, {kind: "ready", ...en.fields},
             [...fx, ...en.effects]);
}

// Return the fields of ready from a phase that has more.
//
function
to_ready_fields (f: ready_fields): ready_fields
{
  return {
    installation:    f.installation,
    installed:       f.installed,
    history:         f.history,
    missing:         f.missing,
    steam_installed: f.steam_installed,
  };
}

// Return the effects that abandon the history and the check, if they run.
//
function
abandon_ready (f: ready_fields): effect[]
{
  const fx: effect[] = [];

  if (f.history.kind === "loading")
    fx.push ({kind: "abandon", op: f.history.op});

  if (f.missing.op !== null)
    fx.push ({kind: "abandon", op: f.missing.op});

  return fx;
}

// Start the operations of ready, with the counters and the fields of ready
// as they are (from ready) and as they are entered (from a retry).
//
function
update (s: state,
        cs: counters,
        f: ready_fields,
        fx: readonly effect[],
        to: resolve_input): transition
{
  const started = launch (cs, "mutating", {operation:    "update",
                                           installation: f.installation,
                                           to});

  return go (s, started.counters, {kind:     "updating",
                                   op:       started.op,
                                   to,
                                   progress: null,
                                   ...f}, [...fx, started.effect]);
}

// A change of the shortcuts abandons the check that runs: its result is
// about the shortcuts as they were.
//
function
change_shortcuts (s: state,
                  cs: counters,
                  f: ready_fields,
                  fx: readonly effect[],
                  c: shortcut_choice): transition
{
  const started = launch (cs, "mutating", {operation:    "change_shortcuts",
                                           installation: f.installation,
                                           choice:       c});

  const abandon: effect[] = f.missing.op === null
    ? []
    : [{kind: "abandon", op: f.missing.op}];

  return go (s, started.counters, {
    kind:    "changing_shortcuts",
    op:      started.op,
    choice:  c,
    ...f,
    missing: {status: "unknown", op: null},
  }, [...fx, ...abandon, started.effect]);
}

function
remove (s: state,
        cs: counters,
        f: ready_fields,
        fx: readonly effect[],
        settings: boolean): transition
{
  const started = launch (cs, "mutating", {operation:    "remove",
                                           installation: f.installation,
                                           settings});

  return go (s, started.counters, {kind: "removing",
                                   op:   started.op,
                                   settings,
                                   ...f}, [...fx, started.effect]);
}

// An outcome in ready and in the states of its operations: the history,
// the check, and the operation that the state owns.
//
function
settle_ready (s: state,
              p: Extract<phase, {kind: "ready"              |
                                       "updating"           |
                                       "changing_shortcuts" |
                                       "removing"}>,
              e: Extract<event, {kind: "outcome"}>): transition
{
  if (p.history.kind === "loading" && e.op === p.history.op)
    return settle_history (s, p, outcome_of (e.result, "fetch_history"));

  if (e.op === p.missing.op)
    return settle_missing (s, p, outcome_of (e.result, "find_missing"));

  if (p.kind === "ready" || e.op !== p.op)
    return stay (s);

  switch (p.kind)
  {
    case "updating":
    {
      const o = outcome_of (e.result, "update");

      switch (o.kind)
      {
        case "done":
          return ready (s, o.value, p.steam_installed, abandon_ready (p));

        case "failed":
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind:         "update",
                      installation: p.installation,
                      to:           p.to},
          }, abandon_ready (p));

        case "cancelled":
          throw new contract_error ("update cancelled in updating");

        default:
          return unreachable (o);
      }
    }
    case "changing_shortcuts":
    {
      const o = outcome_of (e.result, "change_shortcuts");

      switch (o.kind)
      {
        case "done":
          return ready (s, o.value, p.steam_installed, abandon_ready (p));

        case "failed":
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind:         "change_shortcuts",
                      installation: p.installation,
                      choice:       p.choice},
          }, abandon_ready (p));

        case "cancelled":
          throw new contract_error ("change_shortcuts cancelled");

        default:
          return unreachable (o);
      }
    }
    case "removing":
    {
      const o = outcome_of (e.result, "remove");

      switch (o.kind)
      {
        // Xi is gone.
        //
        case "done":
          return wait (s, s.counters, [], null, abandon_ready (p));

        case "failed":
          return go (s, s.counters, {
            kind:    "failed",
            failure: to_failure (o.failure),
            retry:   {kind:         "remove",
                      installation: p.installation,
                      settings:     p.settings},
          }, abandon_ready (p));

        case "cancelled":
          throw new contract_error ("remove cancelled");

        default:
          return unreachable (o);
      }
    }
    default:
      return unreachable (p);
  }
}

// The history arrived. The installed release keeps its id, and the others
// get new ones. Either way what ready offers changes.
//
function
settle_history (s: state,
                p: Extract<phase, {kind: "ready"              |
                                         "updating"           |
                                         "changing_shortcuts" |
                                         "removing"}>,
                o: outcome_map["fetch_history"]): transition
{
  switch (o.kind)
  {
    case "done":
    {
      const b = p.installation.target.builds.find (
        (t) => t.component === "client")?.build;

      let n = s.counters.next_choice;

      const releases: offered_release[] = o.value.entries.map ((en) => ({
        id:    en.build === b ? p.installed : make_release_id (n++),
        entry: en,
      }));

      return {
        state:   {counters: advance ({...s.counters, next_choice: n}),
                  phase:    {...p, history: {kind: "loaded", releases}}},
        effects: [],
      };
    }

    case "failed":
      return {
        state:   {counters: advance (s.counters),
                  phase:    {...p,
                             history: {kind:    "failed",
                                       failure: to_failure (o.failure)}}},
        effects: [],
      };

    case "cancelled":
      throw new contract_error ("fetch_history cancelled without a request");

    default:
      return unreachable (o);
  }
}

// The check for missing shortcuts settled. A failure leaves it unknown,
// which isn't "none missing".
//
function
settle_missing (s: state,
                p: Extract<phase, {kind: "ready"              |
                                         "updating"           |
                                         "changing_shortcuts" |
                                         "removing"}>,
                o: outcome_map["find_missing"]): transition
{
  switch (o.kind)
  {
    case "done":
      return {
        state:   {counters: advance (s.counters),
                  phase:    {...p,
                             missing:         {status: o.value.missing,
                                               op:     null},
                             steam_installed: o.value.steam_installed}},
        effects: [],
      };

    case "failed":
      return {
        state:   {counters: advance (s.counters),
                  phase:    {...p, missing: {status: "unknown", op: null}}},
        effects: [],
      };

    case "cancelled":
      throw new contract_error ("find_missing cancelled without a request");

    default:
      return unreachable (o);
  }
}

// Start the failed operation again, in its own state.
//
function
retry (s: state, r: retry): transition
{
  switch (r.kind)
  {
    case "plan":
    {
      const started = launch (s.counters, "disposable", {
        operation: "plan",
        session:   r.session,
      });

      return go (s, started.counters, {kind:    "checking_ownership",
                                       op:      started.op,
                                       session: r.session,
                                       account: r.account}, [started.effect]);
    }
    case "resolve":
      return resolve (s, to_planned (r), r.channel);

    case "abandon_session":
    {
      const started = launch (s.counters, "mutating", {
        operation: "abandon_session",
        session:   r.session,
      });

      return go (s, started.counters, {kind:    "no_game",
                                       op:      started.op,
                                       session: r.session,
                                       account: r.account}, [started.effect]);
    }
    case "commit_installation":
    {
      const started = launch (s.counters, "mutating", {
        operation: "commit_installation",
        record:    {version: 2, installation: r.installation},
        session:   r.session,
      });

      return go (s, started.counters, {kind:         "committing",
                                       op:           started.op,
                                       installation: r.installation,
                                       ...to_planned (r)}, [started.effect]);
    }
    case "download":
      return resume (s, r.installation, r.access);

    case "finish":  return run (s, "finishing", r.installation);
    case "recover": return run (s, "recovering", r.installation);
    case "verify":  return run (s, "verifying", r.installation);

    case "update":
    {
      const en = enter_ready (s.counters, r.installation, false);
      return update (s, en.counters, en.fields, en.effects, r.to);
    }
    // The shortcuts are about to change, so a check would be abandoned
    // right away.
    //
    case "change_shortcuts":
    {
      const en = enter_ready (s.counters, r.installation, false, false);
      return change_shortcuts (s, en.counters, en.fields, en.effects, r.choice);
    }
    case "remove":
    {
      const en = enter_ready (s.counters, r.installation, false);
      return remove (s, en.counters, en.fields, en.effects, r.settings);
    }
    default:
      return unreachable (r);
  }
}

// The sign-in settled. Its session is the operation's id, which lives on
// in the service after the operation ends.
//
function
settle_sign_in (s: state,
                p: Extract<phase, {kind: "signing_in" | "steam_guard" |
                                    "restoring"}>,
                o: outcome<sign_in_value, sign_in_failure>): transition
{
  const resume = p.kind === "restoring" ? p.installation : p.resume;

  switch (o.kind)
  {
    case "done":
    {
      if (resume !== null)
        return download (s, resume, p.op);

      const started = launch (s.counters, "disposable", {operation: "plan",
                                                         session:   p.op});
      return go (s, started.counters, {kind:    "checking_ownership",
                                       op:      started.op,
                                       session: p.op,
                                       account: o.value.account},
                 [started.effect]);
    }

    case "failed":
      return go (s, s.counters, {
        kind:             "sign_in",
        account:          p.account,
        previous_failure: to_sign_in_failure (o.failure),
        resume,
      }, []);

    case "cancelled":
      return go (s, s.counters, {kind:             "sign_in",
                                 account:          p.account,
                                 previous_failure: null,
                                 resume}, []);

    default:
      return unreachable (o);
  }
}

// Steam asks the sign-in for a code.
//
function
step_guard (s: state, e: Extract<event, {kind: "guard"}>): transition
{
  const p = s.phase;

  if (p.kind !== "signing_in" || p.op !== e.op)
    return stay (s);

  return go (s, s.counters, {kind:       "steam_guard",
                             op:         p.op,
                             account:    p.account,
                             challenge:  e.challenge,
                             wrong_code: e.wrong_code,
                             resume:     p.resume}, []);
}

// Steam gave the session a token: the first one of a password sign-in,
// and each renewal. Save it while the phase owns the session, except in
// no_game, whose account is being abandoned.
//
function
step_token (s: state, e: Extract<event, {kind: "token"}>): transition
{
  const p = s.phase;

  let owned: boolean;

  switch (p.kind)
  {
    case "restoring":
      owned = p.op === e.op;
      break;

    case "signing_in":
    case "steam_guard":
      owned = p.op === e.op;
      break;

    case "checking_ownership":
    case "channel":
    case "resolving":
    case "location":
    case "shortcuts":
    case "committing":
      owned = p.session === e.op;
      break;

    case "downloading":
    case "pausing":
    case "paused":
      owned = p.session === e.op;
      break;

    default:
      owned = false;
  }

  if (!owned)
    return stay (s);

  return {
    state:   s,
    effects: [{kind: "save_token", session: e.op, token: e.token}],
  };
}

// An operation's progress. It keeps the generation, so a pending click
// stays valid.
//
function
step_progress (s: state, e: Extract<event, {kind: "progress"}>): transition
{
  const p = s.phase;

  switch (p.kind)
  {
    case "downloading":
    case "pausing":
    case "updating":
    {
      if (p.op !== e.op)
        return stay (s);

      return {state: {...s, phase: {...p, progress: e.progress}}, effects: []};
    }
    default:
      return stay (s);
  }
}

// The time a state waited for has come.
//
function
step_tick (s: state, e: Extract<event, {kind: "tick"}>): transition
{
  const p = s.phase;

  if (p.kind !== "rate_limited"  ||
      p.retry_available          ||
      p.retry_at_ms === null     ||
      e.at_ms < p.retry_at_ms)
    return stay (s);

  // Retry appears, which is a change of what the view offers.
  //
  return {
    state:   {counters: advance (s.counters),
              phase:    {...p, retry_available: true}},
    effects: [],
  };
}

// Close: abandon the disposable operations, ask the mutating one to cancel,
// and wait for it. The runtime ends the process on quit once every
// operation it started has settled, abandoned ones included.
//
// A download's session is disconnected, which keeps its token for the next
// run, once the download has ended: only one mutating operation runs at a
// time.
//
function
close (s: state): transition
{
  const p = s.phase;

  if (p.kind === "closing")
    return stay (s);

  const own = ownership_of (p);

  const fx: effect[] = own.disposable.map ((op) => ({kind: "abandon", op}));

  if (own.mutating !== null)
    fx.push ({kind: "cancel", op: own.mutating});

  const ss = p.kind === "downloading" ||
             p.kind === "pausing"     ||
             p.kind === "paused" ? p.session : null;

  return wait (s,
               s.counters,
               own.mutating === null ? [] : [own.mutating],
               ss,
               fx);
}

// Go to closing, waiting for the live operations, and once they have ended,
// for the disconnection of the session, if any. Quit once nothing is left.
//
function
wait (s: state,
      cs: counters,
      live: readonly op_id[],
      ss: session_id | null,
      fx: readonly effect[]): transition
{
  if (live.length !== 0)
    return go (s, cs, {kind: "closing", live, disconnect: ss}, fx);

  if (ss !== null)
  {
    const started = launch (cs, "mutating", {operation: "disconnect",
                                             session:   ss});

    return go (s, started.counters, {kind:       "closing",
                                     live:       [started.op],
                                     disconnect: null},
               [...fx, started.effect]);
  }

  return go (s, cs, {kind: "closing", live: [], disconnect: null},
             [...fx, {kind: "quit"}]);
}

// Return the operations that the phase owns. The runtime uses it to check
// that a state owns the mutating operation that is live.
//
// Note that closing owns the operations in its live list, which it lists
// by id alone, so they aren't returned here.
//
export interface ownership
{
  readonly disposable: readonly op_id<"disposable">[];
  readonly mutating:   op_id<"mutating"> | null;
}

export function
ownership_of (p: phase): ownership
{
  const none: ownership = {disposable: [], mutating: null};

  switch (p.kind)
  {
    case "starting":
    case "signing_in":
    case "steam_guard":
    case "restoring":
    case "checking_ownership":
      return {disposable: [p.op], mutating: null};

    case "resolving":
    {
      const d: op_id<"disposable">[] = [];

      if (p.resolve !== null)
        d.push (p.resolve);

      if (p.survey !== null)
        d.push (p.survey);

      return {disposable: d, mutating: null};
    }

    case "recovering":
    case "verifying":
    case "installing_xi":
    case "handing_over":
    case "committing":
    case "downloading":
    case "pausing":
    case "finishing":
      return {disposable: [], mutating: p.op};

    case "no_game":
      return {disposable: [], mutating: p.op};

    case "ready":
    case "updating":
    case "changing_shortcuts":
    case "removing":
    {
      const d: op_id<"disposable">[] = [];

      if (p.history.kind === "loading")
        d.push (p.history.op);

      if (p.missing.op !== null)
        d.push (p.missing.op);

      return {disposable: d, mutating: p.kind === "ready" ? null : p.op};
    }

    case "unreadable":
    case "unsupported":
    case "damaged":
    case "install_xi":
    case "handover_failed":
    case "welcome":
    case "sign_in":
    case "channel":
    case "location":
    case "shortcuts":
    case "paused":
    case "rate_limited":
    case "no_space":
    case "failed":
    case "closing":
      return none;

    default:
      return unreachable (p);
  }
}
