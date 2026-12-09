import {
  unreachable,
} from "../../shared/contract-error";

import type {
  drive,
  failure,
  history_status,
  ready_fields as ready_view_fields,
  release,
  sign_in_failure,
  view,
} from "../../shared/view";

import type {
  download_progress,
  installation,
} from "./contract";

import type {
  history_state,
  offered_drive,
  offered_release,
  ready_fields,
  state,
} from "./state";

// The view of the state (the design's section 9.4), and null in starting,
// which has no view.
//
// Note that we build every view, and every object in it, from the fields we
// name, never by passing an object of the state on: TypeScript doesn't stop
// an object from having more fields than its type says, and IPC would send
// them all.
//
export function
present (s: state): view | null
{
  const p = s.phase;

  switch (p.kind)
  {
    case "starting":           return null;
    case "unreadable":         return {kind:    p.kind,
                                       failure: copy_failure (p.failure)};
    case "unsupported":        return {kind: p.kind};
    case "damaged":            return {kind: p.kind, kept: p.kept};
    case "recovering":         return {kind: p.kind};
    case "verifying":          return {kind: p.kind};
    case "install_xi":         return {kind:        p.kind,
                                       destination: p.destination};
    case "installing_xi":      return {kind: p.kind};
    case "handing_over":       return {kind: p.kind};
    case "handover_failed":    return {kind:    p.kind,
                                       failure: copy_failure (p.failure)};
    case "welcome":            return {kind: p.kind};
    case "sign_in":
    {
      return {
        kind:             p.kind,
        account:          p.account,
        previous_failure: copy_sign_in_failure (p.previous_failure),
      };
    }
    case "signing_in":         return {kind: p.kind, account: p.account};
    case "steam_guard":
    {
      const c = p.challenge;

      return c.method === "email"
        ? {kind:       p.kind,
           wrong_code: p.wrong_code,
           method:     c.method,
           domain:     c.domain}
        : {kind: p.kind, wrong_code: p.wrong_code, method: c.method};
    }
    case "restoring":          return {kind: p.kind, account: p.account};
    case "checking_ownership": return {kind: p.kind};
    case "no_game":            return {kind: p.kind, account: p.account};
    case "channel":            return {kind: p.kind, selected: p.selected};
    case "resolving":          return {kind: p.kind, channel: p.channel};
    case "location":
    {
      return {
        kind:          p.kind,
        drives:        p.drives.map (present_drive),
        required_size: p.required_size,
        selected:      p.selected,
      };
    }
    case "shortcuts":
    {
      return {
        kind:            p.kind,
        choice:          {desktop: p.choice.desktop,
                          menu:    p.choice.menu,
                          steam:   p.choice.steam},
        steam_installed: p.steam_installed,
      };
    }
    case "committing":         return {kind: p.kind};
    case "downloading":
    case "pausing":
    case "paused":
    {
      const r = progress_of (p.installation, p.progress);
      return {kind: p.kind, phase: r.phase, done: r.done, total: r.total};
    }
    case "finishing":          return {kind: p.kind};
    case "rate_limited":
    {
      return {
        kind:            p.kind,
        retry_at_ms:     p.retry_at_ms,
        retry_available: p.retry_available,
      };
    }
    case "no_space":
    {
      return {
        kind:          p.kind,
        location:      p.location,
        free_size:     p.free_size,
        required_size: p.required_size,
      };
    }
    case "failed":             return {kind:    p.kind,
                                       failure: copy_failure (p.failure)};
    case "ready":
    case "changing_shortcuts":
    case "removing":           return {kind: p.kind, ...present_ready (p)};
    case "updating":
    {
      return {
        kind:     p.kind,
        progress: p.progress === null
          ? null
          : {done: p.progress.done, total: p.progress.total},
        ...present_ready (p),
      };
    }
    case "closing":            return {kind: p.kind};
    default:                   return unreachable (p);
  }
}

// Return a copy of the failure with only the fields a view has.
//
function
copy_failure (f: failure): failure
{
  return {code: f.code, class: f.class};
}

function
copy_sign_in_failure (f: sign_in_failure | null): sign_in_failure | null
{
  if (f === null)
    return null;

  return f.reason === "other"
    ? {reason: f.reason, failure: copy_failure (f.failure)}
    : {reason: f.reason};
}

function
present_drive (d: offered_drive): drive
{
  return {
    id:        d.id,
    label:     d.label,
    mount:     d.mount,
    free_size: d.free_size,
    enough:    d.enough,
  };
}

function
present_history (h: history_state): history_status
{
  switch (h.kind)
  {
    case "loading": return {kind: h.kind};
    case "failed":  return {kind: h.kind, failure: copy_failure (h.failure)};
    case "loaded":  return {kind:     h.kind,
                            releases: h.releases.map (present_release)};
    default:        return unreachable (h);
  }
}

// Return the download's progress, and before the first report, the start of
// the depots' phase with their planned size.
//
function
progress_of (i: installation,
             r: download_progress | null): download_progress
{
  if (r !== null)
    return r;

  return {
    phase: "depots",
    done:  0,
    total: i.depots.reduce ((n, d) => n + d.size, 0),
  };
}

function
present_release (r: offered_release): release
{
  return {id: r.id, version: r.entry.version, published_ms: r.entry.date_ms};
}

// Return the fields the ready view and the views of the operations started
// from it share.
//
function
present_ready (f: ready_fields): ready_view_fields
{
  const i = f.installation;
  const tg = i.target;
  const w = i.shortcuts.wanted;

  return {
    channel:           tg.channel,
    version:           tg.version,
    installed:         f.installed,
    held:              tg.hold === null
      ? null
      : {id:           f.installed,
         version:      tg.hold.version,
         published_ms: tg.hold.date_ms},
    shortcuts:         {desktop: w.desktop, menu: w.menu, steam: w.steam},
    steam_installed:   f.steam_installed,
    missing_shortcuts: f.missing.status,
    history:           present_history (f.history),
    root:              i.root,
  };
}
