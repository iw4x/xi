import {
  useState,
} from "react";

import {
  Places,
} from "./onboarding";

import {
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
  channel,
} from "../shared/intent";

import type {
  ready_fields,
} from "../shared/view";

// The installed game: what is installed, and the settings the user can
// change from here (the channel, the release to hold, the shortcuts) and
// the removal. While something runs, the page shows it and the settings
// wait.
//

type ready_view = view_of<"ready" | "updating" | "changing_shortcuts" |
                          "removing">;

const channel_names: Readonly<Record<channel, string>> = {
  stable:  "Stable",
  nightly: "Nightly",
  devel:   "Development",
};

const all_channels: readonly channel[] = ["stable", "nightly", "devel"];

// Return the date the way the user's locale writes it.
//
function
format_date (ms: number): string
{
  return new Date (ms).toLocaleDateString (undefined, {dateStyle: "medium"});
}

function
Activity ({v}: {readonly v: ready_view}): ReactNode
{
  switch (v.kind)
  {
    case "ready":
      return null;
    case "updating":
      return (
        <>
          <p className="lead">Updating IW4x</p>
          <Progress p={v.progress} />
        </>
      );
    case "changing_shortcuts":
      return <p className="lead">Changing your shortcuts…</p>;
    case "removing":
      return <p className="lead">Removing IW4x…</p>;
  }
}

function
Updates ({v, send, busy}: {readonly v:    ready_fields;
                           readonly send: send;
                           readonly busy: boolean}): ReactNode
{
  const [selected, set_selected] = useState (v.channel);

  return (
    <section>
      <h2>Updates</h2>
      <div className="list" role="radiogroup" aria-label="Updates">
        {all_channels.map ((c) =>
          <button key={c}
            type="button"
            className="row"
            role="radio"
            aria-checked={c === selected}
            disabled={busy}
            onClick={() => {set_selected (c);}}>
            <span className="mark" />
            <span className="grow">
              <span className="title">{channel_names[c]}</span>
            </span>
          </button>)}
      </div>
      <div className="actions">
        <button type="button"
          className="pill"
          disabled={busy || selected === v.channel}
          onClick={() =>
          {
            send ({kind: "switch_channel", channel: selected});
          }}>
          Switch to {channel_names[selected]}
        </button>
      </div>
    </section>
  );
}

function
Versions ({v, send, busy}: {readonly v:    ready_fields;
                            readonly send: send;
                            readonly busy: boolean}): ReactNode
{
  const h = v.history;

  return (
    <section>
      <h2>Version</h2>
      {h.kind === "loading" && <p className="lead">Loading releases…</p>}
      {h.kind === "failed" &&
        <p className="lead">{failure_text (h.failure)}</p>}
      {h.kind === "loaded" &&
        <div className="list">
          {h.releases.map ((r) =>
            <div key={r.id} className="row">
              <span className="grow">
                <span className="title">{r.version}</span>
                <span className="subtitle">{format_date (r.published_ms)}</span>
              </span>
              {r.id === v.installed
                ? <span className="subtitle">Installed</span>
                : <button type="button"
                  className="pill"
                  disabled={busy}
                  onClick={() =>
                  {
                    send ({kind: "hold_release", release: r.id});
                  }}>
                  Install
                </button>}
            </div>)}
        </div>}
    </section>
  );
}

function
ShortcutSettings ({v, send, busy}: {readonly v:    ready_fields;
                                    readonly send: send;
                                    readonly busy: boolean}): ReactNode
{
  const [choice, set_choice] = useState (v.shortcuts);
  const changed = choice.desktop !== v.shortcuts.desktop ||
                  choice.menu !== v.shortcuts.menu ||
                  choice.steam !== v.shortcuts.steam;

  return (
    <section>
      <h2>Shortcuts</h2>
      {v.missing_shortcuts === "some" &&
        <p className="note warning">
          Some of your shortcuts are missing. Apply puts them back.
        </p>}
      <Places choice={choice}
        set_choice={set_choice}
        steam_installed={v.steam_installed}
        disabled={busy} />
      <div className="actions">
        <button type="button"
          className="pill"
          disabled={busy ||
                          (!changed && v.missing_shortcuts !== "some")}
          onClick={() =>
          {
            send ({kind:    "change_shortcuts",
                   desktop: choice.desktop,
                   menu:    choice.menu,
                   steam:   choice.steam && v.steam_installed});
          }}>
          Apply
        </button>
      </div>
    </section>
  );
}

function
Removal ({v, send, busy}: {readonly v:    ready_fields;
                           readonly send: send;
                           readonly busy: boolean}): ReactNode
{
  const [asking, set_asking]     = useState (false);
  const [settings, set_settings] = useState (false);

  if (!asking)
    return (
      <section>
        <h2>Remove</h2>
        <div className="actions">
          <button type="button"
            className="pill danger"
            disabled={busy}
            onClick={() => {set_asking (true);}}>
            Remove IW4x…
          </button>
        </div>
      </section>
    );

  return (
    <section>
      <h2>Remove IW4x?</h2>
      <p className="lead">
        This deletes the whole folder below, with Modern Warfare 2, IW4x and
        anything else in it, and the shortcuts Xi made.
      </p>
      <p className="path">{v.root}</p>
      <div className="list">
        <label className="row">
          <span className="grow">
            <span className="title">Also remove Xi's settings</span>
            <span className="subtitle">Including the saved Steam sign-in.</span>
          </span>
          <input type="checkbox"
            checked={settings}
            onChange={(e) => {set_settings (e.target.checked);}} />
        </label>
      </div>
      <div className="actions">
        <button type="button"
          className="pill"
          onClick={() => {set_asking (false);}}>
          Cancel
        </button>
        <button type="button"
          className="pill danger"
          disabled={busy}
          onClick={() => {send ({kind: "remove_xi", settings});}}>
          Remove
        </button>
      </div>
    </section>
  );
}

export function
Ready ({v, send}: {readonly v: ready_view; readonly send: send}): ReactNode
{
  const busy = v.kind !== "ready";

  return (
    <Page send={send} width="wide">
      <h1>IW4x is ready</h1>
      <p className="lead">
        {v.held === null
          ? `Version ${v.version} on ${channel_names[v.channel]}.`
          : `Held at version ${v.held.version} on ${
            channel_names[v.channel]}.`}
      </p>
      <Activity v={v} />
      <div className="sections">
        <Updates v={v} send={send} busy={busy} />
        <Versions v={v} send={send} busy={busy} />
        <ShortcutSettings v={v} send={send} busy={busy} />
        <Removal v={v} send={send} busy={busy} />
      </div>
    </Page>
  );
}
