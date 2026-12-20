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
  XiUpdate,
} from "./parts";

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

  // There are two presentations to keep track of here. The one we have
  // received most recently from the main process (p) is the presentation
  // we would like to get to. The one Stage asks us to render (q) is the
  // presentation it needs a page for at this particular point in time.
  //
  // Consider what happens when we receive a presentation for the next
  // step of the installation. It may take some time for Stage to get the
  // previous page out of the way and during this time it may still need
  // to render an App for the previous presentation.
  //
  // This has a somewhat subtle implication for the sender. Suppose the
  // user manages to click a button on the outgoing page during this
  // interval. If we were to derive the sender from p, then the resulting
  // intent would appear to the main process as originating from the new
  // generation. And the main process would have no way of knowing that
  // the user had actually clicked a button on the previous page.
  //
  // So we derive both the view and its sender from q. This way the
  // generation carried by an intent corresponds to that of the
  // presentation from which the user was able to produce it. The main
  // process can then deal with such an intent in the usual way.
  //
  // Another somewhat subtle aspect of this arrangement is the lifetime of
  // the App component. React may reuse an existing component instance
  // across renders if we keep rendering a component of the same type at
  // the same position. In our case this may happen across what are, as
  // far as the machine is concerned, two distinct steps of the
  // installation.
  //
  // Consider, for example, returning to the sign-in page some time after
  // an unsuccessful sign-in attempt. We expect to get a fresh instance
  // of the page in this case, including whatever state its components
  // maintain locally.
  //
  // We can arrange for this by using the generation as the App's key.
  // A change of generation will cause React to construct a new App
  // subtree regardless of whether we happen to be rendering the same
  // kind of view again.
  //
  // Note that we may render an App quite a number of times in the course
  // of a single generation. Downloading a release is perhaps the most
  // obvious example of this. Each progress update gives us another
  // presentation, but since its generation stays the same, React can
  // apply the update to the existing component instances.
  //
  // The sign-in fields are established outside this keyed subtree so
  // their lifetime is independent of that of any particular sign-in
  // page. Recreating the page does not, by itself, discard the fields
  // supplied through this context.
  //
  // The Xi update context is established outside Stage. Note that we
  // derive its value from p here. This means that upon receiving the
  // removing presentation we suppress the update banner immediately,
  // including on any outgoing page that Stage may still be rendering.
  //
  // @@ If we ever want the update banner to participate in the transition
  //    between pages, we will probably need to revisit this arrangement.
  //
  // Finally, keep Stage itself unkeyed. For Stage to be able to perform
  // a transition it needs to retain information from the previous render.
  // Keying it by generation would result in precisely this information
  // being lost at the point where we need it.
  //
  return (
    <SignInFields value={fields}>
      <XiUpdate value={p.view.kind === "removing" ? null : p.xi_update}>
        <Stage p={p} m={motion_of_system ()}>
          {(q) => <App key={q.generation} v={q.view} send={ps.sender (q)} />}
        </Stage>
      </XiUpdate>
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
