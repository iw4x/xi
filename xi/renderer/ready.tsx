import {
  useState,
} from "react";

import {
  SmallIcon,
} from "./icons";

import {
  Cards,
  Switches,
  channel_cards,
  channel_of,
  place_names,
} from "./onboarding";

import {
  Bar,
  Busy,
  Head,
  Note,
  Page,
  format_left,
  menu_name,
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
  channel,
} from "../shared/intent";

import type {
  ready_fields,
  release,
} from "../shared/view";

// The installed game: what is installed, where to start it from, and the
// dialogs that change the updates and the shortcuts, and remove Xi. While
// something runs, the page shows it and nothing else can start.
//

type ready_view = view_of<"ready" | "updating" | "changing_shortcuts" |
                          "removing">;

type dialog = "updates" | "shortcuts" | "remove" | null;

const channel_names: Readonly<Record<channel, string>> = {
  stable:  "Stable",
  nightly: "Nightly",
  devel:   "Devel",
};

// The channels from the oldest releases to the newest.
//
const channel_order: readonly channel[] = ["stable", "nightly", "devel"];

// Return the date the way the user's locale writes it, day and month.
//
function
format_date (ms: number): string
{
  return new Date (ms).toLocaleDateString (undefined,
                                           {day: "numeric", month: "short"});
}

// Return where to start IW4x from: the first of the places the user chose.
//
function
start_text (v: ready_fields): string
{
  if (v.shortcuts.desktop)
    return "Start IW4x from the shortcut on your desktop.";

  if (v.shortcuts.menu)
    return `Start IW4x from your ${menu_name ()}.`;

  if (v.shortcuts.steam && v.steam_installed)
    return "Start IW4x from your Steam library.";

  return "Start IW4x from Xi.";
}

// A modal dialog over the page, with its title and line, and Cancel and
// the action at the end.
//
function
Dialog ({title,
         lead,
         alert,
         children,
         action,
         on_cancel}: {readonly title:     string;
                      readonly lead:      string;
                      readonly alert?:    boolean;
                      readonly children:  ReactNode;
                      readonly action:    {readonly label:    string;
                                           readonly danger?:  boolean;
                                           readonly disabled: boolean;
                                           readonly run:      () => void};
                      readonly on_cancel: () => void}): ReactNode
{
  return (
    <div className="scrim">
      <div className="dialog"
        role={alert === true ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-label={title}>
        <h2>{title}</h2>
        <p className="lead">{lead}</p>
        {children}
        <div className="dialog-actions">
          <button type="button" className="pill" onClick={on_cancel}>
            Cancel
          </button>
          <button type="button"
            className={action.danger === true ? "pill danger" : "pill primary"}
            disabled={action.disabled}
            onClick={action.run}>
            {action.label}
          </button>
        </div>
      </div>
    </div>
  );
}

// What the Updates dialog would do with the choice, and what its button
// says.
//
type change =
  | {readonly kind: "none"}
  | {readonly kind: "switch"; readonly channel: channel; readonly label: string}
  | {readonly kind: "hold"; readonly release: release; readonly label: string};

function
change_of (v: ready_fields,
           picked: channel,
           version: release | "latest"): change
{
  if (picked !== v.channel)
    return {kind:    "switch",
            channel: picked,
            label:   `Switch to ${channel_names[picked]}`};

  if (version === "latest")
    return v.held === null
      ? {kind: "none"}
      : {kind:    "switch",
         channel: picked,
         label:   `Follow ${channel_names[picked]}`};

  return version.id === v.installed
    ? {kind: "none"}
    : {kind: "hold", release: version, label: `Go back to ${version.version}`};
}

function
UpdatesDialog ({v,
                send,
                on_close}: {readonly v:        ready_fields;
                            readonly send:     send;
                            readonly on_close: () => void}): ReactNode
{
  const [picked, set_picked] = useState<channel> (v.channel);
  const [version, set_version] = useState<release | "latest"> (
    v.held ?? "latest");

  // The installed channel's releases after its latest; another channel
  // only has its latest, since the view doesn't carry its history.
  //
  const h       = v.history;
  const own     = picked === v.channel;
  const latest  = own && h.kind === "loaded" ? h.releases[0] ?? null : null;
  const earlier = own && h.kind === "loaded" ? h.releases.slice (1) : [];

  const older = channel_order.indexOf (picked) <
                channel_order.indexOf (v.channel);

  const c = change_of (v, picked, version);

  const cards = channel_cards.map ((k) => ({
    ...k,
    badge: k.id === v.channel ? "Installed" : null,
  }));

  return (
    <Dialog title="Updates"
      lead={"Switching only downloads the files that differ. You can " +
            "switch back at any time."}
      action={{label:    c.kind === "none" ? "Switch" : c.label,
               disabled: c.kind === "none",
               run:      () =>
               {
                 if (c.kind === "switch")
                   send ({kind: "switch_channel", channel: c.channel});
                 else if (c.kind === "hold")
                   send ({kind: "hold_release", release: c.release.id});

                 on_close ();
               }}}
      on_cancel={on_close}>
      <Cards label="Release channel"
        cards={cards}
        selected={picked}
        on_pick={(id) =>
        {
          set_picked (channel_of (id));
          set_version ("latest");
        }} />
      <label className="version">
        <span>Version</span>
        <select value={version === "latest" ? "latest" : version.id}
          disabled={!own}
          onChange={(e) =>
          {
            const r = earlier.find ((x) => x.id === e.target.value);
            set_version (r ?? "latest");
          }}>
          <option value="latest">
            {latest === null ? "Latest" : `Latest · ${latest.version}`}
          </option>
          {earlier.map ((r) =>
            <option key={r.id} value={r.id}>
              {r.version} · {format_date (r.published_ms)}
            </option>)}
        </select>
      </label>
      <div aria-live="polite">
        {version !== "latest" &&
          <Note kind="warning">
            IW4x stays at {version.version} until you pick Latest again.
            Settings that newer versions saved might not carry over.
          </Note>}
        {version === "latest" && older &&
          <Note kind="warning">
            {channel_names[picked]} is usually behind {
              channel_names[v.channel]}, so this most likely installs an
            older IW4x. Settings that the newer version saved might not
            carry over.
          </Note>}
      </div>
    </Dialog>
  );
}

function
ShortcutsDialog ({v,
                  send,
                  on_close}: {readonly v:        ready_fields;
                              readonly send:     send;
                              readonly on_close: () => void}): ReactNode
{
  const [choice, set_choice] = useState (v.shortcuts);
  const missing = v.missing_shortcuts === "some";
  const changed = choice.desktop !== v.shortcuts.desktop ||
                  choice.menu    !== v.shortcuts.menu    ||
                  choice.steam   !== v.shortcuts.steam;

  return (
    <Dialog title="Shortcuts"
      lead={"Choose where you want to start IW4x. Apply also puts back the " +
            "ones that went missing."}
      action={{label:    "Apply",
               disabled: !changed && !missing,
               run:      () =>
               {
                 send ({kind:    "change_shortcuts",
                        desktop: choice.desktop,
                        menu:    choice.menu,
                        steam:   choice.steam && v.steam_installed});
                 on_close ();
               }}}
      on_cancel={on_close}>
      {missing &&
        <Note kind="warning">Some of your shortcuts are missing.</Note>}
      <Switches choice={choice}
        set_choice={set_choice}
        steam_installed={v.steam_installed} />
    </Dialog>
  );
}

function
RemoveDialog ({v,
               send,
               on_close}: {readonly v:        ready_fields;
                           readonly send:     send;
                           readonly on_close: () => void}): ReactNode
{
  const [settings, set_settings] = useState (false);

  return (
    <Dialog title="Remove Xi?"
      lead={"Xi, Modern Warfare 2 and IW4x go away, with everything else in " +
            "the folder below."}
      alert
      action={{label:    "Remove Xi",
               danger:   true,
               disabled: false,
               run:      () =>
               {
                 send ({kind: "remove_xi", settings});
                 on_close ();
               }}}
      on_cancel={on_close}>
      <p className="path selectable">{v.root}</p>
      <Note kind="warning">
        Your IW4x shortcuts go too, since they start IW4x through Xi.
      </Note>
      <label className="check">
        <input type="checkbox"
          checked={settings}
          onChange={(e) => {set_settings (e.target.checked);}} />
        <span className="text">
          <span className="name">Also remove Xi's settings</span>
          <span className="sub">
            Your updates channel and your Steam sign-in.
          </span>
        </span>
      </label>
    </Dialog>
  );
}

// A row of the card on the ready page, which opens a dialog.
//
function
Row ({icon,
      name,
      value,
      missing,
      disabled,
      on_open}: {readonly icon:     "row_updates" | "row_shortcuts";
                 readonly name:     string;
                 readonly value:    string;
                 readonly missing?: boolean;
                 readonly disabled: boolean;
                 readonly on_open:  () => void}): ReactNode
{
  return (
    <button type="button"
      className="row"
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={on_open}>
      <SmallIcon icon={icon} />
      <span className="name">{name}</span>
      {missing === true && <span className="badge amber">Missing</span>}
      <span className="value">{value}</span>
      <SmallIcon icon="chevron" />
    </button>
  );
}

export function
Ready ({v, send}: {readonly v: ready_view; readonly send: send}): ReactNode
{
  const [open, set_open] = useState<dialog> (null);
  const left = useEstimate (v.kind === "updating" ? v.progress : null,
                            Date.now);

  if (v.kind === "changing_shortcuts")
    return <Busy send={send} title="Changing your shortcuts" />;

  if (v.kind === "removing")
    return <Busy send={send}
      title="Removing Xi"
      lead={"Taking IW4x out of your Steam library can close Steam for a " +
            "moment."} />;

  const updating = v.kind === "updating";
  const version  = v.held === null ? v.version : `held at ${v.held.version}`;
  const places   = place_names (v.shortcuts);
  const close    = (): void => {set_open (null);};

  return (
    <Page send={send}>
      <Head icon="wordmark"
        title={updating ? "Updating IW4x" : "IW4x is ready"}
        lead={updating
          ? left === null ? "Getting the new version." : format_left (left)
          : start_text (v)} />
      {updating
        ? <Bar p={v.progress} label="Updating IW4x" />
        : <div className="rows">
          <Row icon="row_updates"
            name="Updates"
            value={`${channel_names[v.channel]} · ${version}`}
            disabled={false}
            on_open={() => {set_open ("updates");}} />
          <Row icon="row_shortcuts"
            name="Shortcuts"
            value={places.length === 0 ? "None" : places.join (", ")}
            missing={v.missing_shortcuts === "some"}
            disabled={false}
            on_open={() => {set_open ("shortcuts");}} />
        </div>}
      <div className="actions">
        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "request_close"});}}>
          Done
        </button>
      </div>
      {!updating &&
        <button type="button"
          className="quiet"
          aria-haspopup="dialog"
          onClick={() => {set_open ("remove");}}>
          Remove Xi from this computer
        </button>}
      {open === "updates" && !updating &&
        <UpdatesDialog v={v} send={send} on_close={close} />}
      {open === "shortcuts" && !updating &&
        <ShortcutsDialog v={v} send={send} on_close={close} />}
      {open === "remove" && !updating &&
        <RemoveDialog v={v} send={send} on_close={close} />}
    </Page>
  );
}
