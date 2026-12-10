import {
  Busy,
  Code,
  Page,
  Progress,
  failure_text,
  format_size,
} from "./parts";

import type {
  ReactNode,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  view_of,
} from "./onboarding";

import type {
  failure,
  view,
} from "../shared/view";

// The pages that report: what is happening, how far the download is, and
// what went wrong, with what the user can do about it.
//

interface props<k extends view["kind"]>
{
  readonly v:    view_of<k>;
  readonly send: send;
}

export function
Download ({v, send}: props<"downloading" | "pausing" | "paused">): ReactNode
{
  const what = v.phase === "depots"
    ? "Downloading Modern Warfare 2"
    : "Installing IW4x";

  return (
    <Page send={send}>
      <h1>Getting your game ready</h1>
      <p className="lead">
        {v.kind === "paused" ? "Paused" : what}
      </p>
      <Progress p={v} />
      <div className="actions">
        {v.kind === "paused"
          ? <button type="button"
            className="pill primary"
            onClick={() => {send ({kind: "resume"});}}>
            Resume
          </button>
          : <button type="button"
            className="pill"
            disabled={v.kind === "pausing"}
            onClick={() => {send ({kind: "pause"});}}>
            {v.kind === "pausing" ? "Pausing…" : "Pause"}
          </button>}
      </div>
    </Page>
  );
}

// A failure with one way forward.
//
function
Failure ({send,
          title,
          f,
          lead,
          action}: {readonly send:   send;
                    readonly title:  string;
                    readonly f:      failure;
                    readonly lead?:  string;
                    readonly action: {readonly label: string;
                                      readonly send:  () => void} | null})
  : ReactNode
{
  return (
    <Page send={send}>
      <h1>{title}</h1>
      <p className="lead">{lead ?? failure_text (f)}</p>
      <Code f={f} />
      {action !== null &&
        <div className="actions">
          <button type="button"
            className="pill primary"
            onClick={action.send}>
            {action.label}
          </button>
        </div>}
    </Page>
  );
}

export function
Failed ({v, send}: props<"failed">): ReactNode
{
  return (
    <Failure send={send}
      title={v.failure.class === "network"
        ? "No internet connection"
        : "Something went wrong"}
      f={v.failure}
      action={{label: "Try again",
               send:  () => {send ({kind: "retry"});}}} />
  );
}

export function
Unreadable ({v, send}: props<"unreadable">): ReactNode
{
  return (
    <Failure send={send}
      title="Xi couldn't read its settings"
      f={v.failure}
      action={{label: "Try again",
               send:  () => {send ({kind: "retry"});}}} />
  );
}

export function
HandoverFailed ({v, send}: props<"handover_failed">): ReactNode
{
  return (
    <Failure send={send}
      title="Xi couldn't start"
      lead={"The installed Xi didn't start. Repairing it installs " +
                   "this copy in its place."}
      f={v.failure}
      action={{label: "Repair Xi",
               send:  () => {send ({kind: "repair_xi"});}}} />
  );
}

// Return how long until the time, roughly, for a person to wait.
//
export function
format_wait (at_ms: number, now_ms: number): string
{
  const minutes = Math.ceil ((at_ms - now_ms) / 60_000);

  if (minutes <= 1)
    return "about a minute";

  if (minutes < 60)
    return `about ${String (minutes)} minutes`;

  const hours = Math.round (minutes / 60);
  return hours === 1 ? "about an hour" : `about ${String (hours)} hours`;
}

export function
RateLimited ({v, send}: props<"rate_limited">): ReactNode
{
  return (
    <Page send={send}>
      <h1>Steam needs a break</h1>
      <p className="lead">
        Steam has temporarily limited further download requests. This can
        happen when Steam has recently installed Modern Warfare 2, and also
        when it has recently updated it. Your installation progress has
        been saved.
      </p>
      {v.retry_at_ms !== null && !v.retry_available &&
        <p className="note">
          You can try again in {format_wait (v.retry_at_ms, Date.now ())}.
        </p>}
      <div className="actions">
        <button type="button"
          className="pill primary"
          disabled={!v.retry_available}
          onClick={() => {send ({kind: "retry"});}}>
          Try again
        </button>
      </div>
    </Page>
  );
}

export function
NoSpace ({v, send}: props<"no_space">): ReactNode
{
  const short = Math.max (0, v.required_size - v.free_size);

  return (
    <Page send={send}>
      <h1>Not enough space</h1>
      <p className="lead">
        Free {format_size (short)} more on the drive and try again. You can
        also choose another location.
      </p>
      <p className="path">{v.location}</p>
      <div className="actions">
        <button type="button"
          className="pill"
          onClick={() => {send ({kind: "change_location"});}}>
          Choose another location
        </button>
        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "retry"});}}>
          Try again
        </button>
      </div>
    </Page>
  );
}

export function
Unsupported ({send}: props<"unsupported">): ReactNode
{
  return (
    <Page send={send}>
      <h1>Xi needs an update</h1>
      <p className="lead">
        Your installation was set up by a newer version of Xi. Install the
        latest Xi to carry on.
      </p>
    </Page>
  );
}

export function
Damaged ({v, send}: props<"damaged">): ReactNode
{
  return (
    <Page send={send}>
      <h1>Xi's settings were damaged</h1>
      <p className="lead">
        Xi kept a copy of them, and can start over with a new installation.
      </p>
      <p className="path">{v.kept}</p>
      <div className="actions">
        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "start_over"});}}>
          Start over
        </button>
      </div>
    </Page>
  );
}

export function
InstallXi ({v, send}: props<"install_xi">): ReactNode
{
  return (
    <Page send={send}>
      <h1>Add Xi to your applications</h1>
      <p className="lead">
        Xi installs itself first, so your shortcuts keep working wherever
        this file goes.
      </p>
      <p className="path">{v.destination}</p>
      <div className="actions">
        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "install_xi"});}}>
          Add to applications
        </button>
      </div>
    </Page>
  );
}

// The pages that only wait, by the view's kind.
//
export function
Waiting ({v, send}: props<
  | "installing_xi" | "handing_over" | "signing_in" | "checking_ownership"
  | "resolving" | "committing" | "restoring" | "finishing" | "recovering"
  | "verifying" | "closing">): ReactNode
{
  switch (v.kind)
  {
    case "installing_xi":
      return <Busy send={send} title="Adding Xi to your applications" />;
    case "handing_over":
      return <Busy send={send} title="Starting Xi" />;
    case "signing_in":
      return <Busy send={send}
        title="Signing in to Steam"
        lead={`As ${v.account}.`} />;
    case "restoring":
      return <Busy send={send}
        title="Signing in to Steam"
        lead={`As ${v.account}, to carry on with the download.`} />;
    case "checking_ownership":
      return <Busy send={send} title="Checking your library" />;
    case "resolving":
      return <Busy send={send}
        title="Finding the latest release"
        lead={`On the ${v.channel} channel.`}
        back />;
    case "committing":
      return <Busy send={send} title="Getting ready to download" />;
    case "finishing":
      return <Busy send={send} title="Finishing up" />;
    case "recovering":
      return <Busy send={send} title="Finishing an earlier change" />;
    case "verifying":
      return <Busy send={send} title="Checking your files" />;
    case "closing":
      return <Busy send={send} title="Closing" />;
  }
}
