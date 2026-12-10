// @vitest-environment happy-dom

import {
  act,
} from "react";

import {
  createRoot,
} from "react-dom/client";

import {
  afterEach,
  describe,
  expect,
  test,
} from "vitest";

import {
  App,
} from "../../../xi/renderer/app";

import {
  make_drive_id,
  make_release_id,
} from "../../../xi/shared/intent";

import type {
  Root,
} from "react-dom/client";

import type {
  view_of,
} from "../../../xi/renderer/onboarding";

import type {
  intent,
} from "../../../xi/shared/intent";

import type {
  ready_fields,
  view,
} from "../../../xi/shared/view";

// Render a view's page into the document, recording the intents it sends,
// and drive it the way a user would.
//

// Tell React that updates run inside act (), which flushes them before
// act () returns.
//
Reflect.set (globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

interface rendered
{
  readonly sent: intent[];

  // Return the element the selector finds, throwing if there is none.
  //
  find (selector: string): HTMLElement;

  // Return the button with the label (its text, else its aria-label).
  //
  button (label: string): HTMLButtonElement;

  click (e: HTMLElement): void;
  type (label: string, text: string): void;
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
render (v: view): rendered
{
  const sent: intent[] = [];
  const host = document.createElement ("div");

  document.body.append (host);

  const r = createRoot (host);
  root = r;

  act (() =>
  {
    r.render (<App v={v} send={(i) => {sent.push (i);}} />);
  });

  const find = (s: string): HTMLElement =>
  {
    const e = host.querySelector<HTMLElement> (s);

    if (e === null)
      throw new Error (`nothing matches ${s}`);

    return e;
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
    button,

    click: (e): void => {act (() => {e.click ();});},

    // Type into the field whose label starts with the text, the way the
    // user's typing reaches React (the input's value, then its event).
    //
    type: (label, text): void =>
    {
      const l = [...host.querySelectorAll ("label")].find (
        (x) => x.textContent.trim ().startsWith (label));
      const i = l?.querySelector ("input");

      if (i === undefined || i === null)
        throw new Error (`no field ${label}`);

      act (() =>
      {
        // React watches the value through the input's own property, so
        // set it through the prototype's setter, as the browser does.
        //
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
  steam_installed:   true,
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

// One view of each kind, so every page renders at least once.
//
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
  checking_ownership: {kind: "checking_ownership"},
  no_game:            {kind: "no_game", account: "soap"},
  channel:            {kind: "channel", selected: null},
  resolving:          {kind: "resolving", channel: "stable"},
  location:           {kind:          "location",
                       drives:        [],
                       required_size: 20 * gb,
                       selected:      null},
  shortcuts:          {kind:            "shortcuts",
                       choice:          {desktop: true,
                                         menu:    true,
                                         steam:   true},
                       steam_installed: false},
  committing:         {kind: "committing"},
  restoring:          {kind: "restoring", account: "soap"},
  downloading:        {kind: "downloading", phase: "depots", done: 1, total: 4},
  pausing:            {kind: "pausing", phase: "depots", done: 1, total: 4},
  paused:             {kind: "paused", phase: "iw4x", done: 1, total: 4},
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
                       progress: {done: 1, total: 2}},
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

test ("the welcome begins", () =>
{
  const r = render (samples.welcome);

  r.click (r.button ("Sign in to Steam"));
  expect (r.sent).toEqual ([{kind: "begin"}]);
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

  test ("says why the last one failed, with the code of another", () =>
  {
    const r = render ({kind:             "sign_in",
                       account:          null,
                       previous_failure: {reason: "other", failure}});

    expect (r.text ()).toContain ("Something went wrong signing in.");
    expect (r.text ()).toContain ("XI-3002");
  });

  test ("goes back", () =>
  {
    const r = render (samples.sign_in);

    r.click (r.button ("Back"));
    expect (r.sent).toEqual ([{kind: "go_back"}]);
  });
});

test ("a Steam Guard code is sent, and a wrong one said", () =>
{
  const r = render ({kind: "steam_guard", method: "device", wrong_code: true});

  expect (r.text ()).toContain ("Steam Mobile app");
  expect (r.text ()).toContain ("That code didn't work");

  r.type ("Code", " ABCDE ");
  r.click (r.button ("Next"));

  expect (r.sent).toEqual ([{kind: "submit_code", code: "ABCDE"}]);
});

test ("a channel is chosen", () =>
{
  const r = render (samples.channel);

  r.click (r.find ("[role=radio]:nth-child(2)"));
  r.click (r.button ("Next"));

  expect (r.sent).toEqual ([{kind: "choose_channel", channel: "nightly"}]);
});

test ("only a drive with enough space can be chosen", () =>
{
  const small = make_drive_id (1);
  const big   = make_drive_id (2);
  const r     = render ({
    kind:          "location",
    required_size: 20 * gb,
    selected:      small,
    drives:        [{id: small, label: "", mount: "/mnt/small",
                     free_size: 5 * gb, enough: false},
                    {id: big, label: "Games", mount: "/mnt/games",
                     free_size: 500 * gb, enough: true}],
  });

  expect (r.text ()).toContain ("/mnt/small");
  expect (r.text ()).toContain ("not enough space");
  expect (r.button ("Next").disabled).toBe (true);

  r.click (r.find ("[role=radio]:last-child"));
  r.click (r.button ("Next"));

  expect (r.sent).toEqual ([{kind: "choose_location", drive: big}]);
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

  expect (r.text ()).toContain ("Free 3.0 GB more");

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

describe ("ready", () =>
{
  test ("switches channels once another is chosen", () =>
  {
    const r = render (samples.ready);

    expect (r.button ("Switch to Stable").disabled).toBe (true);

    r.click (r.button ("Nightly"));
    r.click (r.button ("Switch to Nightly"));

    expect (r.sent).toEqual ([{kind: "switch_channel", channel: "nightly"}]);
  });

  test ("holds a release other than the installed one", () =>
  {
    const r = render (samples.ready);

    expect (r.text ()).toContain ("Installed");

    r.click (r.button ("Install"));
    expect (r.sent).toEqual (
      [{kind: "hold_release", release: make_release_id (1)}]);
  });

  test ("applies changed shortcuts", () =>
  {
    const r = render (samples.ready);

    expect (r.button ("Apply").disabled).toBe (true);

    r.click (r.find ("input[type=checkbox]"));
    r.click (r.button ("Apply"));

    expect (r.sent).toEqual ([{kind:    "change_shortcuts",
                               desktop: false,
                               menu:    true,
                               steam:   false}]);
  });

  test ("removes after asking, with the settings when chosen", () =>
  {
    const r = render (samples.ready);

    r.click (r.button ("Remove IW4x…"));

    expect (r.text ()).toContain ("/games/iw4x");

    r.click (r.find ("section:last-child input[type=checkbox]"));
    r.click (r.button ("Remove"));

    expect (r.sent).toEqual ([{kind: "remove_xi", settings: true}]);
  });

  test ("while updating, the settings wait", () =>
  {
    const r = render ({kind:     "updating",
                       progress: {done: 1, total: 2},
                       ...fields});

    expect (r.text ()).toContain ("Updating IW4x");
    expect (r.button ("Remove IW4x…").disabled).toBe (true);
    expect (r.button ("Install").disabled).toBe (true);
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
