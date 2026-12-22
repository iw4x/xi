import {
  Channel,
  Location,
  NoGame,
  Shortcuts,
  SignIn,
  SteamGuard,
  Welcome,
} from "./onboarding";

import {
  PlayFailed,
  Splash,
} from "./play";

import {
  QrFailed,
  SignInQr,
} from "./qr";

import {
  Ready,
} from "./ready";

import {
  Damaged,
  Download,
  Failed,
  HandoverFailed,
  InstallXi,
  NoSpace,
  RateLimited,
  Repair,
  Unreadable,
  Unsupported,
  Waiting,
} from "./status";

import type {
  ReactNode,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  view,
} from "../shared/view";

// Render the page corresponding to the current view.
//
export function
App ({v, send}: {readonly v: view; readonly send: send}): ReactNode
{
  // The view we get from the main process already tells us where we are in
  // the life of the application. All we have to do here is figure out which
  // page to render for it. In particular, there is no notion of navigating
  // from one page to another on the renderer side. If the user presses the
  // Back button, for example, we send the corresponding intent and render
  // whatever view comes back from the main process.
  //
  // Note that several views may end up being rendered by the same component.
  // The idea is that if, from the user's perspective, we are still on the
  // same page doing much the same thing, then we should keep that page
  // mounted and let it deal with the change of view internally.
  //
  switch (v.kind)
  {
    // These are the pages on which we need something from the user before
    // we can proceed with the installation. Each gets its own component
    // and can keep whatever transient form state it needs for as long as
    // we stay on that page.
    //
    // Note that once we leave, say, the sign-in page, its component state
    // goes away with it. If we subsequently come back to it, whatever the
    // main process wants us to know about the previous attempt will be in
    // the new view.
    //
    case "welcome":            return <Welcome v={v} send={send} />;
    case "sign_in":            return <SignIn v={v} send={send} />;
    case "steam_guard":        return <SteamGuard v={v} send={send} />;
    case "signing_in_qr":      return <SignInQr v={v} send={send} />;
    case "qr_failed":          return <QrFailed v={v} send={send} />;
    case "no_game":            return <NoGame v={v} send={send} />;
    case "channel":            return <Channel v={v} send={send} />;
    case "location":           return <Location v={v} send={send} />;
    case "shortcuts":          return <Shortcuts v={v} send={send} />;

    // As far as the user is concerned, pausing a download doesn't take
    // them away from the download page. In fact, between asking for a
    // pause and the download actually being paused, we may still have
    // some work to finish on the main process side.
    //
    // So keep rendering Download throughout and let it present the
    // appropriate state of the download. The distinction between pausing
    // and paused is significant since it is the main process that gets
    // to tell us when we can resume the download.
    //
    case "downloading":
    case "pausing":
    case "paused":             return <Download v={v} send={send} />;

    // The same arrangement for the check at start putting files back.
    //
    case "repairing":
    case "repair_pausing":
    case "repair_paused":      return <Repair v={v} send={send} />;

    // We have arrived at a point where continuing along the normal path
    // may require some intervention on the part of the user. What can
    // be done about it depends on the view we received.
    //
    // For example, the main process may have found an installation on
    // disk which it cannot make sense of. From the renderer's point of
    // view, there isn't much else to find out about it. We have enough
    // information in the view to explain what happened and offer whatever
    // course of action is appropriate for that particular situation.
    //
    // @@ Some of these pages may turn out to have enough in common to
    //    warrant factoring out more of their presentation. For now keep
    //    the distinction here so that it is apparent which page the user
    //    gets in each of these cases.
    //
    case "failed":             return <Failed v={v} send={send} />;
    case "unreadable":         return <Unreadable v={v} send={send} />;
    case "handover_failed":    return <HandoverFailed v={v} send={send} />;
    case "rate_limited":       return <RateLimited v={v} send={send} />;
    case "no_space":           return <NoSpace v={v} send={send} />;
    case "unsupported":        return <Unsupported v={v} send={send} />;
    case "damaged":            return <Damaged v={v} send={send} />;

    // Installing Xi itself is a somewhat different affair from installing
    // the game. We may have started from a copy of Xi which still needs
    // to be installed on this machine before we can get on with the game
    // installation.
    //
    // Keep this part separate from the game installation pages. From
    // their perspective, getting Xi installed is something that has
    // already been taken care of by the time we get to them.
    //
    case "install_xi":         return <InstallXi v={v} send={send} />;

    // Once we have an installation to manage, Ready becomes the page on
    // which the user spends most of their time. It is quite natural for
    // the user to remain on this page after asking us to do something to
    // the installation (change the shortcuts, for example).
    //
    // Note that the name of the component is somewhat historical in the
    // sense that an installation being presented by Ready needn't actually
    // be ready for use at this particular moment. The component gets the
    // more precise view and can adjust what it presents and what the user
    // can do accordingly.
    //
    case "ready":
    case "updating":
    case "changing_shortcuts":
    case "removing":           return <Ready v={v} send={send} />;

    // Here we are waiting for the main process to get to a point where it
    // has something else for us to present. Some of these views may be
    // quite short-lived (committing, for example). Others may stick
    // around for a good deal longer depending on what we find on disk.
    //
    // There is no need for us to know how far along we are in the overall
    // operation or what view is supposed to follow. In fact, we may end
    // up on one of the failure pages above, in which case any assumptions
    // we made here about where we were going would have been wrong.
    //
    // For now a common waiting page suffices for all of these cases. It
    // still gets the actual view so that it can explain to the user what
    // we are currently waiting for.
    //
    // @@ We may eventually want something more elaborate for some of
    //    the longer-running operations (verifying comes to mind).
    //
    case "installing_xi":
    case "handing_over":
    case "signing_in":
    case "checking_ownership":
    case "resolving":
    case "committing":
    case "restoring":
    case "finishing":
    case "recovering":
    case "verifying":
    case "closing":            return <Waiting v={v} send={send} />;

    // Starting Xi to play the game takes us through a slightly different
    // sequence of views. Normally the user expects to see the game in a
    // moment and has little interest in what Xi has to do to get it
    // started.
    //
    // Keep the same splash component mounted for the duration of this
    // sequence. This way, for example, going from checking for an update
    // to actually applying one can be presented as a change in what the
    // splash is telling the user without replacing the whole thing.
    //
    // Note that asking the main process to start the game doesn't mean
    // we are necessarily done with the splash yet. There is still the
    // matter of closing Xi, during which we may get another view.
    //
    case "play_checking":
    case "play_updating":
    case "launching":
    case "play_closing":       return <Splash v={v} send={send} />;

    // Something went wrong getting the game started. Since the user may
    // have started Xi with the sole intention of playing the game, we
    // need a way to explain the failure without assuming they have seen
    // any of the installation management pages.
    //
    case "play_failed":        return <PlayFailed v={v} send={send} />;
  }

  // Note that there is deliberately no default case in the switch above.
  // If we add another kind of view to the shared contract, we want the
  // compiler to make us come here and decide how it is to be presented.
  //
}
