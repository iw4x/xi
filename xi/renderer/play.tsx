import {
  Code,
  Page,
  Progress,
  failure_text,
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
} from "../shared/view";

// Play mode's pages, the canvas's splash: the logo and what is happening to
// the client the user asked for, and on a failure, what they can do.
//

// The client's name, as the user knows it.
//
const names: {readonly [c in client]: string} = {
  iw4x:    "IW4x",
  iw4x_mm: "IW4x (mm)",
};

export function
Splash ({v, send}: {
  readonly v: view_of<"play_checking" | "play_updating" | "launching" |
                      "play_closing">;
  readonly send: send;
}): ReactNode
{
  const name = names[v.client];

  return (
    <Page send={send}>
      <h1 className="logo">IW<span>4</span>x</h1>
      {v.kind === "play_checking" &&
        <p className="lead">Checking for updates</p>}
      {v.kind === "play_updating" &&
        <>
          <p className="lead">Updating {name}</p>
          <Progress p={v.progress} />
        </>}
      {v.kind === "launching" && <p className="lead">Starting {name}</p>}
      {v.kind === "play_closing" && <p className="lead">Closing</p>}
    </Page>
  );
}

export function
PlayFailed ({v, send}: {readonly v: view_of<"play_failed">;
                        readonly send: send}): ReactNode
{
  return (
    <Page send={send}>
      <h1 className="logo">IW<span>4</span>x</h1>
      <p className="lead">{failure_text (v.failure)}</p>
      {v.play_anyway &&
        <p className="note">You can still play the version you have.</p>}
      <Code f={v.failure} />
      <div className="actions">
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
    </Page>
  );
}
