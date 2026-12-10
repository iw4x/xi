// @vitest-environment happy-dom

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
  act (() => {root?.unmount ();});
  root = null;
  document.body.innerHTML = "";
});

function
at (generation: number, v: view): presentation
{
  return {generation: make_generation (generation), view: v};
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
  expect (direction ("downloading", "paused")).toBe (0);
  expect (direction ("sign_in", "failed")).toBe (0);
  expect (direction ("steam_guard", "signing_in")).toBe (0);
  expect (direction ("signing_in", "steam_guard")).toBe (0);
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

test ("the same view changes in place", () =>
{
  const d = {kind: "downloading", phase: "depots", done: 1, total: 4} as const;
  const h = show (at (1, d), at (1, {...d, done: 2}));

  expect (h.textContent).toContain ("\"done\":2");
});

test ("a page leaves with its latest view", () =>
{
  const d = {kind: "downloading", phase: "depots", done: 1, total: 4} as const;
  const h = show_moving ({shift: 40, exit: 60, enter: 0},
                         at (1, d),
                         at (1, {...d, done: 3}),
                         at (2, {...d, kind: "paused", done: 3}));

  expect (h.querySelector<HTMLElement> (".stage")?.inert).toBe (true);
  expect (h.textContent).toContain ("\"done\":3");
  expect (h.textContent).toContain ("downloading");
});
