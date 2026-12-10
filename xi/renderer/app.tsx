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

// The page for the view.
//
export function
App ({v, send}: {readonly v: view; readonly send: send}): ReactNode
{
  switch (v.kind)
  {
    case "welcome":            return <Welcome v={v} send={send} />;
    case "sign_in":            return <SignIn v={v} send={send} />;
    case "steam_guard":        return <SteamGuard v={v} send={send} />;
    case "no_game":            return <NoGame v={v} send={send} />;
    case "channel":            return <Channel v={v} send={send} />;
    case "location":           return <Location v={v} send={send} />;
    case "shortcuts":          return <Shortcuts v={v} send={send} />;

    case "downloading":
    case "pausing":
    case "paused":             return <Download v={v} send={send} />;

    case "failed":             return <Failed v={v} send={send} />;
    case "unreadable":         return <Unreadable v={v} send={send} />;
    case "handover_failed":    return <HandoverFailed v={v} send={send} />;
    case "rate_limited":       return <RateLimited v={v} send={send} />;
    case "no_space":           return <NoSpace v={v} send={send} />;
    case "unsupported":        return <Unsupported v={v} send={send} />;
    case "damaged":            return <Damaged v={v} send={send} />;
    case "install_xi":         return <InstallXi v={v} send={send} />;

    case "ready":
    case "updating":
    case "changing_shortcuts":
    case "removing":           return <Ready v={v} send={send} />;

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

    case "play_checking":
    case "play_updating":
    case "launching":
    case "play_closing":       return <Splash v={v} send={send} />;
    case "play_failed":        return <PlayFailed v={v} send={send} />;
  }
}
