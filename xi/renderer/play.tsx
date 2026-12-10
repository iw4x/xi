import {
  SmallIcon,
  Spinner,
} from "./icons";

import {
  Bar,
  Code,
  Wordmark,
  failure_text,
  format_left,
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
  client,
  failure,
} from "../shared/view";

// Play mode's pages, the splash boards: a small window with the wordmark
// and what is happening to the client the user asked for, and on a
// failure, what they can do.
//

// The client's name, as the user knows it.
//
const names: {readonly [c in client]: string} = {
  iw4x:    "IW4x",
  iw4x_mm: "IW4x (mm)",
};

function
Shell ({send, children}: {readonly send:     send;
                          readonly children: ReactNode}): ReactNode
{
  return (
    <div className="splash">
      <button type="button"
        className="round close"
        aria-label="Close"
        onClick={() => {send ({kind: "request_close"});}}>
        <SmallIcon icon="close" />
      </button>
      <div className="column" data-content="">
        <Wordmark size="small" />
        {children}
      </div>
    </div>
  );
}

export function
Splash ({v, send}: {
  readonly v: view_of<"play_checking" | "play_updating" | "launching" |
                      "play_closing">;
  readonly send: send;
}): ReactNode
{
  const name = names[v.client];
  const left = useEstimate (v.kind === "play_updating" ? v.progress : null,
                            Date.now);

  switch (v.kind)
  {
    case "play_checking":
      return (
        <Shell send={send}>
          <p className="status" role="status">Checking for updates</p>
          <Spinner size="small" />
        </Shell>
      );
    case "play_updating":
      return (
        <Shell send={send}>
          <p className="status" role="status">Updating {name}</p>
          <Bar p={v.progress}
            label={`Updating ${name}`}
            size="small"
            {...(left === null ? {} : {extra: format_left (left)})} />
        </Shell>
      );
    case "launching":
      return (
        <Shell send={send}>
          <p className="status" role="status">Starting {name}</p>
          <Spinner size="small" />
        </Shell>
      );
    case "play_closing":
      return (
        <Shell send={send}>
          <p className="status" role="status">Closing</p>
          <Spinner size="small" />
        </Shell>
      );
  }
}

// Return what to say about the failure, which a network failure says in
// its own words, since the version the user has may still play.
//
function
play_failure_text (f: failure, play_anyway: boolean): string
{
  if (f.class === "network")
    return play_anyway
      ? "Xi can't reach the internet to check for updates. You can still " +
        "play the version you have."
      : "Xi can't reach the internet. Check your connection and try again.";

  return play_anyway
    ? `${failure_text (f)} You can still play the version you have.`
    : failure_text (f);
}

export function
PlayFailed ({v, send}: {readonly v: view_of<"play_failed">;
                        readonly send: send}): ReactNode
{
  return (
    <Shell send={send}>
      <p className="message">{play_failure_text (v.failure, v.play_anyway)}</p>
      {v.failure.class === "other" && <Code f={v.failure} />}
      <div className="actions small">
        <button type="button"
          className="pill"
          onClick={() => {send ({kind: "retry"});}}>
          Try again
        </button>
        {v.play_anyway &&
          <button type="button"
            className="pill primary"
            onClick={() => {send ({kind: "play_anyway"});}}>
            Play anyway
          </button>}
      </div>
    </Shell>
  );
}
