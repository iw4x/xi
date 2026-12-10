import {
  useRef,
  useState,
} from "react";

import {
  ChoiceIcon,
  SmallIcon,
} from "./icons";

import {
  Code,
  Head,
  Note,
  Page,
  format_size,
  menu_name,
} from "./parts";

import type {
  ClipboardEvent,
  KeyboardEvent,
  ReactNode,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  choice_icon,
} from "./icons";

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
// afresh with each view that asks again (the stage keys it by generation).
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
      <Head icon="wordmark"
        title="Let's get your game ready"
        lead="Xi will install Modern Warfare 2 and IW4x for you." />
      <Note kind="info">
        You'll need Modern Warfare 2 in your Steam library.
      </Note>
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
  const [shown, set_shown]       = useState (false);
  const filled = account !== "" && password !== "";

  return (
    <Page send={send}
      layout="form"
      width={400}
      back
      next={{form: "sign-in", disabled: !filled}}>
      <Head icon="person"
        title="Sign in to Steam"
        lead="Use the Steam account that has Modern Warfare 2." />
      {v.previous_failure !== null &&
        <div className="alert" role="alert">
          <Note kind="warning">{sign_in_text (v.previous_failure)}</Note>
          {v.previous_failure.reason === "other" &&
            <Code f={v.previous_failure.failure} />}
        </div>}
      <form id="sign-in"
        className="fields"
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
        <div className="field">
          <label htmlFor="xi-password">Password</label>
          <div className="with-button">
            <input id="xi-password"
              type={shown ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => {set_password (e.target.value);}} />
            <button type="button"
              className="eye"
              aria-label={shown ? "Hide password" : "Show password"}
              onClick={() => {set_shown (!shown);}}>
              <SmallIcon icon={shown ? "eye_off" : "eye"} />
            </button>
          </div>
        </div>
      </form>
    </Page>
  );
}

// Steam Guard's codes are five characters.
//
const code_length = 5;

// Return the characters of the text that can be a code's, upper case.
//
function
code_characters (s: string): string[]
{
  const t = s.toUpperCase ().replace (/[^0-9A-Z]/g, "");
  const r: string[] = [];

  for (let i = 0; i < t.length; i++)
    r.push (t.charAt (i));

  return r;
}

export function
SteamGuard ({v, send}: props<"steam_guard">): ReactNode
{
  const [chars, set_chars] = useState<readonly string[]> (
    Array.from ({length: code_length}, () => ""));
  const boxes  = useRef<(HTMLInputElement | null)[]> ([]);
  const code   = chars.join ("");
  const filled = code.length === code_length;

  const focus = (i: number): void =>
  {
    boxes.current[Math.min (i, code_length - 1)]?.focus ();
  };

  // Put the characters in from the box on, the way typing and pasting
  // both do, and move on past them.
  //
  const put = (i: number, s: string): void =>
  {
    const cs = code_characters (s);

    if (cs.length === 0)
      return;

    const next = [...chars];

    for (let k = 0; k < cs.length && i + k < code_length; k++)
      next[i + k] = cs[k] ?? "";

    set_chars (next);
    focus (i + cs.length);
  };

  const on_key = (i: number, e: KeyboardEvent<HTMLInputElement>): void =>
  {
    if (e.key !== "Backspace")
      return;

    e.preventDefault ();

    const next = [...chars];
    const at   = next[i] === "" && i > 0 ? i - 1 : i;

    next[at] = "";
    set_chars (next);
    focus (at);
  };

  const on_paste = (i: number, e: ClipboardEvent<HTMLInputElement>): void =>
  {
    e.preventDefault ();
    put (i, e.clipboardData.getData ("text"));
  };

  const lead = v.method === "device"
    ? "Enter the code from the Steam Mobile App."
    : v.domain === null
      ? "Enter the code Steam sent to your email."
      : `Enter the code Steam sent to your email at ${v.domain}.`;

  return (
    <Page send={send}
      layout="form"
      width={400}
      back
      next={{form: "steam-guard", disabled: !filled}}>
      <Head icon="shield" title="Steam Guard" lead={lead} />
      {v.wrong_code &&
        <div className="alert" role="alert">
          <Note kind="warning">That code didn't work. Try again.</Note>
        </div>}
      <form id="steam-guard"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          if (filled)
            send ({kind: "submit_code", code});
        }}>
        <div className="code-boxes" role="group" aria-label="Steam Guard code">
          {chars.map ((c, i) =>
            <input key={i}
              ref={(e) => {boxes.current[i] = e;}}
              aria-label={`Character ${String (i + 1)}`}
              autoComplete={i === 0 ? "one-time-code" : "off"}
              maxLength={1}
              value={c}
              onKeyDown={(e) => {on_key (i, e);}}
              onPaste={(e) => {on_paste (i, e);}}
              onChange={(e) => {put (i, e.target.value);}} />)}
        </div>
      </form>
    </Page>
  );
}

export function
NoGame ({v, send}: props<"no_game">): ReactNode
{
  return (
    <Page send={send} width={480}>
      <Head icon="error"
        title="Modern Warfare 2 isn't in this library"
        lead={`The Steam account ${v.account} doesn't have Modern ` +
              "Warfare 2. If you have another account, sign in with that " +
              "one."} />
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

// A card among others to pick one from: a radio, an icon, the name, the
// line under it, and a badge.
//
export interface card
{
  readonly id:        string;
  readonly icon:      choice_icon;
  readonly name:      string;
  readonly sub:       string;
  readonly badge:     string | null;
  readonly disabled?: boolean;
}

export function
Cards ({label,
        cards,
        selected,
        on_pick}: {readonly label:    string;
                   readonly cards:    readonly card[];
                   readonly selected: string | null;
                   readonly on_pick:  (id: string) => void}): ReactNode
{
  return (
    <div className="cards" role="radiogroup" aria-label={label}>
      {cards.map ((c) =>
        <label key={c.id}
          className={[
            "card",
            c.id === selected ? "selected" : "",
            c.disabled === true ? "disabled" : "",
          ].join (" ").trim ()}>
          <input type="radio"
            name={label}
            checked={c.id === selected}
            disabled={c.disabled === true}
            onChange={() => {on_pick (c.id);}} />
          <ChoiceIcon icon={c.icon} />
          <span className="text">
            <span className="name">{c.name}</span>
            <span className="sub">{c.sub}</span>
          </span>
          {c.badge !== null && <span className="badge">{c.badge}</span>}
        </label>)}
    </div>
  );
}

// The channels, with what each means for the player.
//
export const channel_cards: readonly (card & {readonly id: channel})[] = [
  {id:    "stable",
   icon:  "stable",
   name:  "Stable",
   sub:   "Tested releases.",
   badge: "Recommended"},
  {id:    "nightly",
   icon:  "nightly",
   name:  "Nightly",
   sub:   "Prereleases, ahead of Stable.",
   badge: null},
  {id:    "devel",
   icon:  "devel",
   name:  "Devel",
   sub:   "Every change as it lands. Expect bugs.",
   badge: null},
];

// Return the channel of the card's id, which is one of the channels'.
//
export function
channel_of (id: string): channel
{
  return channel_cards.find ((c) => c.id === id)?.id ?? "stable";
}

export function
Channel ({v, send}: props<"channel">): ReactNode
{
  const [selected, set_selected] = useState<channel> (v.selected ?? "stable");

  return (
    <Page send={send}
      layout="form"
      width={440}
      back
      next={{form: "channel", disabled: false}}>
      <Head icon="updates"
        title="Choose your updates"
        lead="Stable suits most players. The others update sooner." />
      <form id="channel"
        onSubmit={(e) =>
        {
          e.preventDefault ();
          send ({kind: "choose_channel", channel: selected});
        }}>
        <Cards label="Release channel"
          cards={channel_cards}
          selected={selected}
          on_pick={(id) => {set_selected (channel_of (id));}} />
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

  const cards: card[] = v.drives.map ((d) => ({
    id:       d.id,
    icon:     "drive",
    name:     d.label === "" ? d.mount : d.label,
    sub:      d.enough
      ? `${format_size (d.free_size)} free`
      : `${format_size (d.free_size)} free · Not enough space`,
    badge:    null,
    disabled: !d.enough,
  }));

  return (
    <Page send={send}
      layout="form"
      width={440}
      back
      next={{form: "location", disabled: !ok}}>
      <Head icon="drive"
        title="Choose where to install"
        lead={`IW4x needs about ${format_size (v.required_size)} of free ` +
              "space."} />
      <form id="location"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          if (chosen !== undefined && ok)
            send ({kind: "choose_location", drive: chosen.id});
        }}>
        <Cards label="Drive"
          cards={cards}
          selected={selected}
          on_pick={(id) =>
          {
            set_selected (v.drives.find ((d) => d.id === id)?.id ?? null);
          }} />
      </form>
    </Page>
  );
}

// The shortcuts, by the choice's field.
//
const places: readonly {readonly id:   keyof shortcut_choice;
                        readonly icon: choice_icon;
                        readonly name: () => string;
                        readonly sub:  string}[] = [
  {id:   "desktop",
   icon: "desktop",
   name: () => "Desktop",
   sub:  "A shortcut on your desktop."},
  {id:   "menu",
   icon: "menu",
   name: menu_name,
   sub:  "IW4x in the list of your apps."},
  {id:   "steam",
   icon: "steam",
   name: () => "Steam library",
   sub:  "Next to your games, once Steam restarts."},
];

// Return the names of the places the choice has, in order.
//
export function
place_names (c: shortcut_choice): string[]
{
  return places.filter ((p) => c[p.id]).map ((p) => p.name ());
}

// The switches of a shortcut choice, with the Steam library's off and
// disabled without Steam.
//
export function
Switches ({choice,
           set_choice,
           steam_installed,
           disabled}: {readonly choice:          shortcut_choice;
                       readonly set_choice:      (c: shortcut_choice) => void;
                       readonly steam_installed: boolean;
                       readonly disabled?:       boolean}): ReactNode
{
  return (
    <div className="switches" role="list" aria-label="Shortcuts">
      {places.map ((p) =>
      {
        const no_steam = p.id === "steam" && !steam_installed;
        const on       = choice[p.id] && !no_steam;

        return (
          <div key={p.id} role="listitem">
            <button type="button"
              role="switch"
              aria-checked={on}
              aria-label={p.name ()}
              disabled={disabled === true || no_steam}
              onClick={() => {set_choice ({...choice, [p.id]: !on});}}>
              <ChoiceIcon icon={p.icon} />
              <span className="text">
                <span className="name">{p.name ()}</span>
                <span className="sub">
                  {no_steam ? "Steam isn't installed." : p.sub}
                </span>
              </span>
              <span className={on ? "toggle on" : "toggle"} aria-hidden="true">
                <span className="knob" />
              </span>
            </button>
          </div>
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
    <Page send={send}
      layout="form"
      width={440}
      back
      next={{form: "shortcuts", disabled: false}}>
      <Head icon="shortcuts"
        title="Add shortcuts"
        lead="Choose where you want to start IW4x." />
      <form id="shortcuts"
        onSubmit={(e) =>
        {
          e.preventDefault ();
          send ({kind:    "choose_shortcuts",
                 desktop: choice.desktop,
                 menu:    choice.menu,
                 steam:   choice.steam && v.steam_installed});
        }}>
        <Switches choice={choice}
          set_choice={set_choice}
          steam_installed={v.steam_installed} />
      </form>
    </Page>
  );
}
