import {
  useState,
} from "react";

import {
  Code,
  Page,
  format_size,
} from "./parts";

import type {
  ReactNode,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  channel,
  drive_id,
} from "../shared/intent";

import type {
  shortcut_choice,
  sign_in_failure,
  view,
} from "../shared/view";

// The onboarding's forms, from the welcome to the choice of shortcuts.
// What a form holds stays in it until it is sent, and the page starts
// afresh with each view that asks again (the app keys it by generation).
//

export type view_of<k extends view["kind"]> = Extract<view, {kind: k}>;

interface props<k extends view["kind"]>
{
  readonly v:    view_of<k>;
  readonly send: send;
}

export function
Welcome ({send}: props<"welcome">): ReactNode
{
  return (
    <Page send={send}>
      <h1 className="logo">IW<span>4</span>x</h1>
      <h1>Let's get your game ready</h1>
      <p className="lead">Xi will install Modern Warfare 2 and IW4x for you.</p>
      <p className="note">
        You'll need Modern Warfare 2 in your Steam library.
      </p>
      <div className="actions">
        <button type="button"
          className="pill"
          onClick={() => {send ({kind: "request_close"});}}>
          Not now
        </button>
        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "begin"});}}>
          Sign in to Steam
        </button>
      </div>
    </Page>
  );
}

// Return what to say about the last sign-in, which didn't get through.
//
function
sign_in_text (f: sign_in_failure): string
{
  switch (f.reason)
  {
    case "credentials":
      return "Steam didn't accept that account name and password.";
    case "attempts":
      return "Steam is limiting sign-ins for now. Try again later.";
    case "network":
      return "Xi couldn't reach Steam. Check your internet connection.";
    case "other":
      return "Something went wrong signing in.";
  }
}

export function
SignIn ({v, send}: props<"sign_in">): ReactNode
{
  const [account, set_account]   = useState (v.account ?? "");
  const [password, set_password] = useState ("");
  const filled = account !== "" && password !== "";

  return (
    <Page send={send}
      width="narrow"
      back
      next={{form: "sign-in", disabled: !filled}}>
      <h1>Sign in to Steam</h1>
      <p className="lead">Use the Steam account that has Modern Warfare 2.</p>
      {v.previous_failure !== null &&
        <div className="note error" role="alert">
          {sign_in_text (v.previous_failure)}
          {v.previous_failure.reason === "other" &&
            <Code f={v.previous_failure.failure} />}
        </div>}
      <form id="sign-in"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          if (filled)
            send ({kind: "sign_in", account, password});
        }}>
        <label className="field">
          Account name
          <input type="text"
            autoComplete="username"
            value={account}
            onChange={(e) => {set_account (e.target.value);}} />
        </label>
        <label className="field">
          Password
          <input type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {set_password (e.target.value);}} />
        </label>
      </form>
    </Page>
  );
}

export function
SteamGuard ({v, send}: props<"steam_guard">): ReactNode
{
  const [code, set_code] = useState ("");

  const lead = v.method === "device"
    ? "Enter the code from the Steam Mobile app."
    : v.domain === null
      ? "Enter the code Steam sent to your email."
      : `Enter the code Steam sent to your email at ${v.domain}.`;

  return (
    <Page send={send}
      width="narrow"
      back
      next={{form: "steam-guard", disabled: code === ""}}>
      <h1>Steam Guard</h1>
      <p className="lead">{lead}</p>
      {v.wrong_code &&
        <p className="note error" role="alert">
          That code didn't work. Try again.
        </p>}
      <form id="steam-guard"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          if (code !== "")
            send ({kind: "submit_code", code});
        }}>
        <label className="field">
          Code
          <input type="text"
            className="code-input"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => {set_code (e.target.value.trim ());}} />
        </label>
      </form>
    </Page>
  );
}

export function
NoGame ({v, send}: props<"no_game">): ReactNode
{
  return (
    <Page send={send}>
      <h1>Modern Warfare 2 isn't in this library</h1>
      <p className="lead">
        The Steam account {v.account} doesn't have Modern Warfare 2. If you
        have another account, sign in with that one.
      </p>
      <div className="actions">
        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "go_back"});}}>
          Use another account
        </button>
      </div>
    </Page>
  );
}

// The channels, with what each means for the player.
//
const channels: readonly {readonly id:    channel;
                          readonly title: string;
                          readonly text:  string}[] = [
  {id:    "stable",
   title: "Stable",
   text:  "Tested releases. Recommended for most players."},
  {id:    "nightly",
   title: "Nightly",
   text:  "Each day's build, with the newest changes first."},
  {id:    "devel",
   title: "Development",
   text:  "Every change as it lands. Expect things to break."},
];

export function
Channel ({v, send}: props<"channel">): ReactNode
{
  const [selected, set_selected] = useState<channel> (v.selected ?? "stable");

  return (
    <Page send={send} back next={{form: "channel", disabled: false}}>
      <h1>Choose your updates</h1>
      <p className="lead">You can change this later.</p>
      <form id="channel"
        onSubmit={(e) =>
        {
          e.preventDefault ();
          send ({kind: "choose_channel", channel: selected});
        }}>
        <div className="list" role="radiogroup" aria-label="Updates">
          {channels.map ((c) =>
            <button key={c.id}
              type="button"
              className="row"
              role="radio"
              aria-checked={c.id === selected}
              onClick={() => {set_selected (c.id);}}>
              <span className="mark" />
              <span className="grow">
                <span className="title">{c.title}</span>
                <span className="subtitle">{c.text}</span>
              </span>
            </button>)}
        </div>
      </form>
    </Page>
  );
}

export function
Location ({v, send}: props<"location">): ReactNode
{
  const [selected, set_selected] = useState<drive_id | null> (v.selected);
  const chosen = v.drives.find ((d) => d.id === selected);
  const ok     = chosen?.enough === true;

  return (
    <Page send={send} back next={{form: "location", disabled: !ok}}>
      <h1>Choose where to install</h1>
      <p className="lead">
        Modern Warfare 2 and IW4x need {format_size (v.required_size)}.
      </p>
      <form id="location"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          if (chosen !== undefined && ok)
            send ({kind: "choose_location", drive: chosen.id});
        }}>
        <div className="list" role="radiogroup" aria-label="Drives">
          {v.drives.map ((d) =>
            <button key={d.id}
              type="button"
              className="row"
              role="radio"
              aria-checked={d.id === selected}
              onClick={() => {set_selected (d.id);}}>
              <span className="mark" />
              <span className="grow">
                <span className="title">
                  {d.label === "" ? d.mount : d.label}
                </span>
                <span className={d.enough ? "subtitle" : "subtitle warning"}>
                  {format_size (d.free_size)} free
                  {d.enough ? "" : " · not enough space"}
                </span>
              </span>
            </button>)}
        </div>
      </form>
    </Page>
  );
}

// The shortcuts, by the choice's field.
//
const places: readonly {readonly id:    keyof shortcut_choice;
                        readonly title: string;
                        readonly text:  string}[] = [
  {id:    "desktop",
   title: "Desktop",
   text:  "IW4x and IW4x mm on your desktop."},
  {id:    "menu",
   title: "Applications menu",
   text:  "IW4x and IW4x mm with your other applications."},
  {id:    "steam",
   title: "Steam library",
   text:  "IW4x and IW4x mm in your Steam library."},
];

// The checkboxes of a shortcut choice, with the Steam library's disabled
// without Steam.
//
export function
Places ({choice,
         set_choice,
         steam_installed,
         disabled}: {readonly choice:          shortcut_choice;
                     readonly set_choice:      (c: shortcut_choice) => void;
                     readonly steam_installed: boolean;
                     readonly disabled?:       boolean}): ReactNode
{
  return (
    <div className="list">
      {places.map ((p) =>
      {
        const off = disabled === true || (p.id === "steam" && !steam_installed);

        return (
          <label key={p.id} className="row">
            <span className="grow">
              <span className="title">{p.title}</span>
              <span className="subtitle">
                {p.id === "steam" && !steam_installed
                  ? "Steam isn't installed."
                  : p.text}
              </span>
            </span>
            <input type="checkbox"
              checked={choice[p.id] && !(p.id === "steam" &&
                                              !steam_installed)}
              disabled={off}
              onChange={(e) =>
              {
                set_choice ({...choice, [p.id]: e.target.checked});
              }} />
          </label>
        );
      })}
    </div>
  );
}

export function
Shortcuts ({v, send}: props<"shortcuts">): ReactNode
{
  const [choice, set_choice] = useState (v.choice);

  return (
    <Page send={send} back next={{form: "shortcuts", disabled: false}}>
      <h1>Add shortcuts</h1>
      <p className="lead">Choose where you want to start IW4x from.</p>
      <form id="shortcuts"
        onSubmit={(e) =>
        {
          e.preventDefault ();
          send ({kind:    "choose_shortcuts",
                 desktop: choice.desktop,
                 menu:    choice.menu,
                 steam:   choice.steam && v.steam_installed});
        }}>
        <Places choice={choice}
          set_choice={set_choice}
          steam_installed={v.steam_installed} />
      </form>
    </Page>
  );
}
