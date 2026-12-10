import gsap from "gsap";

import {
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type {
  ReactNode,
} from "react";

import type {
  presentation,
} from "../shared/message";

import type {
  view,
} from "../shared/view";

// The moves between views, the way libadwaita's navigation moves its pages:
// a step forward slides the new content in from the right, a step back from
// the left, and anything else (a failure, a waiting page, the first view)
// only fades, since the user didn't choose to go there. Only the content
// moves: the close button and the footer stay, and so do the back and next
// buttons from one form to the next.
//
// The page shown stays until its exit is done, and then gives way to the
// latest presentation, whatever came in the meantime. A presentation of the
// same generation (progress, a sign-in that goes busy) is shown at once.
//

// The steps in their order, by the kinds of view that show each. The
// waiting pages between them (signing in, resolving) aren't steps: they
// only fade, so that a step after one doesn't seem to go back.
//
const steps: readonly (readonly view["kind"][])[] = [
  ["welcome"],
  ["sign_in"],
  ["steam_guard"],
  ["channel"],
  ["location"],
  ["shortcuts"],
  ["downloading", "pausing", "paused"],
  ["ready"],
];

// The forms, whose back and next buttons stay put between them.
//
const forms: readonly view["kind"][] = [
  "sign_in", "steam_guard", "channel", "location", "shortcuts",
];

function
step_of (k: view["kind"]): number
{
  return steps.findIndex ((s) => s.includes (k));
}

// Return 1 for a step forward, -1 for a step back, and 0 for anything else.
//
export function
direction (from: view["kind"], to: view["kind"]): number
{
  const a = step_of (from);
  const b = step_of (to);

  return a === -1 || b === -1 ? 0 : Math.sign (b - a);
}

// How far the content slides, in pixels, and how long each half takes, in
// seconds. The exit is short and speeds up, the entrance longer and slows
// down, so that the new view seems to arrive more than the old one
// lingers.
//
export interface motion
{
  readonly shift: number;
  readonly exit:  number;
  readonly enter: number;
}

export const normal_motion: motion = {shift: 40, exit: 0.15, enter: 0.3};
export const reduced_motion: motion = {shift: 0, exit: 0.1, enter: 0.1};

// Return the motion the user's system asks for.
//
export function
motion_of_system (): motion
{
  return window.matchMedia ("(prefers-reduced-motion: reduce)").matches
    ? reduced_motion
    : normal_motion;
}

// Return the elements that move between the two views: the content, and
// the side buttons unless both are forms.
//
function
moving (box: HTMLElement, a: view["kind"], b: view["kind"]): Element[]
{
  const sides = forms.includes (a) && forms.includes (b)
    ? []
    : [...box.querySelectorAll (".side")];

  return [...box.querySelectorAll ("[data-content]"), ...sides];
}

export function
Stage ({p, m, children}: {
  readonly p:        presentation;
  readonly m:        motion;
  readonly children: (p: presentation) => ReactNode;
}): ReactNode
{
  const [shown, set_shown]   = useState (p);
  const [phase, set_phase]   = useState<"idle" | "leaving" | "entering"> (
    "idle");
  const box    = useRef<HTMLDivElement> (null);
  const from   = useRef<view["kind"]> (p.view.kind);
  const latest = useRef (p);

  latest.current = p;

  // The same view is shown as it changes, and another one waits for the
  // move.
  //
  const current = p.generation === shown.generation ? p : shown;

  // Start the exit when another view comes and nothing moves.
  //
  useLayoutEffect (() =>
  {
    const b = box.current;

    if (phase !== "idle" || p.generation === shown.generation || b === null)
      return;

    const d = direction (shown.view.kind, p.view.kind);

    from.current = shown.view.kind;
    b.inert = true;
    set_phase ("leaving");

    gsap.to (moving (b, shown.view.kind, p.view.kind), {
      x:          -d * m.shift,
      opacity:    0,
      duration:   m.exit,
      ease:       "power1.in",
      onComplete: () =>
      {
        set_shown (latest.current);
        set_phase ("entering");
      },
    });
  }, [p, shown, phase, m]);

  // Bring the new view in once it is on the page.
  //
  useLayoutEffect (() =>
  {
    const b = box.current;

    if (phase !== "entering" || b === null)
      return;

    const d = direction (from.current, shown.view.kind);
    const e = moving (b, from.current, shown.view.kind);

    b.inert = false;

    gsap.fromTo (e, {x: d * m.shift, opacity: 0}, {
      x:          0,
      opacity:    1,
      duration:   m.enter,
      ease:       "power3.out",
      clearProps: "transform,opacity",
      onComplete: () => {set_phase ("idle");},
    });
  }, [shown, phase, m]);

  return (
    <div className="stage" ref={box}>
      {children (current)}
    </div>
  );
}
