// @vitest-environment happy-dom

import gsap from "gsap";

import {
  act,
} from "react";

import {
  createRoot,
} from "react-dom/client";

import {
  afterEach,
  expect,
  test,
  vi,
} from "vitest";

import {
  Stage,
  direction,
} from "../../../xi/renderer/stage";

import {
  make_generation,
} from "../../../xi/shared/message";

import type {
  Root,
} from "react-dom/client";

import type {
  motion,
} from "../../../xi/renderer/stage";

import type {
  presentation,
} from "../../../xi/shared/message";

import type {
  view,
} from "../../../xi/shared/view";

Reflect.set (globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const instant: motion = {shift: 40, exit: 0, enter: 0};

let root: Root | null = null;

afterEach (() =>
{
  vi.restoreAllMocks ();
  act (() => {root?.unmount ();});
  root = null;
  document.body.innerHTML = "";
});

function
at (generation: number, v: view): presentation
{
  return {generation: make_generation (generation), view: v, xi_update: null};
}

function
show (...ps: presentation[]): HTMLElement
{
  return show_moving (instant, ...ps);
}

function
show_moving (m: motion, ...ps: presentation[]): HTMLElement
{
  const host = document.createElement ("div");
  document.body.append (host);

  const r = createRoot (host);
  root = r;

  for (const p of ps)
    act (() =>
    {
      r.render (
        <Stage p={p} m={m}>
          {(q) => <div data-content="">{JSON.stringify (q.view)}</div>}
        </Stage>);
    });

  return host;
}

test ("forward and back follow the onboarding's order", () =>
{
  expect (direction ("welcome", "sign_in")).toBe (1);
  expect (direction ("location", "channel")).toBe (-1);
  expect (direction ("sign_in", "failed")).toBe (1);
  expect (direction ("signing_in", "checking_ownership")).toBe (1);
});

test.each ([
  {from: "downloading",   to: "paused"},
  {from: "ready",         to: "updating"},
  {from: "removing",      to: "ready"},
  {from: "play_checking", to: "launching"},
  {from: "repairing",     to: "repair_paused"},
  {from: "failed",        to: "failed"},
  {from: "signing_in_qr", to: "qr_failed"},
] as const) ("$from to $to changes in place", (c) =>
{
  expect (direction (c.from, c.to)).toBe (0);
});

test.each ([
  {from: "welcome",     to: "signing_in",  origin: "welcome",     d:  1},
  {from: "sign_in",     to: "signing_in",  origin: "sign_in",     d:  1},
  {from: "steam_guard", to: "signing_in",  origin: "steam_guard", d:  1},
  {from: "signing_in",  to: "sign_in",     origin: "sign_in",     d: -1},
  {from: "signing_in",  to: "steam_guard", origin: "steam_guard", d: -1},
  {from: "signing_in",  to: "steam_guard", origin: "sign_in",     d:  1},
  {from: "signing_in",  to: "sign_in",     origin: "welcome",     d:  1},
  {from: "signing_in",  to: "welcome",     origin: "sign_in",     d: -1},
  {from: "signing_in",  to: "steam_guard", origin: "signing_in",  d:  1},
  {from: "channel",     to: "resolving",   origin: "channel",     d:  1},
  {from: "resolving",   to: "location",    origin: "channel",     d:  1},
  {from: "resolving",   to: "failed",      origin: "channel",     d:  1},
  {from: "failed",      to: "channel",     origin: "channel",     d: -1},
  {from: "updating",    to: "failed",      origin: "ready",       d:  1},
  {from: "failed",      to: "ready",       origin: "ready",       d: -1},
  {from: "restoring",   to: "ready",       origin: "restoring",   d:  1},
] as const) ("from $origin, $from to $to moves $d", (c) =>
{
  expect (direction (c.from, c.to, c.origin)).toBe (c.d);
});

test.each ([
  {from: "sign_in",       to: "signing_in_qr", d:  1},
  {from: "signing_in_qr", to: "sign_in",       d: -1},
  {from: "qr_failed",     to: "sign_in",       d: -1},
] as const) ("$from to $to moves $d", (c) =>
{
  expect (direction (c.from, c.to)).toBe (c.d);
});

test ("a sign-in slides out the way it went", () =>
{
  const to = vi.spyOn (gsap, "to");
  const form = {kind:             "sign_in",
                account:          null,
                previous_failure: null} as const;
  const busy = {kind: "signing_in", account: "soap"} as const;
  const code = {kind:       "steam_guard",
                method:     "device",
                wrong_code: false} as const;

  show (at (1, {kind: "welcome"}),
        at (2, form),
        at (3, busy),
        at (4, form),
        at (5, busy),
        at (6, code),
        at (7, busy),
        at (8, {...code, wrong_code: true}));

  expect (to.mock.calls.map (([, vars]) => vars.x))
    .toEqual ([-40, -40, 40, -40, -40, -40, 40]);
});

test ("another view takes the stage", () =>
{
  const h = show (at (1, {kind: "welcome"}),
                  at (2, {kind:             "sign_in",
                          account:          null,
                          previous_failure: null}));

  expect (h.textContent).toContain ("sign_in");
  expect (h.querySelector<HTMLElement> (".stage")?.inert).toBe (false);
});

test ("the latest of the views that came while one left is shown", () =>
{
  const h = show (at (1, {kind: "welcome"}),
                  at (2, {kind: "checking_ownership"}),
                  at (3, {kind: "no_game", account: "soap"}));

  expect (h.textContent).toContain ("no_game");
});

test ("another view of the same page changes in place", () =>
{
  const to = vi.spyOn (gsap, "to");
  const d = {kind:  "downloading",
             step:  "fetching",
             phase: "depots",
             done:  1,
             total: 4} as const;
  const h = show_moving ({shift: 40, exit: 60, enter: 60},
                         at (1, d),
                         at (2, {...d, kind: "pausing"}),
                         at (3, {...d, kind: "paused"}),
                         at (4, d));

  expect (to).not.toHaveBeenCalled ();
  expect (h.querySelector<HTMLElement> (".stage")?.inert).toBe (false);
  expect (h.textContent).toContain ("downloading");
});

test ("the same view changes in place", () =>
{
  const d = {kind:  "downloading",
             step:  "fetching",
             phase: "depots",
             done:  1,
             total: 4} as const;
  const h = show (at (1, d), at (1, {...d, done: 2}));

  expect (h.textContent).toContain ("\"done\":2");
});

test ("a page leaves with its latest view", () =>
{
  const d = {kind:  "downloading",
             step:  "fetching",
             phase: "depots",
             done:  1,
             total: 4} as const;
  const h = show_moving ({shift: 40, exit: 60, enter: 0},
                         at (1, d),
                         at (1, {...d, done: 3}),
                         at (2, {kind: "checking_ownership"}));

  expect (h.querySelector<HTMLElement> (".stage")?.inert).toBe (true);
  expect (h.textContent).toContain ("\"done\":3");
  expect (h.textContent).toContain ("downloading");
});
