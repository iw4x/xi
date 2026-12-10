import {
  Bar,
  Busy,
  Code,
  Head,
  Note,
  Page,
  failure_text,
  format_left,
  format_size,
  useEstimate,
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
  const left = useEstimate (v.kind === "downloading" ? v : null, Date.now);

  const lead = v.kind === "paused"
    ? "Paused"
    : left !== null
      ? format_left (left)
      : v.phase === "depots"
        ? "Downloading Modern Warfare 2"
        : "Installing IW4x";

  return (
    <Page send={send}>
      <Head icon="wordmark" title="Getting your game ready" lead={lead} />
      <Bar p={v} label="Installing Modern Warfare 2 and IW4x" />
      <Note kind="info">
        It's safe to close Xi. It will finish installing when you open it
        again.
      </Note>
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

// A failure, with its icon, its words, and its ways forward: the code and
// Get help for what Xi didn't expect, and for the network and a full drive,
// that nothing is lost.
//
interface way
{
  readonly label:   string;
  readonly primary: boolean;
  readonly send:    () => void;
}

// The cause is the failure, and a lack of space that the machine measured,
// which has no code.
//
type cause = failure | "no_space";

function
class_of (c: cause): failure["class"]
{
  return c === "no_space" ? "no_space" : c.class;
}

function
Failure ({send,
          title,
          c,
          lead,
          ways}: {readonly send:  send;
                  readonly title: string;
                  readonly c:     cause;
                  readonly lead?: string;
                  readonly ways:  readonly way[]}): ReactNode
{
  const k    = class_of (c);
  const icon = k === "network" ? "offline" : k === "no_space" ? "full"
    : "error";

  return (
    <Page send={send} width={480}>
      <Head icon={icon}
        title={title}
        lead={lead ?? (c === "no_space" ? "" : failure_text (c))} />
      {k === "network" &&
        <Note kind="info">
          Nothing is lost. Installing will continue once you're back online.
        </Note>}
      {k === "no_space" &&
        <Note kind="info">
          Nothing is lost. Installing will continue once there's enough
          space.
        </Note>}
      {c !== "no_space" && (k === "other" || k === "in_use") &&
        <Code f={c} />}
      <div className="actions">
        {k === "other" &&
          <a className="pill"
            href="https://forum.iw4x.io/"
            target="_blank"
            rel="noreferrer">
            Get help
          </a>}
        {ways.map ((w) =>
          <button key={w.label}
            type="button"
            className={w.primary ? "pill primary" : "pill"}
            onClick={w.send}>
            {w.label}
          </button>)}
      </div>
    </Page>
  );
}

export function
Failed ({v, send}: props<"failed">): ReactNode
{
  const title = v.failure.class === "network"
    ? "No internet connection"
    : "Something went wrong";

  const lead = v.failure.class === "network"
    ? "Xi needs the internet to install IW4x. Please check your network " +
      "connection and try again."
    : undefined;

  return (
    <Failure send={send}
      title={title}
      c={v.failure}
      {...(lead === undefined ? {} : {lead})}
      ways={[{label:   "Try again",
              primary: true,
              send:    (): void => {send ({kind: "retry"});}}]} />
  );
}

export function
Unreadable ({v, send}: props<"unreadable">): ReactNode
{
  return (
    <Failure send={send}
      title="Xi couldn't read its settings"
      c={v.failure}
      ways={[{label:   "Try again",
              primary: true,
              send:    (): void => {send ({kind: "retry"});}}]} />
  );
}

export function
HandoverFailed ({v, send}: props<"handover_failed">): ReactNode
{
  return (
    <Failure send={send}
      title="Xi couldn't start"
      lead={"The installed Xi didn't start. Repairing it installs this " +
            "copy in its place."}
      c={v.failure}
      ways={[{label:   "Repair Xi",
              primary: true,
              send:    (): void => {send ({kind: "repair_xi"});}}]} />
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
    <Page send={send} width={480}>
      <Head icon="error"
        title="Steam needs a break"
        lead={"Steam has limited downloads for a while. This can happen " +
              "when Steam recently installed or updated Modern Warfare 2."} />
      <Note kind="info">
        {v.retry_at_ms !== null && !v.retry_available
          ? "Nothing is lost. You can try again in " +
            `${format_wait (v.retry_at_ms, Date.now ())}.`
          : "Nothing is lost. Installing continues where it stopped."}
      </Note>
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
    <Failure send={send}
      title="Not enough space"
      lead={`Your drive is full. Xi needs about ${format_size (short)} more ` +
            `to finish on ${v.location}. Please free up some space and try ` +
            "again."}
      c="no_space"
      ways={[{label:   "Choose another location",
              primary: false,
              send:    (): void => {send ({kind: "change_location"});}},
             {label:   "Try again",
              primary: true,
              send:    (): void => {send ({kind: "retry"});}}]} />
  );
}

export function
Unsupported ({send}: props<"unsupported">): ReactNode
{
  return (
    <Page send={send} width={480}>
      <Head icon="error"
        title="Xi needs an update"
        lead={"Your installation was set up by a newer version of Xi. " +
              "Install the latest Xi to carry on."} />
    </Page>
  );
}

export function
Damaged ({v, send}: props<"damaged">): ReactNode
{
  return (
    <Page send={send} width={560}>
      <Head icon="error"
        title="Xi's settings were damaged"
        lead={"Xi kept a copy of them, and can start over with a new " +
              "installation."} />
      <Note kind="info">
        <span className="selectable path">{v.kept}</span>
      </Note>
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
InstallXi ({send}: props<"install_xi">): ReactNode
{
  return (
    <Page send={send}>
      <Head icon="wordmark"
        title="Add Xi to your applications"
        lead={"Xi moves itself into your home folder and shows up in your " +
              "applications menu. It keeps itself up to date there."} />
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
      return <Busy send={send}
        title="Checking your library"
        lead="Looking for Modern Warfare 2 in your Steam library." />;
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
