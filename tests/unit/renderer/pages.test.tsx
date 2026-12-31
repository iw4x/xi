// @vitest-environment happy-dom

import {
  act,
} from "react";

import {
  createRoot,
} from "react-dom/client";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import {
  App,
} from "../../../xi/renderer/app";

import {
  XiUpdate,
} from "../../../xi/renderer/parts";

import {
  SignInFields,
} from "../../../xi/renderer/onboarding";

import {
  make_drive_id,
  make_release_id,
} from "../../../xi/shared/intent";

import type {
  Root,
} from "react-dom/client";

import type {
  sign_in_fields,
  view_of,
} from "../../../xi/renderer/onboarding";

import type {
  drive_id,
  intent,
} from "../../../xi/shared/intent";

import type {
  ready_fields,
  sign_in_failure,
  view,
} from "../../../xi/shared/view";

Reflect.set (globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

interface rendered
{
  readonly sent: intent[];

  find (selector: string): HTMLElement;

  nth (selector: string, n: number): HTMLElement;

  button (label: string): HTMLButtonElement;

  click (e: HTMLElement): void;
  key (e: HTMLElement, key: string): void;
  paste (e: HTMLElement, text: string): void;
  type (label: string, text: string): void;
  update (v: view): void;
  text (): string;
}

let root: Root | null = null;

afterEach (() =>
{
  act (() => {root?.unmount ();});
  root = null;
  document.body.innerHTML = "";
});

function
render (v: view,
        fields: sign_in_fields | null = null,
        update: string | null = null): rendered
{
  const sent: intent[] = [];
  const host = document.createElement ("div");

  document.body.append (host);

  const r = createRoot (host);
  root = r;

  const show = (w: view): void =>
  {
    act (() =>
    {
      const a = (
        <XiUpdate value={update}>
          <App v={w} send={(i) => {sent.push (i);}} />
        </XiUpdate>
      );

      r.render (fields === null
        ? a
        : <SignInFields value={fields}>{a}</SignInFields>);
    });
  };

  show (v);

  const find = (s: string): HTMLElement =>
  {
    const e = host.querySelector<HTMLElement> (s);

    if (e === null)
      throw new Error (`nothing matches ${s}`);

    return e;
  };

  const nth = (s: string, n: number): HTMLElement =>
  {
    const e = host.querySelectorAll<HTMLElement> (s)[n];

    if (e === undefined)
      throw new Error (`no ${String (n)}th ${s}`);

    return e;
  };

  const input = (label: string): HTMLInputElement =>
  {
    const l = [...host.querySelectorAll ("label")].find (
      (x) => x.textContent.trim ().startsWith (label));

    const i = l === undefined
      ? host.querySelector<HTMLInputElement> (`[aria-label="${label}"]`)
      : l.htmlFor === ""
        ? l.querySelector ("input")
        : host.querySelector<HTMLInputElement> (`#${l.htmlFor}`);

    if (i === null)
      throw new Error (`no field ${label}`);

    return i;
  };

  const button = (label: string): HTMLButtonElement =>
  {
    const b = [...host.querySelectorAll ("button")].find (
      (x) => x.textContent.trim () === label ||
             x.getAttribute ("aria-label") === label);

    if (b === undefined)
      throw new Error (`no button ${label}`);

    return b;
  };

  return {
    sent,
    find,
    nth,
    button,

    click: (e): void => {act (() => {e.click ();});},

    key: (e, key): void =>
    {
      act (() =>
      {
        e.dispatchEvent (new KeyboardEvent ("keydown", {key, bubbles: true}));
      });
    },

    paste: (e, text): void =>
    {
      const ev = new Event ("paste", {bubbles: true, cancelable: true});

      Reflect.set (ev, "clipboardData", {getData: (): string => text});
      act (() => {e.dispatchEvent (ev);});
    },

    update: show,

    type: (label, text): void =>
    {
      const i = input (label);

      act (() =>
      {
        Reflect.set (HTMLInputElement.prototype, "value", text, i);
        i.dispatchEvent (new Event ("input", {bubbles: true}));
      });
    },

    text: (): string => host.textContent,
  };
}

const gb = 1_000_000_000;

const fields: ready_fields = {
  channel:           "stable",
  version:           "r5510",
  installed:         make_release_id (2),
  held:              null,
  shortcuts:         {desktop: true, menu: true, steam: false},
  steam:   "native",
  missing_shortcuts: "none",
  history:           {kind:     "loaded",
                      releases: [{id:           make_release_id (2),
                                  version:      "r5510",
                                  published_ms: Date.UTC (2026, 10, 2)},
                                 {id:           make_release_id (1),
                                  version:      "r5509",
                                  published_ms: Date.UTC (2026, 9, 2)}]},
  root:              "/games/iw4x",
};

const failure = {code: "XI-3002", class: "other"} as const;

const samples: {readonly [k in view["kind"]]: view_of<k>} = {
  unreadable:         {kind: "unreadable", failure},
  install_xi:         {kind: "install_xi", destination: "/home/u/.local"},
  installing_xi:      {kind: "installing_xi"},
  handing_over:       {kind: "handing_over"},
  handover_failed:    {kind: "handover_failed", failure},
  welcome:            {kind: "welcome"},
  sign_in:            {kind: "sign_in", account: null, previous_failure: null},
  signing_in:         {kind: "signing_in", account: "soap"},
  steam_guard:        {kind:       "steam_guard",
                       method:     "email",
                       domain:     "example.com",
                       wrong_code: false},
  signing_in_qr:      {kind:      "signing_in_qr",
                       challenge: "https://s.team/q/1/1",
                       scanned:   false},
  qr_failed:          {kind: "qr_failed", failure: {reason: "expired"}},
  checking_ownership: {kind: "checking_ownership"},
  no_game:            {kind: "no_game", account: "soap"},
  channel:            {kind: "channel", selected: null},
  resolving:          {kind: "resolving", channel: "stable"},
  location:           {kind:          "location",
                       drives:        [],
                       required_size: 20 * gb,
                       selected:      null,
                       recommended:   null},
  shortcuts:          {kind:            "shortcuts",
                       choice:          {desktop: true,
                                         menu:    true,
                                         steam:   true},
                       steam: "none"},
  committing:         {kind: "committing"},
  restoring:          {kind: "restoring", account: "soap"},
  downloading:        {kind: "downloading", phase: "depots", done: 1,
                       total: 4, step: "fetching"},
  pausing:            {kind: "pausing", phase: "depots", done: 1,
                       total: 4, step: "fetching"},
  paused:             {kind: "paused", phase: "iw4x", done: 1,
                       total: 4, step: "fetching"},
  repairing:          {kind: "repairing", update: false, done: 1,
                       total: 4, step: "fetching"},
  repair_pausing:     {kind: "repair_pausing", update: false, done: 1,
                       total: 4, step: "fetching"},
  repair_paused:      {kind: "repair_paused", update: true, done: 1,
                       total: 4, step: "fetching"},
  finishing:          {kind: "finishing"},
  failed:             {kind: "failed", failure},
  rate_limited:       {kind:            "rate_limited",
                       retry_at_ms:     null,
                       retry_available: true},
  no_space:           {kind:          "no_space",
                       location:      "/games/iw4x",
                       free_size:     2 * gb,
                       required_size: 5 * gb},
  unsupported:        {kind: "unsupported"},
  damaged:            {kind: "damaged", kept: "/home/u/.config/xi/old"},
  recovering:         {kind: "recovering"},
  verifying:          {kind: "verifying"},
  ready:              {kind: "ready", ...fields},
  changing_shortcuts: {kind: "changing_shortcuts", ...fields},
  removing:           {kind: "removing", ...fields},
  updating:           {kind: "updating", progress: null, ...fields},
  closing:            {kind: "closing"},
  play_checking:      {kind: "play_checking", client: "iw4x"},
  play_updating:      {kind:     "play_updating",
                       client:   "iw4x_mm",
                       progress: {step: "fetching", done: 1, total: 2}},
  launching:          {kind: "launching", client: "iw4x_mm"},
  play_closing:       {kind: "play_closing", client: "iw4x"},
  play_failed:        {kind:        "play_failed",
                       client:      "iw4x",
                       failure,
                       play_anyway: true},
};

test.each (Object.values (samples)) ("$kind renders, and closes", (v) =>
{
  const r = render (v);

  expect (r.text ()).not.toBe ("");

  r.click (r.button ("Close"));
  expect (r.sent).toEqual ([{kind: "request_close"}]);
});

test ("a downloaded update offers a restart above the page", () =>
{
  const r = render ({kind: "welcome"}, null, "0.1.0-alpha.5");

  expect (r.find (".banner").textContent).toContain (
    "Xi 0.1.0-alpha.5 is ready. Restart Xi to use it.");

  r.click (r.button ("Restart"));
  expect (r.sent).toEqual ([{kind: "restart_xi"}]);
});

test ("without an update there is no banner", () =>
{
  const r = render ({kind: "welcome"});

  expect (r.text ()).not.toContain ("Restart Xi");
});

test ("the welcome begins", () =>
{
  const r = render (samples.welcome);

  r.click (r.button ("Continue"));
  expect (r.sent).toEqual ([{kind: "begin"}]);
});

test ("the wordmark colours its x", () =>
{
  const r = render (samples.welcome);

  expect (r.find (".wordmark").textContent).toBe ("IW4x");
  expect (r.find (".wordmark span").textContent).toBe ("x");
});

describe ("signing in", () =>
{
  test ("needs both fields, then sends them", () =>
  {
    const r = render ({kind:             "sign_in",
                       account:          "soap",
                       previous_failure: null});

    expect (r.button ("Next").disabled).toBe (true);

    r.type ("Password", "hunter2");
    expect (r.button ("Next").disabled).toBe (false);

    r.click (r.button ("Next"));
    expect (r.sent).toEqual (
      [{kind: "sign_in", account: "soap", password: "hunter2"}]);
  });

  test ("keeps its fields through the welcome page", () =>
  {
    const fields = {account: "", password: ""};
    const r      = render (samples.sign_in, fields);

    r.type ("Account name", "soap");
    r.type ("Password", "hunter2");

    r.update (samples.welcome);
    r.update (samples.sign_in);

    expect (r.find ("input[type=text]")).toHaveProperty ("value", "soap");
    expect (r.find ("#xi-password")).toHaveProperty ("value", "hunter2");
  });

  test ("forgets the password once sent", () =>
  {
    const fields = {account: "", password: ""};
    const r      = render (samples.sign_in, fields);

    r.type ("Account name", "soap");
    r.type ("Password", "hunter2");
    r.click (r.button ("Next"));

    expect (fields).toEqual ({account: "soap", password: ""});
  });

  test ("takes a failed attempt's account over the one it kept", () =>
  {
    const r = render ({kind:             "sign_in",
                       account:          "price",
                       previous_failure: {reason: "credentials"}},
                      {account: "soap", password: ""});

    expect (r.find ("input[type=text]")).toHaveProperty ("value", "price");
  });

  test ("says why the last one failed, with the code of another", () =>
  {
    const r = render ({kind:             "sign_in",
                       account:          null,
                       previous_failure: {reason: "other", failure}});

    expect (r.text ()).toContain ("Something went wrong signing in.");
    expect (r.text ()).toContain ("XI-3002");
  });

  test ("a refused password marks its field until another is typed", () =>
  {
    const r = render ({kind:             "sign_in",
                       account:          "soap",
                       previous_failure: {reason: "credentials"}});
    const p = r.find ("#xi-password");

    expect (r.find (".field #xi-sign-in-failure").textContent).toContain (
      "Steam didn't accept that account name and password.");
    expect ([p.className, p.getAttribute ("aria-invalid")])
      .toEqual (["invalid", "true"]);

    r.type ("Password", "hunter3");
    expect ([p.className, p.getAttribute ("aria-invalid")])
      .toEqual (["", "false"]);
    expect (r.text ()).toContain ("Steam didn't accept");
  });

  test.each ([
    {reason: "attempts"},
    {reason: "network"},
    {reason: "other", failure},
  ] as const) ("$reason leaves the fields alone", (f) =>
  {
    const r = render ({kind:             "sign_in",
                       account:          "soap",
                       previous_failure: f});

    expect (r.find ("#xi-password").className).toBe ("");
    expect (r.find (".field #xi-sign-in-failure").getAttribute ("role"))
      .toBe ("alert");
  });

  test ("puts the user in the account name", () =>
  {
    const r = render (samples.sign_in);

    expect (document.activeElement).toBe (r.find ("input[type=text]"));
  });

  test ("goes back", () =>
  {
    const r = render (samples.sign_in);

    r.click (r.button ("Back"));
    expect (r.sent).toEqual ([{kind: "go_back"}]);
  });

  test ("shows the password, and hides it again", () =>
  {
    const r = render (samples.sign_in);
    const p = r.find ("#xi-password");

    expect (p.getAttribute ("type")).toBe ("password");

    r.click (r.button ("Show password"));
    expect (p.getAttribute ("type")).toBe ("text");

    r.click (r.button ("Hide password"));
    expect (p.getAttribute ("type")).toBe ("password");
  });
});

describe ("signing in with a QR code", () =>
{
  test ("the form offers the QR code", () =>
  {
    const r = render (samples.sign_in);

    r.click (r.button ("Sign in with a QR code"));
    expect (r.sent).toEqual ([{kind: "sign_in_qr"}]);
  });

  test ("the divider slides with the page", () =>
  {
    const r = render (samples.sign_in);

    expect (r.find (".alternative").hasAttribute ("data-content")).toBe (true);
  });

  test ("draws the challenge, with the steps", () =>
  {
    const r = render (samples.signing_in_qr);
    const c = r.find ("svg.qr-code");

    expect (c.getAttribute ("aria-label"))
      .toBe ("QR code for signing in to Steam");
    expect (r.find ("svg.qr-code path").getAttribute ("d")).not.toBe ("");
    expect (r.text ()).toContain ("Scan a QR code");
  });

  test ("a new challenge redraws the code", () =>
  {
    const r = render (samples.signing_in_qr);
    const d = r.find ("svg.qr-code path").getAttribute ("d");

    r.update ({kind:      "signing_in_qr",
               challenge: "https://s.team/q/1/2-another",
               scanned:   false});

    expect (r.find ("svg.qr-code path").getAttribute ("d")).not.toBe (d);
  });

  test ("waits for the first challenge", () =>
  {
    const r = render ({kind: "signing_in_qr", challenge: null, scanned: false});

    expect (r.find (".qr-tile .spinner")).toBeDefined ();
  });

  test ("once scanned, asks to approve in the app", () =>
  {
    const r = render ({...samples.signing_in_qr, scanned: true});

    expect (r.find ("h1").textContent).toBe ("Approve in the Steam app");
    expect (r.text ()).toContain ("Approve");
    expect (r.find (".qr-tile.scanned .qr-disc")).toBeDefined ();
  });

  test ("the password goes back to the form", () =>
  {
    const r = render (samples.signing_in_qr);

    r.click (r.button ("Use account name and password"));
    r.click (r.button ("Back"));
    expect (r.sent).toEqual ([{kind: "go_back"}, {kind: "go_back"}]);
  });

  test ("an expired code refreshes from the code itself", () =>
  {
    const r = render (samples.qr_failed);

    expect (r.text ()).toContain ("Code expired");
    r.click (r.button ("Refresh the code"));
    expect (r.sent).toEqual ([{kind: "retry"}]);
  });

  test.each ([
    {f: {reason: "declined"} satisfies sign_in_failure,
     says: "Sign-in denied"},
    {f: {reason: "network"} satisfies sign_in_failure,
     says: "No connection"},
    {f: {reason:  "other",
         failure: {code: "XI-2000", class: "network"}} as const,
     says: "No connection"},
    {f: {reason:  "other",
         failure: {code: "XI-1009", class: "other"}} as const,
     says: "XI-1009"},
  ]) ("a failure says $says, and tries again", ({f, says}) =>
  {
    const r = render ({kind: "qr_failed", failure: f});

    expect (r.text ()).toContain (says);
    r.click (r.button ("Try again"));
    r.click (r.button ("Use account name and password"));
    expect (r.sent).toEqual ([{kind: "retry"}, {kind: "go_back"}]);
  });
});

describe ("Steam Guard", () =>
{
  test ("a code is sent once all five are in, and a wrong one said", () =>
  {
    const r = render ({kind:       "steam_guard",
                       method:     "device",
                       wrong_code: true});

    expect (r.text ()).toContain ("Steam Mobile App");
    expect (r.text ()).toContain ("That code didn't work");

    for (const [n, c] of ["a", "b", "c", "d"].entries ())
      r.type (`Character ${String (n + 1)}`, c);

    expect (r.button ("Next").disabled).toBe (true);

    r.type ("Character 5", "e");
    r.click (r.button ("Next"));

    expect (r.sent).toEqual ([{kind: "submit_code", code: "ABCDE"}]);
  });

  test ("a pasted code fills the boxes", () =>
  {
    const r = render (samples.steam_guard);

    r.paste (r.nth ("input", 0), " k7-r2x ");
    r.click (r.button ("Next"));

    expect (r.sent).toEqual ([{kind: "submit_code", code: "K7R2X"}]);
  });

  test ("Backspace in an empty box clears the one before", () =>
  {
    const r = render (samples.steam_guard);

    r.paste (r.nth ("input", 0), "K7R2X");
    r.key (r.nth ("input", 4), "Backspace");
    r.key (r.nth ("input", 4), "Backspace");

    expect (r.button ("Next").disabled).toBe (true);
    expect (r.nth ("input", 3)).toHaveProperty ("value", "");
  });
});

test ("a channel is chosen, Stable recommended", () =>
{
  const r = render (samples.channel);

  expect (r.text ()).toContain ("Recommended");

  r.click (r.nth ("input[type=radio]", 1));
  r.click (r.button ("Next"));

  expect (r.sent).toEqual ([{kind: "choose_channel", channel: "nightly"}]);
});

describe ("the location", () =>
{
  const home  = make_drive_id (1);
  const small = make_drive_id (2);
  const big   = make_drive_id (3);

  function
  location (selected: drive_id | null,
            recommended: drive_id | null = home): view
  {
    return {
      kind:          "location",
      required_size: 20 * gb,
      selected,
      recommended,
      drives:        [{id: home, label: "Home", mount: "/home",
                       free_size: 100 * gb, enough: true},
                      {id: small, label: "", mount: "/mnt/small",
                       free_size: 5 * gb, enough: false},
                      {id: big, label: "Games", mount: "/mnt/games",
                       free_size: 500 * gb, enough: true}],
    };
  }

  test ("starts on the recommended drive", () =>
  {
    const r = render (location (null));

    expect (r.find (".picker-field").textContent).toBe (
      "Home100 GB freeRecommended");
    expect (r.find (".picker-field").getAttribute ("aria-expanded"))
      .toBe ("false");

    r.click (r.button ("Next"));
    expect (r.sent).toEqual ([{kind: "choose_location", drive: home}]);
  });

  test ("starts on the drive chosen before", () =>
  {
    const r = render (location (big));

    expect (r.find (".picker-field .drive-name").textContent).toBe ("Games");

    r.click (r.button ("Next"));
    expect (r.sent).toEqual ([{kind: "choose_location", drive: big}]);
  });

  test ("lists every drive, and picks only one with enough space", () =>
  {
    const r = render (location (null));

    r.click (r.find (".picker-field"));

    expect (r.find (".picker-field").getAttribute ("aria-expanded"))
      .toBe ("true");
    expect ([...document.querySelectorAll ("[role=option]")].map ((o) =>
      [o.textContent, o.getAttribute ("aria-disabled")]))
      .toEqual ([["Home100 GB freeRecommended", "false"],
                 ["/mnt/small5.0 GB free · Not enough space", "true"],
                 ["Games500 GB free", "false"]]);

    r.click (r.nth ("[role=option]", 1));
    expect (r.find (".picker-field").getAttribute ("aria-expanded"))
      .toBe ("true");

    r.click (r.nth ("[role=option]", 2));
    expect (r.find (".picker-field").getAttribute ("aria-expanded"))
      .toBe ("false");

    r.click (r.button ("Next"));
    expect (r.sent).toEqual ([{kind: "choose_location", drive: big}]);
  });

  test ("answers the keys of a select", () =>
  {
    const r = render (location (null));

    r.key (r.find (".picker-field"), "ArrowDown");
    expect (r.find ("[role=listbox]").getAttribute ("aria-activedescendant"))
      .toBe (r.nth ("[role=option]", 0).id);

    r.key (r.find ("[role=listbox]"), "End");
    r.key (r.find ("[role=listbox]"), "Enter");

    expect (r.find (".picker-field .drive-name").textContent).toBe ("Games");
    expect (r.find (".picker-field").getAttribute ("aria-expanded"))
      .toBe ("false");

    r.key (r.find (".picker-field"), "ArrowUp");
    r.key (r.find ("[role=listbox]"), "Escape");

    expect (r.find (".picker-field").getAttribute ("aria-expanded"))
      .toBe ("false");
  });

  test ("a chosen drive that has run out of space can't go on", () =>
  {
    const r = render (location (small));

    expect (r.find (".picker-field").textContent).toContain (
      "Not enough space");
    expect (r.button ("Next").disabled).toBe (true);
  });

  test ("says so when no drive has enough space", () =>
  {
    const r = render (samples.location);

    expect (r.find (".problem").textContent).toContain (
      "None of your drives has enough free space.");
    expect (r.button ("Next").disabled).toBe (true);
  });
});

test ("the Steam library can't be chosen without Steam", () =>
{
  const r = render (samples.shortcuts);

  r.click (r.button ("Next"));

  expect (r.sent).toEqual ([{kind:    "choose_shortcuts",
                             desktop: true,
                             menu:    true,
                             steam:   false}]);
});

describe ("a Flatpak's Steam", () =>
{
  const flatpak = {kind:   "shortcuts",
                   choice: {desktop: true, menu: true, steam: false},
                   steam:  "flatpak"} satisfies view;

  test ("is asked before the Steam library is chosen", () =>
  {
    const r = render (flatpak);

    r.click (r.button ("Steam library"));

    expect (r.text ()).toContain ("Allow Steam to start IW4x?");
    expect (r.text ()).toContain ("runs in a Flatpak");

    r.click (r.button ("Allow"));
    r.click (r.button ("Next"));

    expect (r.sent).toEqual ([{kind:    "choose_shortcuts",
                               desktop: true,
                               menu:    true,
                               steam:   true}]);
  });

  test ("not allowed, leaves the Steam library out", () =>
  {
    const r = render (flatpak);

    r.click (r.button ("Steam library"));
    r.click (r.button ("Don't allow"));
    r.click (r.button ("Next"));

    expect (r.sent).toEqual ([{kind:    "choose_shortcuts",
                               desktop: true,
                               menu:    true,
                               steam:   false}]);
  });

  test ("is asked in the ready page's Shortcuts too", () =>
  {
    const r = render ({...samples.ready, steam: "flatpak"});

    r.click (r.nth ("[aria-haspopup=dialog]", 1));
    r.click (r.button ("Steam library"));
    r.click (r.button ("Allow"));
    r.click (r.button ("Apply"));

    expect (r.sent).toEqual ([{kind:    "change_shortcuts",
                               desktop: true,
                               menu:    true,
                               steam:   true}]);
  });

  test ("turning it off isn't asked", () =>
  {
    const r = render ({...samples.ready,
                       steam:     "flatpak",
                       shortcuts: {desktop: true, menu: true, steam: true}});

    r.click (r.nth ("[aria-haspopup=dialog]", 1));
    r.click (r.button ("Steam library"));

    expect (r.text ()).not.toContain ("Allow Steam to start IW4x?");
  });
});

describe ("the download", () =>
{
  test ("pauses, and resumes", () =>
  {
    const d = render (samples.downloading);

    expect (d.text ()).toContain ("Downloading Modern Warfare 2");
    d.click (d.button ("Pause"));
    expect (d.sent).toEqual ([{kind: "pause"}]);

    act (() => {root?.unmount ();});

    const p = render (samples.paused);

    p.click (p.button ("Resume"));
    expect (p.sent).toEqual ([{kind: "resume"}]);
  });

  test ("pausing can't pause again", () =>
  {
    const r = render (samples.pausing);

    expect (r.button ("Pausing…").disabled).toBe (true);
  });
});

test ("the check says what it is doing", () =>
{
  const r = render ({kind: "verifying"});

  expect (r.text ()).toContain ("Checking your files");
  expect (r.text ()).toContain (
    "Making sure nothing is missing since last time.");
});

describe ("the repair", () =>
{
  test ("pauses, and resumes", () =>
  {
    const d = render (samples.repairing);

    expect (d.find ("h1").textContent).toBe ("Restoring missing files");
    expect (d.text ()).toContain ("It's safe to close Xi.");
    d.click (d.button ("Pause"));
    expect (d.sent).toEqual ([{kind: "pause"}]);

    act (() => {root?.unmount ();});

    const p = render (samples.repair_paused);

    expect (p.text ()).toContain ("Paused");
    expect (p.find (".fill").classList.contains ("moving")).toBe (false);
    p.click (p.button ("Resume"));
    expect (p.sent).toEqual ([{kind: "resume"}]);
  });

  test ("pausing can't pause again", () =>
  {
    const r = render (samples.repair_pausing);

    expect (r.button ("Pausing…").disabled).toBe (true);
  });

  test ("of a newer release is an update", () =>
  {
    const r = render ({...samples.repairing, update: true});

    expect (r.find ("h1").textContent).toBe ("Updating IW4x");
  });
});

test ("a rate limit retries only when the machine allows it", () =>
{
  const r = render ({kind:            "rate_limited",
                     retry_at_ms:     Date.now () + 30 * 60_000,
                     retry_available: false});

  expect (r.button ("Try again").disabled).toBe (true);
  expect (r.text ()).toContain ("about 30 minutes");
});

test ("no space says the shortfall, and offers both ways", () =>
{
  const r = render (samples.no_space);

  expect (r.text ()).toContain ("about 3.0 GB more");

  r.click (r.button ("Choose another location"));
  r.click (r.button ("Try again"));

  expect (r.sent).toEqual ([{kind: "change_location"}, {kind: "retry"}]);
});

test ("failures offer their way forward", () =>
{
  const f = render (samples.failed);
  f.click (f.button ("Try again"));
  act (() => {root?.unmount ();});

  const d = render (samples.damaged);
  d.click (d.button ("Start over"));
  act (() => {root?.unmount ();});

  const h = render (samples.handover_failed);
  h.click (h.button ("Repair Xi"));
  act (() => {root?.unmount ();});

  const i = render (samples.install_xi);
  i.click (i.button ("Add to applications"));

  expect ([...f.sent, ...d.sent, ...h.sent, ...i.sent]).toEqual (
    [{kind: "retry"}, {kind: "start_over"}, {kind: "repair_xi"},
     {kind: "install_xi"}]);
});

test ("what Xi didn't expect shows its code and the way to help", () =>
{
  const r = render (samples.failed);

  expect (r.text ()).toContain ("Error code XI-3002");
  expect (r.find ("a").getAttribute ("href")).toBe ("https://forum.iw4x.io/");
});

test ("a network failure says nothing is lost, without a code", () =>
{
  const r = render ({kind:    "failed",
                     failure: {code: "XI-1001", class: "network"}});

  expect (r.text ()).toContain ("No internet connection");
  expect (r.text ()).toContain ("Nothing is lost");
  expect (r.text ()).not.toContain ("XI-1001");
});

describe ("ready", () =>
{
  test ("says where to start IW4x, and what is installed", () =>
  {
    const r = render (samples.ready);

    expect (r.text ()).toContain ("the shortcut on your desktop");
    expect (r.text ()).toContain ("Stable · r5510");
    expect (r.text ()).not.toContain ("Missing");
  });

  test ("Play starts IW4x", () =>
  {
    const r = render (samples.ready);

    r.click (r.button ("Play"));
    expect (r.sent).toEqual ([{kind: "play"}]);
  });

  test ("switches channels once another is chosen", () =>
  {
    const r = render (samples.ready);

    r.click (r.find ("[aria-haspopup=dialog]"));
    expect (r.button ("Switch").disabled).toBe (true);

    r.click (r.nth ("input[type=radio]", 1));
    r.click (r.button ("Switch to Nightly"));

    expect (r.sent).toEqual ([{kind: "switch_channel", channel: "nightly"}]);
  });

  test ("warns before an older channel", () =>
  {
    const r = render ({...samples.ready, channel: "devel"});

    r.click (r.find ("[aria-haspopup=dialog]"));
    r.click (r.nth ("input[type=radio]", 0));

    expect (r.text ()).toContain ("Stable is usually behind Devel");
  });

  test ("goes back to an earlier version of the channel", () =>
  {
    const r = render (samples.ready);

    r.click (r.find ("[aria-haspopup=dialog]"));

    const select = r.find ("select");

    act (() =>
    {
      Reflect.set (HTMLSelectElement.prototype, "value",
                   String (make_release_id (1)), select);
      select.dispatchEvent (new Event ("change", {bubbles: true}));
    });

    expect (r.text ()).toContain ("IW4x stays at r5509");

    r.click (r.button ("Go back to r5509"));
    expect (r.sent).toEqual (
      [{kind: "hold_release", release: make_release_id (1)}]);
  });

  test ("while held, follows the channel again", () =>
  {
    const r = render ({...samples.ready,
                       installed: make_release_id (1),
                       version:   "r5509",
                       held:      {id:           make_release_id (1),
                                   version:      "r5509",
                                   published_ms: 0}});

    expect (r.text ()).toContain ("held at r5509");

    r.click (r.find ("[aria-haspopup=dialog]"));

    const select = r.find ("select");

    act (() =>
    {
      Reflect.set (HTMLSelectElement.prototype, "value", "latest", select);
      select.dispatchEvent (new Event ("change", {bubbles: true}));
    });

    r.click (r.button ("Follow Stable"));
    expect (r.sent).toEqual ([{kind: "switch_channel", channel: "stable"}]);
  });

  test ("applies changed shortcuts", () =>
  {
    const r = render (samples.ready);

    r.click (r.nth ("[aria-haspopup=dialog]", 1));
    expect (r.button ("Apply").disabled).toBe (true);

    r.click (r.button ("Desktop"));
    r.click (r.button ("Apply"));

    expect (r.sent).toEqual ([{kind:    "change_shortcuts",
                               desktop: false,
                               menu:    true,
                               steam:   false}]);
  });

  test ("puts missing shortcuts back", () =>
  {
    const r = render ({...samples.ready, missing_shortcuts: "some"});

    expect (r.text ()).toContain ("Missing");

    r.click (r.nth ("[aria-haspopup=dialog]", 1));
    r.click (r.button ("Apply"));

    expect (r.sent).toEqual ([{kind:    "change_shortcuts",
                               desktop: true,
                               menu:    true,
                               steam:   false}]);
  });

  test ("hides removal for now", () =>
  {
    const r = render (samples.ready);

    expect (r.button ("Remove Xi from this computer").hidden).toBe (true);
  });

  test ("removes after asking, with the settings when chosen", () =>
  {
    const r = render (samples.ready);

    r.click (r.button ("Remove Xi from this computer"));

    expect (r.text ()).toContain ("/games/iw4x");

    r.click (r.find ("input[type=checkbox]"));
    r.click (r.button ("Remove Xi"));

    expect (r.sent).toEqual ([{kind: "remove_xi", settings: true}]);
  });

  test ("a cancelled dialog sends nothing", () =>
  {
    const r = render (samples.ready);

    r.click (r.button ("Remove Xi from this computer"));
    r.click (r.button ("Cancel"));

    expect (r.sent).toEqual ([]);
    expect (r.text ()).not.toContain ("Remove Xi?");
  });

  test ("while updating, the settings wait", () =>
  {
    const r = render ({kind:     "updating",
                       progress: {step: "fetching", done: 1, total: 2},
                       ...fields});

    expect (r.text ()).toContain ("Updating IW4x");
    expect (r.text ()).toContain ("50%");
    expect (r.text ()).not.toContain ("Remove Xi from this computer");
    expect (() => r.find ("[aria-haspopup=dialog]")).toThrow ();
    expect (r.button ("Play").disabled).toBe (true);
  });
});

test ("without a total, the bar is at 0%", () =>
{
  const r = render ({kind:     "updating",
                     progress: {step: "fetching", done: 0, total: 0},
                     ...fields});

  expect (r.find (".percent").textContent).toBe ("0%");
  expect (r.find (".fill").style.width).toBe ("0%");
  expect (r.find ("[role=progressbar]").getAttribute ("aria-valuenow"))
    .toBe ("0");
  expect (r.text ()).not.toContain (" of ");
});

test.each ([
  {kind: "downloading", moving: true},
  {kind: "pausing",     moving: true},
  {kind: "paused",      moving: false},
] as const) ("the bar shines while $kind: $moving", (c) =>
{
  const r = render (samples[c.kind]);

  expect (r.find (".fill").classList.contains ("moving")).toBe (c.moving);
});

test ("the bar's fill and percentage move in whole points, rounded down", () =>
{
  const r = render ({kind:     "updating",
                     progress: {step: "fetching", done: 2, total: 3},
                     ...fields});

  expect (r.find (".percent").textContent).toBe ("66%");
  expect (r.find (".fill").style.width).toBe ("66%");
});

test ("the download estimates the time left once it has seen enough", () =>
{
  vi.useFakeTimers ({now: 0});

  try
  {
    const v = {kind:  "downloading",
               step:  "fetching",
               phase: "depots",
               done:  0,
               total: 600 * gb} as const;

    const r = render (v);

    expect (r.text ()).toContain ("Downloading Modern Warfare 2");

    vi.setSystemTime (10_000);
    r.update ({...v, done: 10 * gb});

    expect (r.text ()).toContain ("About 10 minutes left");
  }
  finally
  {
    vi.useRealTimers ();
  }
});

test ("the IW4x files start the estimate and the speed again", () =>
{
  vi.useFakeTimers ({now: 0});

  try
  {
    const mb = 1_000_000;
    const v  = {kind:  "downloading",
                step:  "fetching",
                phase: "depots",
                done:  0,
                total: 16 * gb} as const;

    const r = render (v);

    vi.setSystemTime (50_000);
    r.update ({...v, done: 950 * mb});

    vi.setSystemTime (51_000);
    r.update ({...v, phase: "iw4x", done: 14 * gb});
    expect (r.text ()).toContain ("Installing IW4x");

    vi.setSystemTime (61_000);
    r.update ({...v, phase: "iw4x", done: 14 * gb + 190 * mb});
    expect (r.text ()).toContain ("About 2 minutes left");
    expect (r.text ()).toContain ("· 19 MB/s");
  }
  finally
  {
    vi.useRealTimers ();
  }
});

describe ("the download's speed", () =>
{
  const v = {kind:  "downloading",
             step:  "fetching",
             phase: "depots",
             done:  0,
             total: 600 * gb} as const;

  function
  at (r: rendered, ms: number, done: number): void
  {
    vi.setSystemTime (ms);
    r.update ({...v, done});
  }

  beforeEach (() => {vi.useFakeTimers ({now: 0});});
  afterEach (() => {vi.useRealTimers ();});

  test ("shows after three seconds of reports", () =>
  {
    const r = render (v);

    at (r, 2_000, 8_000_000);
    expect (r.text ()).not.toContain ("/s");

    at (r, 4_000, 16_000_000);
    expect (r.text ()).toContain ("16 MB of 600 GB · 4.0 MB/s");
  });

  test ("averages about the last 30 seconds", () =>
  {
    const r = render (v);

    at (r, 30_000, 300_000_000);
    at (r, 40_000, 400_000_000);
    expect (r.text ()).toContain ("· 10 MB/s");

    at (r, 70_000, 500_000_000);
    expect (r.text ()).toContain ("· 3.3 MB/s");
  });

  test ("goes away when the window brought no bytes", () =>
  {
    const r = render (v);

    at (r, 5_000, 50_000_000);
    at (r, 40_000, 50_000_000);
    at (r, 75_000, 50_000_000);
    expect (r.text ()).not.toContain ("/s");
  });

  test ("starts afresh after a pause", () =>
  {
    const r = render (v);

    at (r, 5_000, 50_000_000);
    r.update ({...v, kind: "paused", done: 50_000_000});
    expect (r.text ()).not.toContain ("/s");

    at (r, 600_000, 50_000_000);
    at (r, 602_000, 60_000_000);
    expect (r.text ()).not.toContain ("/s");

    at (r, 604_000, 70_000_000);
    expect (r.text ()).toContain ("· 5.0 MB/s");
  });
});

describe ("play mode", () =>
{
  test ("says which client it starts", () =>
  {
    expect (render (samples.launching).text ())
      .toContain ("Starting IW4x (mm)");
    act (() => {root?.unmount ();});
    expect (render (samples.play_updating).text ())
      .toContain ("Updating IW4x (mm)");
  });

  test ("a failure retries, and plays anyway", () =>
  {
    const r = render (samples.play_failed);

    r.click (r.button ("Try again"));
    r.click (r.button ("Play anyway"));

    expect (r.sent).toEqual ([{kind: "retry"}, {kind: "play_anyway"}]);
  });

  test ("a failure without evidence only retries", () =>
  {
    const r = render ({...samples.play_failed, play_anyway: false});

    expect (r.text ()).not.toContain ("Play anyway");
  });
});

interface finishing_case
{
  readonly name: string;
  readonly view: view;
}

const finishing_cases: readonly finishing_case[] = [
  {name: "the download",
   view: {...samples.downloading, step: "finishing", done: 4}},
  {name: "the repair",
   view: {...samples.repairing, step: "finishing", done: 4}},
  {name: "the update",
   view: {kind:     "updating",
          progress: {step: "finishing", done: 2, total: 2},
          ...fields}},
  {name: "play mode's update",
   view: {kind:     "play_updating",
          client:   "iw4x",
          progress: {step: "finishing", done: 2, total: 2}}},
];

test.each (finishing_cases) ("$name says it's finishing, not stuck", (c) =>
{
  const r = render (c.view);

  expect (r.text ()).toContain ("Finishing up");
  expect (r.text ()).toContain ("Xi isn't stuck");
  expect (r.text ()).not.toContain ("left");
  expect (r.find ("[role=progressbar]").getAttribute ("aria-valuenow"))
    .toBe ("100");
});

test.each ([
  {name: "the download",
   view: {...samples.downloading, step: "finishing", done: 4}},
  {name: "the repair",
   view: {...samples.repairing, step: "finishing", done: 4}},
] as const) ("$name can't be paused while finishing", (c) =>
{
  expect (render (c.view).button ("Pause").disabled).toBe (true);
});
