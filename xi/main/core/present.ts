import {
  unreachable,
} from "../../shared/contract-error";

import type {
  drive,
  failure,
  history_status,
  progress,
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

// Return the view corresponding to the current state of the machine. The
// only state for which we have no view is starting, at which point the
// machine has yet to establish what we should be showing to the user.
//
// There is a somewhat subtle reason why we go through the trouble of
// constructing all the objects that make up a view here, including those
// whose types appear to be exactly what we already have in the state.
//
// Recall that a TypeScript object type describes the properties that we
// can access through that type. The object itself may contain other
// properties which will quite happily make it across IPC should we pass
// the object to Electron for serialization. In particular, assigning an
// object from the state to a variable of a view type does nothing to
// restrict what we actually send to the renderer.
//
// So the rule here is that every object that makes it into a view must
// have been constructed from explicitly named fields. This applies
// recursively to the objects contained in the view (including the
// elements of arrays). A change to the machine's state representation
// should have no effect on what we send to the renderer until we account
// for it here.
//
// Note that presenting a state is a read-only operation as far as the
// machine is concerned. We should be able to do it any number of times
// for the same state without affecting what happens on the next step.
//
export function
present (s: state): view | null
{
  const p = s.phase;

  // The phase determines both what the user sees and what information
  // we need to make available to the renderer for it to show that view.
  //
  // For quite a few of the phases, knowing which phase we are in is
  // sufficient. The renderer can show the corresponding screen without
  // knowing anything about the operation that got us here or what the
  // machine is waiting for.
  //
  switch (p.kind)
  {
    // We haven't established the initial state of the installation yet.
    // The caller will have to deal with the absence of a view until the
    // machine makes its first transition out of starting.
    //
    case "starting":           return null;

    // The failure is already in a form suitable for presentation. We
    // still need to go through copy_failure() for the reasons discussed
    // above.
    //
    case "unreadable":         return {kind:    p.kind,
                                       failure: copy_failure (p.failure)};

    case "unsupported":        return {kind: p.kind};

    // Tell the user where we have kept the damaged installation data.
    // The rest of what we know about the damaged installation stays with
    // the machine.
    //
    case "damaged":            return {kind: p.kind, kept: p.kept};

    // At this point we are still trying to establish the state of an
    // existing installation. We will have something more useful to show
    // once the corresponding operation completes and the machine can
    // decide how to proceed with it.
    //
    case "recovering":         return {kind: p.kind};
    case "verifying":          return {kind: p.kind};

    // We get here if checking the installation found that there was something
    // to download, which may be a newer release of IW4x.
    //
    // Note that by the time we leave verifying for repairing we already have
    // a progress report: it is the receipt of the first report indicating
    // that there is something to download that causes this transition. So
    // there is no need to cater for the case where we don't yet know how
    // much there is to download.
    //
    case "repairing":
    case "repair_pausing":
    case "repair_paused":      return {kind:   p.kind,
                                       ...present_progress (p.progress),
                                       update: p.progress.phase === "update"};

    // The destination here is where Xi itself will be installed. The
    // location of the game is a separate matter which we will get to
    // once we are running an installed Xi.
    //
    case "install_xi":         return {kind:        p.kind,
                                       destination: p.destination};

    case "installing_xi":      return {kind: p.kind};

    // We have an installed Xi to which we are attempting to hand over.
    // As far as the renderer is concerned, there is nothing to do here
    // other than show that the handover is taking place. The machine will
    // deal with its outcome.
    //
    case "handing_over":       return {kind: p.kind};
    case "handover_failed":    return {kind:    p.kind,
                                       failure: copy_failure (p.failure)};

    case "welcome":            return {kind: p.kind};

    case "sign_in":
    {
      // We may be showing the sign-in screen for the first time or we
      // may have got back here after an unsuccessful attempt. In the
      // latter case we want to be able to tell the user what happened
      // without having to reconstruct it from some earlier view on the
      // renderer side.
      //
      // The account name is something we can show again so that the user
      // doesn't have to re-enter it on every attempt. Any credentials
      // associated with the attempt remain on the main process side.
      //
      return {
        kind:             p.kind,
        account:          p.account,
        previous_failure: copy_sign_in_failure (p.previous_failure),
      };
    }

    // We have submitted the sign-in request and are waiting for its
    // outcome. The account name gives the renderer enough context to
    // show whose account we are attempting to sign in to.
    //
    case "signing_in":         return {kind: p.kind, account: p.account};

    case "steam_guard":
    {
      const c = p.challenge;

      // There are two forms of the challenge that we currently present
      // to the user. In the email case Steam may have given us the domain
      // to which the code was sent, which we can use when explaining
      // where the user should look for the code.
      //
      // Note that the domain is only meaningful for the email challenge.
      // We construct the corresponding member of the view union here so
      // that the device challenge has no such property.
      //
      // We may have arrived at this phase again after Steam rejected a
      // previously submitted code. Keep this information in the view
      // since the renderer may be seeing the challenge for the first
      // time (for example, after its window was recreated).
      //
      return c.method === "email"
        ? {kind:       p.kind,
           wrong_code: p.wrong_code,
           method:     c.method,
           domain:     c.domain}
        : {kind: p.kind, wrong_code: p.wrong_code, method: c.method};
    }

    // The renderer only needs to know whether we have a challenge to
    // display and, if so, whether the user has scanned it. In particular,
    // the lifetime of the authentication session is managed entirely on
    // our side, so there is no need to expose its ID in the view.
    //
    case "signing_in_qr":      return {kind:      p.kind,
                                       challenge: p.challenge,
                                       scanned:   p.scanned};

    // By the time we get here there is no longer a challenge for the
    // renderer to display. All we need to communicate is what happened
    // to the sign-in attempt so that the renderer can come up with the
    // appropriate explanation for the user.
    //
    // Use the same representation of the failure as we do for regular
    // sign-in.
    //
    case "qr_failed":          return {kind:    p.kind,
                                       failure: copy_reason (p.failure)};

    // The account name is sufficient to tell the user which session
    // we are attempting to restore. Everything required to actually
    // restore the session belongs to the main process.
    //
    case "restoring":          return {kind: p.kind, account: p.account};

    case "checking_ownership": return {kind: p.kind};

    // Show the account for which the ownership check was unsuccessful.
    // In particular, this should help the user realize that they may
    // have signed in with a different Steam account from the one on
    // which they own the game.
    //
    case "no_game":            return {kind: p.kind, account: p.account};

    // Keep the current channel selection in the view. This way coming
    // back to this screen can restore the selection from the machine's
    // state without the renderer having to remember what was selected
    // the last time it showed the screen.
    //
    case "channel":            return {kind: p.kind, selected: p.selected};

    // At this point the user has selected a channel but we are still
    // figuring out what installing from that channel entails. For now
    // all we can tell the user about the prospective installation is
    // the channel we are resolving.
    //
    case "resolving":          return {kind: p.kind, channel: p.channel};

    case "location":
    {
      // The machine has resolved the prospective installation and has
      // established where we could install it. What we need on the
      // renderer side is enough information to explain the available
      // choices to the user.
      //
      // Note that the drive identifier is how the renderer will refer
      // to the corresponding choice when the user selects it. The
      // actual offered drive stays in the state and will be looked up
      // again when we handle the intent.
      //
      // The assessment of whether a drive has enough space has already
      // been made on the main process side. We pass this assessment on
      // along with the sizes so that the renderer can explain it to the
      // user. There should be no need for the renderer to reproduce the
      // calculation that went into it.
      //
      // Of course, this describes what we knew about the drives when
      // the choices were prepared. The available space may have changed
      // by the time we actually get around to installing the game.
      //
      return {
        kind:          p.kind,
        drives:        p.drives.map (present_drive),
        required_size: p.required_size,
        selected:      p.selected,
        recommended:   p.recommended,
      };
    }

    case "shortcuts":
    {
      // What we have here is the user's current choice of shortcuts
      // for the prospective installation. The machine still has to
      // commit the installation before there are any shortcuts to
      // speak of.
      //
      // We provide the renderer with what we know about the presence
      // of Steam so that it can present the Steam shortcut choice
      // accordingly. The actual handling of this choice will happen
      // on the main process side.
      //
      // Note that we construct the choice object here even though its
      // type in the state may happen to be identical to the one in
      // the view.
      //
      return {
        kind:            p.kind,
        choice:          {desktop: p.choice.desktop,
                          menu:    p.choice.menu,
                          steam:   p.choice.steam},
        steam_installed: p.steam_installed,
      };
    }

    // We are in the process of committing the installation. At this
    // point the machine has all the information it needs to proceed
    // and there is nothing else we need to ask the user for.
    //
    case "committing":         return {kind: p.kind};

    case "downloading":
    case "pausing":
    case "paused":
    {
      // As far as what we show the user is concerned, downloading, pausing,
      // and paused are much the same. We carry the kind through to the view
      // so that the page can offer the appropriate action for the state the
      // download is in.
      //
      // Note that asking the download to pause does not mean it has stopped
      // yet. We may still be receiving progress reports as the operation
      // winds down, and we want the progress indicator to reflect this.
      // Once the operation has paused, we simply continue to show the last
      // progress we had.
      //
      // We may get here before the download operation has reported any
      // progress (immediately after starting the download, for example).
      // In this case we use what we already know about the installation
      // to come up with something to show until the first report comes in
      // (see progress_of()).
      //
      // Note that progress_of() may give us back the progress object from
      // the state. We pick out what the page needs from it when constructing
      // the view below. In particular, the only phases we expect to see here
      // are depots and iw4x. Downloading a newer release of an existing
      // installation is part of checking the installation at startup and
      // is dealt with separately (see repairing).
      //
      const r = progress_of (p.installation, p.progress);

      return {kind:  p.kind,
              phase: r.phase === "depots" ? "depots" : "iw4x",
              ...present_progress (r)};
    }

    // The download has completed but there is still some work to do
    // before we can present the installation as ready for use.
    //
    case "finishing":          return {kind: p.kind};

    case "rate_limited":
    {
      // There are two aspects to the retry that the renderer needs to
      // know about. We have the time at which we expect the restriction
      // to expire, which is useful for showing the remaining wait to
      // the user. And we have the machine's assessment of whether it
      // can accept a retry at this point.
      //
      // The distinction is useful since the passage of time on the
      // renderer side doesn't change the state of the machine. The
      // renderer can update the displayed time locally, with the
      // availability of the retry coming from the machine.
      //
      return {
        kind:            p.kind,
        retry_at_ms:     p.retry_at_ms,
        retry_available: p.retry_available,
      };
    }

    case "no_space":
    {
      // The operation has established that we don't have enough space
      // to proceed. Pass on what it found so that the user can see
      // where space is needed and how much of it is missing.
      //
      // Note that these sizes describe the situation that caused us
      // to enter this phase. We don't try to keep them up to date here
      // as the user frees up space. Establishing whether we can now
      // proceed belongs to the operation we run on retry.
      //
      return {
        kind:          p.kind,
        location:      p.location,
        free_size:     p.free_size,
        required_size: p.required_size,
      };
    }

    case "failed":             return {kind:    p.kind,
                                       failure: copy_failure (p.failure)};

    // We keep the information about the installation available to the
    // renderer during operations initiated from the ready phase. For
    // example, removing the installation can be presented in the
    // context of the installation that is being removed.
    //
    // The kind tells the renderer what is currently happening to the
    // installation. The rest of the view can still be constructed from
    // the same set of fields we use for ready.
    //
    // Note that the spread here is safe with respect to what we send
    // across IPC: the object being spread has been constructed expressly
    // for this purpose by present_ready().
    //
    case "ready":
    case "changing_shortcuts":
    case "removing":           return {kind: p.kind, ...present_ready (p)};

    case "updating":
    {
      // We have much the same situation as with the other operations
      // initiated from ready, except that here we may have some progress
      // information to show for the operation itself.
      //
      // Note that an update may have been started without us knowing
      // yet how much data we will have to download. We preserve the
      // absence of a progress report in the view so that the renderer
      // can show that an update is in progress without having to come
      // up with some arbitrary total.
      //
      // Once we have a report, we have enough information to show
      // determinate progress. As usual, only copy the fields that
      // belong to the view.
      //
      return {
        kind:     p.kind,
        progress: p.progress === null ? null : present_progress (p.progress),
        ...present_ready (p),
      };
    }

    // We may still have some work to do before the runtime can actually
    // close the application. There is no information pertaining to this
    // work that the renderer needs to know about.
    //
    case "closing":            return {kind: p.kind};

    // Make sure we account for every phase of the machine here. In
    // particular, adding a phase to the state should require us to
    // decide what, if anything, we want to show for it.
    //
    default:                   return unreachable (p);
  }
}

// Return the representation of a failure that we can send to the
// renderer.
//
function
copy_failure (f: failure): failure
{
  // It may seem a bit odd to have a function that takes a failure and
  // returns another failure, especially considering how little there
  // is to the type.
  //
  // The purpose of the copy is to establish exactly what information
  // about the failure makes it across IPC. In particular, should the
  // object we have in the state contain some additional information
  // about how the failure came about, none of it will make its way
  // into the view as a side effect of presenting the state.
  //
  // The code identifies the failure and the class gives the renderer
  // enough information to decide how to explain it to the user.
  //
  return {code: f.code, class: f.class};
}

// Return the previous sign-in failure in a form suitable for presentation.
// A null failure indicates that there is no previous failure to show.
//
function
copy_sign_in_failure (f: sign_in_failure | null): sign_in_failure | null
{
  return f === null ? null : copy_reason (f);
}

function
copy_reason (f: sign_in_failure): sign_in_failure
{
  // For most of the sign-in failures we know enough about what happened
  // to provide the renderer with a reason that it can explain directly
  // to the user.
  //
  // The other case covers failures for which we have no more precise
  // sign-in reason. Here we have an ordinary failure describing what
  // went wrong, which we need to preserve in the view so that the user
  // can be told something useful about it.
  //
  // Note that the nested failure needs the same treatment as any other
  // failure we put in a view.
  //
  return f.reason === "other"
    ? {reason: f.reason, failure: copy_failure (f.failure)}
    : {reason: f.reason};
}

// Return the information about an offered drive that we need in order
// to present it as a choice to the user.
//
function
present_drive (d: offered_drive): drive
{
  // The renderer gets a description of a choice that has already been
  // prepared by the machine. It has no need for any of the additional
  // information we may have collected about the drive in the process
  // of preparing this choice.
  //
  // In particular, the identifier is the part of the choice that the
  // renderer will send back to us. We retain the offered_drive in the
  // state so that we can recover the information needed to act upon
  // the choice when the corresponding intent arrives.
  //
  // The mount and label are provided for presentation. The amount of
  // available space is accompanied by our assessment of whether it
  // is sufficient for the prospective installation.
  //
  return {
    id:        d.id,
    label:     d.label,
    mount:     d.mount,
    free_size: d.free_size,
    enough:    d.enough,
  };
}

// Return the current state of the release history as seen by the user.
//
function
present_history (h: history_state): history_status
{
  // The release history has a lifetime separate from that of the ready
  // phase in which we present it. In particular, we can have a perfectly
  // usable installation without having obtained its release history
  // yet (and we may never obtain it if the request fails).
  //
  // We preserve this distinction in the view so that the renderer can
  // present the installation independently of what happens to the
  // history.
  //
  // Note that a loaded history with no releases is represented as
  // such. An empty list would be an ambiguous way of representing the
  // absence of a history since we would have no way of telling whether
  // we have actually obtained one.
  //
  switch (h.kind)
  {
    case "loading": return {kind: h.kind};

    case "failed":  return {kind: h.kind, failure: copy_failure (h.failure)};

    // Each entry in the history has been prepared as a choice that the
    // user may refer to in a subsequent intent. The renderer only needs
    // the presentation of that choice (see present_release()).
    //
    // Keep the order in which the machine has prepared these choices.
    //
    case "loaded":  return {kind:     h.kind,
                            releases: h.releases.map (present_release)};

    default:        return unreachable (h);
  }
}

// Return the progress of the download. If we haven't received a progress
// report yet, come up with an initial value based on what we know about
// the installation.
//
function
progress_of (i: installation,
             r: download_progress | null): download_progress
{
  // Once we have received a report, the download operation is in a
  // position to tell us how much work remains in the current phase.
  // Use its account of the progress from that point onwards.
  //
  // Note that this function is an internal helper of present(). The
  // caller still has to construct the corresponding part of the view
  // from the returned value.
  //
  if (r !== null)
    return r;

  // There is a short period between entering the downloading phase
  // of the machine and receiving the first progress report from the
  // operation. We would still like to be able to show the download
  // during this period, especially since we already know something
  // about the work it will have to do.
  //
  // The download starts with the Steam depots. At this point we have
  // the planned size of each depot in the installation and can use
  // their sum as the initial total.
  //
  // Note that this is provisional progress. For example, the operation
  // may be able to account for some of the depot data that is already
  // present on disk. We will know about this once the operation sends
  // us its first report.
  //
  // @@ It is probably worth checking what the operation reports as the
  //    total in the presence of reusable depot data. Ideally, receiving
  //    the first report should not cause a surprising change in the
  //    total we have been showing up to this point.
  //
  return {
    step:  "fetching",
    phase: "depots",
    done:  0,
    total: i.depots.reduce ((n, d) => n + d.size, 0),
  };
}

export function
present_progress (r: download_progress): progress
{
  return r.step === "fetching"
    ? {step: r.step, done: r.done, total: r.total}
    : {step: r.step, done: r.total, total: r.total};
}

// Return the presentation of a release that the machine has made
// available as a choice.
//
function
present_release (r: offered_release): release
{
  // An offered release associates an entry from the release history
  // with an identifier by which the renderer can refer to it.
  //
  // We give the renderer enough information to tell the user which
  // release this is. Should the user subsequently select it, the
  // machine will recover the corresponding history entry from the
  // offered releases using the identifier.
  //
  // In particular, any information in the history entry that we need
  // to resolve the contents of the release stays on the main process
  // side.
  //
  return {id: r.id, version: r.entry.version, published_ms: r.entry.date_ms};
}

// Return the part of the view common to ready and the phases that we can
// enter as a result of an intent accepted in ready.
//
// The result is constructed entirely here and can be spread into the
// corresponding view by the caller.
//
function
present_ready (f: ready_fields): ready_view_fields
{
  // There are several parts of the installation from which we derive
  // what we show in the ready view. The installation describes the
  // game that we are managing, with its target describing the release
  // that the installation is meant to correspond to.
  //
  // Some of the information we present comes from work we have done
  // since establishing the installation. For example, we may have
  // obtained the release history or checked whether the shortcuts the
  // user requested are still present.
  //
  // Keep all of this together in the view so that the renderer can
  // present the machine's current account of the installation without
  // having to accumulate information from earlier views.
  //
  const i  = f.installation;
  const tg = i.target;

  // Note that what we want to show here is the user's choice of
  // shortcuts as recorded in the installation. A shortcut may have
  // disappeared since we created it (for example, the user could have
  // deleted it from their desktop), but this doesn't in itself change
  // their recorded choice.
  //
  // We have a separate indication of whether the requested shortcuts
  // are missing, which we will include in the view below.
  //
  const w = i.shortcuts.wanted;

  return {
    // The channel and version come from the installation's target.
    // These describe the release selected for this installation and
    // stay meaningful independently of the state of the release
    // history.
    //
    // In particular, we shouldn't need to successfully obtain the
    // history before we can tell the user which version they have
    // installed.
    //
    channel:           tg.channel,
    version:           tg.version,

    // The identifier allows the renderer to identify the installed
    // release when presenting the available release choices.
    //
    installed:         f.installed,

    // If the installation is being held at a release, provide enough
    // information to present that release to the user independently
    // of the release history we happen to have at the moment.
    //
    // Note that the identifier used here is that of the installed
    // release. This relies on the machine maintaining the correspondence
    // between the installed release and the hold for any phase from
    // which we can get here.
    //
    // @@ Check whether this correspondence can temporarily cease to
    //    hold during an update that establishes or removes a hold.
    //    In particular, present_ready() is called for updating as
    //    well as ready.
    //
    held:              tg.hold === null
      ? null
      : {id:           f.installed,
         version:      tg.hold.version,
         published_ms: tg.hold.date_ms},

    // As discussed above, these are the shortcuts that the user wants
    // to have. The presence of a shortcut on the system is accounted
    // for separately.
    //
    shortcuts:         {desktop: w.desktop, menu: w.menu, steam: w.steam},

    // What we currently know about the presence of Steam determines
    // how the renderer can present the Steam shortcut choice.
    //
    steam_installed:   f.steam_installed,

    // The check for missing shortcuts is performed separately and may
    // not have completed yet. Pass on its current status so that the
    // renderer can present what we actually know at this point.
    //
    // There should be no need for the renderer to inspect the system
    // itself to establish whether the shortcuts are present.
    //
    missing_shortcuts: f.missing.status,

    // The history may still be loading or we may have failed to obtain
    // it. Neither prevents us from constructing the rest of the ready
    // view (see present_history()).
    //
    history:           present_history (f.history),

    // The root is the location of the game installation that we are
    // presenting to the user. Recall that Xi itself is installed
    // separately from the game it manages.
    //
    root:              i.root,
  };
}
