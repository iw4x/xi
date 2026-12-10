import {
  StrictMode,
} from "react";

import {
  createRoot,
} from "react-dom/client";

import {
  App,
} from "./app";

import {
  presentations,
  usePresentation,
} from "./bridge";

import {
  Stage,
  motion_of_system,
} from "./stage";

import "./style.css";

import type {
  ReactNode,
} from "react";

const ps = new presentations (window.xi);

// The page of the latest presentation on the stage, keyed by its
// generation, so a new step starts its form afresh while progress within
// a step keeps it. Before the first presentation there is nothing to show.
//
function
Root (): ReactNode
{
  const p = usePresentation (ps);

  if (p === null)
    return null;

  return (
    <Stage p={p} m={motion_of_system ()}>
      {(q) => <App key={q.generation} v={q.view} send={ps.sender (q)} />}
    </Stage>
  );
}

const e = document.getElementById ("xi");

// The element is in index.html, next to this file, so a missing one means
// the two have gone out of step.
//
if (e === null)
  throw new Error ("index.html has no #xi element");

createRoot (e).render (
  <StrictMode>
    <Root />
  </StrictMode>
);
