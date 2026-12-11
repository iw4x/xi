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
  SignInFields,
} from "./onboarding";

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

// Keep the presentations outside of the React tree. The lifetime of the
// connection to the main process is that of the page, which may be longer
// than that of any particular instance of Root (for example, React may
// unmount and mount it again in strict mode).
//
const ps = new presentations (window.xi);

// What the user typed in the sign-in form, kept for as long as the page
// lives (see sign_in_fields in onboarding.tsx).
//
const fields = {account: "", password: ""};

// The root of the renderer. There is very little of the application itself
// here since what we are supposed to show at any given time is decided by
// the main process.
//
function
Root (): ReactNode
{
  const p = usePresentation (ps);

  // We may get here before the main process has sent us its initial
  // presentation. In fact, at this point we don't even know whether we
  // are starting a new installation or opening an existing one. So for
  // now leave the page empty and let the first presentation tell us what
  // to show.
  //
  // @@ If this becomes perceptible on slower machines, we may want a
  //    splash that we can show independently of the main process. For
  //    now the assumption is that we get the first presentation sufficiently
  //    early in the lifetime of the window.
  //
  if (p === null)
    return null;

  // There is a somewhat subtle distinction between the presentation we
  // pass to Stage and the one for which Stage asks us to render an App.
  // During a transition the stage may still be showing the previous
  // presentation, at which point q need not be the same as p.
  //
  // This is particularly significant for the sender. Suppose the user
  // clicks on something in the outgoing page after we have already
  // received the next presentation. We want the intent to belong to the
  // generation of the page on which the user actually clicked. So derive
  // the sender from q here, together with the view that it accompanies.
  //
  // Note that we key the App by the generation of the presentation. The
  // reason for doing this is that React would otherwise be free to reuse
  // the component instances from the previous step if they happen to be
  // of the same type. Consider, for example, returning to the sign-in
  // page after an unsuccessful attempt. We want the form to start afresh
  // in this case.
  //
  // On the other hand, we may receive quite a few presentations over the
  // course of a single step (download progress being the obvious example).
  // These have the same generation and so React can update the existing
  // page without losing any state that belongs to it.
  //
  // Keep the Stage itself unkeyed so that it survives the change of
  // generation. It needs to live across steps to be able to transition
  // from one to the next.
  //
  return (
    <SignInFields value={fields}>
      <Stage p={p} m={motion_of_system ()}>
        {(q) => <App key={q.generation} v={q.view} send={ps.sender (q)} />}
      </Stage>
    </SignInFields>
  );
}

// The element into which we render the application is part of index.html
// and the two are expected to be shipped together. If we cannot find it,
// then there is something wrong with the page itself and there is little
// point in trying to continue (we wouldn't have anywhere to render an
// error page either).
//
const e = document.getElementById ("xi");

if (e === null)
  throw new Error ("index.html has no #xi element");

// Run the entire tree in strict mode. Among other things, in a development
// build this exercises the case where React sets up an effect, tears it
// down, and then sets it up again. This is useful here since some of the
// renderer's effects deal with things whose lifetime extends beyond that
// of a React component.
//
// In particular, mounting Root again should leave us with the same
// presentation that we had before unmounting it. The presentation belongs
// to the connection to the main process (ps above) and subscribing to it
// should have no effect on which step the installation is in.
//
createRoot (e).render (
  <StrictMode>
    <Root />
  </StrictMode>
);
