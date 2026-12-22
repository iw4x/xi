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

// The stage on which we present the views. The idea here is to approximate
// the way libadwaita moves between the pages of a navigation view, with the
// direction of the movement giving the user some sense of where they are
// in the installation process.
//
// We slide the content to the left when advancing through the steps of the
// installation and to the right when going back. A view that isn't a step
// (say, a failure reported by the main process) slides in forward and
// slides out the way things went (see direction()). Only views drawn by the
// same page fade from one to the other.
//
// There is a bit of subtlety in how we go about replacing the view. The main
// process may have moved through several states by the time we are done
// animating the view currently on the screen. We don't particularly want
// to present all these intermediate states, some of which may no longer
// make sense by the time the user sees them. So we arrange to pick up the
// most recent presentation at the end of the outgoing animation.
//
// Note that the stage only deals with how a presentation gets onto the
// screen. As far as the main process is concerned, a presentation takes
// effect as soon as it is published. The time it takes us to get around to
// showing it is entirely a renderer-side concern.
//

// The order in which the user normally encounters the steps of the
// installation.
//
// Note that a step may be represented by several kinds of view. For example,
// as far as navigation is concerned, pausing a download leaves us at the
// download step. We would get some rather strange-looking movements if we
// assigned each of these views a position of its own.
//
// We leave the transient views (signing in, resolving, etc.) out of this
// sequence. They have no position of their own, especially since the same
// kind of operation may eventually be performed from several places in the
// installation process. See direction() for how we move through them.
//
const steps: readonly (readonly view["kind"][])[] = [
  ["welcome"],
  ["sign_in"],
  ["signing_in_qr", "qr_failed"],
  ["steam_guard"],
  ["channel"],
  ["location"],
  ["shortcuts"],
  ["downloading", "pausing", "paused"],
  ["ready", "updating", "changing_shortcuts", "removing"],
];

// Some views are presented by the same page without that page having
// a position in the sequence of steps.
//
// Consider the page from which we launch the game. We may go through
// several of these views in the course of a single launch, with the
// only visible change being what the page says we are doing. It would
// look rather odd to slide the page out and then bring what is
// effectively the same page back in every time this happens.
//
// So treat a transition between views in one of these groups in the
// same way as a transition between views belonging to the same step,
// updating the page in place.
//
const pages: readonly (readonly view["kind"][])[] = [
  ["repairing", "repair_pausing", "repair_paused"],
  ["play_checking", "play_updating", "launching", "play_closing"],
];

// The views that use the form layout.
//
// From the user's point of view, the navigation buttons belong to the
// surrounding window for as long as they are going through the forms. The
// contents of the form change underneath them. Once we leave this part of
// the installation, the buttons become part of the outgoing content since
// the next view may have an entirely different arrangement of controls.
//
const forms: readonly view["kind"][] = [
  "sign_in", "signing_in_qr", "qr_failed", "steam_guard", "channel",
  "location", "shortcuts",
];

function
step_of (k: view["kind"]): number
{
  // Use the position of the group containing this kind as the position of
  // the step. A kind that is absent from steps has no position in the
  // navigation sequence, which findIndex() conveniently represents as -1.
  //
  return steps.findIndex ((s) => s.includes (k));
}

function
same_page (a: view["kind"], b: view["kind"]): boolean
{
  return a === b ||
    [...steps, ...pages].some ((g) => g.includes (a) && g.includes (b));
}

// Return 1 for a step forward, -1 for a step back, and 0 if the transition
// has no direction. The origin is the last step shown, which is what a
// transient view is measured against when we leave it.
//
export function
direction (from:   view["kind"],
           to:     view["kind"],
           origin: view["kind"] = from): number
{
  // Two views drawn by the same page give us a fade, since the page itself
  // stays.
  //
  if (same_page (from, to))
    return 0;

  const a = step_of (from);
  const b = step_of (to);

  // We are only interested in the sign of the difference. Skipping over
  // several steps (say, when Steam Guard isn't required) should look much
  // the same as advancing by one step.
  //
  if (a !== -1 && b !== -1)
    return Math.sign (b - a);

  // We don't assign a position to a transient view since it can be
  // presented at various points in the course of going through the
  // steps. Normally we animate going into and coming out of such a
  // view as going forward (including going from one transient view
  // to another).
  //
  // There is one case where we would like to animate going back,
  // though. Consider the user submitting the sign-in form and getting
  // a transient view for the duration of the sign-in attempt. If the
  // attempt fails and we present the sign-in form again, from the
  // user's point of view we have gone back to where we started.
  //
  // So when coming out of a transient view, compare the position of
  // the new view with that of the view from which we entered the
  // transient sequence. If we have arrived at the same step or an
  // earlier one, animate going back.
  //
  // Note that we may not have a position for the origin either (think
  // of Xi starting with a transient view). In this case we have no
  // basis for establishing that we are going back and assume we are
  // going forward.
  //
  const o = step_of (origin);

  return a === -1 && b !== -1 && o !== -1 && b <= o ? -1 : 1;
}

// The parameters governing the movement of the content. Distances are in
// CSS pixels and durations are in seconds, as expected by GSAP.
//
// We keep the displacement fairly small. Sliding the content across the
// entire width of the window would imply that the two views are laid out
// next to each other, which isn't really the case here. We replace the
// contents of the window partway through the transition.
//
// The outgoing half is deliberately shorter than the incoming half. Once
// the user has asked to proceed, we want to get the old view out of the way
// fairly quickly and give the new one a little more time to settle into
// place.
//
export interface motion
{
  readonly shift: number;
  readonly exit:  number;
  readonly enter: number;
}

export const normal_motion: motion  = {shift: 40, exit: 0.15, enter: 0.3};
export const reduced_motion: motion = {shift: 0, exit: 0.1, enter: 0.1};

// Return the motion parameters corresponding to the system's current
// preference.
//
export function
motion_of_system (): motion
{
  // In the reduced-motion case we get rid of the spatial movement but
  // retain a short fade. This lets us use the same machinery for replacing
  // the view in either case. In particular, there is still a well-defined
  // point at which the old presentation gives way to the new one.
  //
  // Note that we only read the preference at the time of the call. There
  // is nothing here that would cause us to pick up a subsequent change
  // to the system setting.
  //
  // @@ Should we arrange for this preference to be tracked for as long as
  //    the window is open? Presumably this would be done by the caller
  //    that supplies the motion parameters to Stage.
  //
  return window.matchMedia ("(prefers-reduced-motion: reduce)").matches
    ? reduced_motion
    : normal_motion;
}

// Return the elements of the currently mounted view that participate in
// the transition from a to b.
//
// Note that this function is called for both halves of the transition,
// with the contents of box corresponding to the view we are animating at
// the time of the call.
//
function
moving (box: HTMLElement, a: view["kind"], b: view["kind"]): Element[]
{
  // The somewhat special case is that of moving between two forms. Here
  // we want the side buttons to remain visually stationary, as if they
  // were part of the window frame. The next form will supply its own
  // buttons when it is mounted, presumably at the same positions.
  //
  // If either end of the transition uses a different layout, then we
  // include the side buttons in the animation. For example, when going
  // from the welcome view to the sign-in form, we want the navigation
  // controls of the form to appear along with its content.
  //
  const sides = forms.includes (a) && forms.includes (b)
    ? []
    : [...box.querySelectorAll (".side")];

  // The page layout marks the movable content explicitly. This allows us
  // to leave such things as the footer in place without having to know
  // much about the structure of the individual pages.
  //
  // Note that we collect the actual DOM elements here. Once React replaces
  // the contents of the stage, we will have to collect them afresh for the
  // incoming half of the animation.
  //
  return [...box.querySelectorAll ("[data-content]"), ...sides];
}

export function
Stage ({p, m, children}: {
  readonly p:        presentation;
  readonly m:        motion;
  readonly children: (p: presentation) => ReactNode;
}): ReactNode
{
  // There are two presentations that we have to keep track of here. The
  // presentation passed to us (p) is the one the main process currently
  // wants the user to see. The presentation in shown identifies the
  // generation that we have allowed onto the stage so far.
  //
  // The two will normally refer to the same generation. During an outgoing
  // animation, p may advance through several generations with shown still
  // referring to the one whose contents we are animating.
  //
  // The first presentation can go straight into shown since there is
  // nothing on the stage to animate out of the way.
  //
  const [shown, set_shown]   = useState (p);

  // The animation is split into two halves with a React render in between.
  // We first animate the existing DOM elements out of view, then let React
  // replace the contents of the stage, and finally animate the newly
  // mounted elements into view.
  //
  // We need to represent this intermediate state explicitly since setting
  // shown at the end of the outgoing animation doesn't mean that React has
  // already installed the new elements in the DOM.
  //
  // Once the incoming animation completes, we are free to start another
  // transition if there has been a change of generation in the meantime.
  //
  const [phase, set_phase]   = useState<"idle" | "leaving" | "entering"> (
    "idle");

  const box    = useRef<HTMLDivElement> (null);

  // Keep the kind of the outgoing view across the render in which we
  // replace shown. We will still need to know where we came from when
  // deciding how to bring the new content in.
  //
  const from   = useRef<view["kind"]> (p.view.kind);

  // Keep the last step we showed, which is what we measure a passage
  // against (see direction()).
  //
  const origin = useRef<view["kind"]> (p.view.kind);

  // The completion callback of the outgoing animation may run some time
  // after the render that started it. By then the presentation captured
  // by that render may be several generations out of date.
  //
  // So keep the most recently supplied presentation somewhere the callback
  // can get to without having to restart the animation every time the main
  // process publishes something.
  //
  const latest = useRef (p);

  latest.current = p;

  // A generation identifies a particular instance of a page, of which we
  // may receive many presentations in the course of its lifetime (think
  // of a page showing the progress of a download).
  //
  // As long as the presentation we are getting is for the page currently
  // on the stage, we can render it directly. Note that this applies even
  // if we haven't finished animating the page into view. There is no
  // reason to defer a progress update until the incoming animation has
  // run its course.
  //
  const last = useRef (p);

  if (p.generation === shown.generation)
    last.current = p;

  // Things get a little more interesting when we receive a presentation
  // for a different generation. At this point we still need to render
  // the old page for the duration of its outgoing animation.
  //
  // One might think that we could simply use shown in this case. Note,
  // though, that shown is the presentation with which the page was
  // originally brought onto the stage. We could have rendered quite a
  // few presentations of the page since then. If we were to go back to
  // shown, we would see, for example, the progress bar jump back to where
  // it was when the download page first came into view as we animate
  // the page out in response to Pause.
  //
  // So what we keep in last above is the most recent presentation we
  // have seen for the generation on the stage. Once we start getting
  // presentations for another generation, we leave last alone so that
  // the outgoing page can finish its animation with the contents it had
  // just before we started the transition.
  //
  // Note that last may still be referring to a previous generation if
  // we have just brought another page onto the stage. In this case shown
  // is the only presentation we have for that page.
  //
  const current = p.generation === shown.generation
    ? p
    : last.current.generation === shown.generation ? last.current : shown;

  // See if there is a new generation waiting to be presented and, if so,
  // start moving the current one out of the way.
  //
  // We do this in a layout effect since we need to operate on the DOM
  // corresponding to the render that just committed. We can then make the
  // stage inert and start the animation before the browser gets around
  // to painting it.
  //
  useLayoutEffect (() =>
  {
    const b = box.current;

    // Bail out if there is already an animation in progress. Its
    // completion will eventually get us back here with whatever
    // presentation happens to be current at that point.
    //
    // A change to a presentation of the same generation requires no
    // animation since the render has already made it visible.
    //
    if (phase !== "idle" || p.generation === shown.generation || b === null)
      return;

    if (same_page (shown.view.kind, p.view.kind))
    {
      set_shown (p);
      return;
    }

    // At this point the DOM still corresponds to shown. We know which
    // view we are leaving and which view prompted us to leave it, so we
    // can work out how to move the existing content.
    //
    // Note that the destination may change after we start the animation.
    // For now we let the outgoing half finish in the direction in which
    // it started. We will work out the incoming half based on the view
    // that we actually end up showing.
    //
    if (step_of (shown.view.kind) !== -1)
      origin.current = shown.view.kind;

    const d = direction (shown.view.kind, p.view.kind, origin.current);

    from.current = shown.view.kind;

    // Make the stage inert for the duration of the outgoing animation.
    // There is little point in letting the user continue interacting with
    // a page once the main process has advanced beyond it. In particular,
    // some of the controls may still be visible for a few frames after
    // the presentation that gave them meaning has been superseded.
    //
    // We apply this to the entire stage, including the controls that
    // remain visually stationary between forms. Their eventual replacements
    // may look identical but will belong to a different generation.
    //
    b.inert = true;
    set_phase ("leaving");

    // A forward transition moves the old content to the left, hence the
    // negation of d here. The new content will eventually come in from the
    // right. For a transition with no direction (d is zero), we leave the
    // content where it is and only animate its opacity.
    //
    // We accelerate slightly as the content leaves so that it gets out of
    // the way without much apparent hesitation.
    //
    gsap.to (moving (b, shown.view.kind, p.view.kind), {
      x:          -d * m.shift,
      opacity:    0,
      duration:   m.exit,
      ease:       "power1.in",
      onComplete: () =>
      {
        // By now the content taking part in the outgoing animation is
        // invisible and we can let React replace the page.
        //
        // Note that we deliberately pick up latest.current here. Consider
        // the case where the main process publishes a waiting view and
        // then completes the operation before we are done animating the
        // preceding form out. Showing the waiting view at this point
        // would serve little purpose and would incur another transition
        // before the user gets to see the result of the operation.
        //
        // Changing shown schedules the render of the new view. Setting
        // the phase to entering lets the other layout effect know what to
        // do with its elements once React has committed that render.
        //
        set_shown (latest.current);
        set_phase ("entering");
      },
    });
  }, [p, shown, phase, m]);

  // Bring in the new content.
  //
  // The separation into two effects is fairly significant. The completion
  // callback above still runs in the context of the outgoing animation.
  // Even after calling set_shown() there, we cannot assume that the new
  // page's elements are available to us.
  //
  // By the time this effect runs, React has committed the render associated
  // with the entering phase and we can get at the new elements.
  //
  useLayoutEffect (() =>
  {
    const b = box.current;

    if (phase !== "entering" || b === null)
      return;

    // Work out the direction again using the kind of the view we actually
    // ended up showing. It need not be the kind that prompted the outgoing
    // animation.
    //
    // For example, we may have started leaving a form in anticipation of
    // showing the next form and received a failure presentation in the
    // meantime. In this case we simply fade the failure into view.
    //
    const d = direction (from.current, shown.view.kind, origin.current);

    // Similarly, collect the elements based on the contents of the stage
    // now. The elements we animated out may have ceased to exist as part
    // of the render that got us here.
    //
    // @@ There is a potential asymmetry here if the destination changes
    //    during the outgoing animation. In particular, the decision to
    //    include the side buttons may differ between the two halves.
    //    This is worth revisiting if we see any of the controls flicker
    //    or remain hidden in such cases.
    //
    const e = moving (b, from.current, shown.view.kind);

    // The newly mounted page belongs to the generation we have admitted
    // onto the stage, so we can make it interactive again. There is no
    // particular reason to make the user wait until the contents have
    // finished settling into place.
    //
    // Note that the main process may already have advanced to another
    // generation. The intent handling on its side must account for the
    // possibility of receiving an intent from a superseded presentation.
    //
    b.inert = false;

    // Set the initial position and opacity explicitly since these elements
    // may have just been created and will normally have their final
    // appearance as far as the stylesheet is concerned.
    //
    // Doing this in a layout effect allows GSAP to establish the initial
    // appearance before the browser paints the new content. Otherwise
    // there could be a frame in which the new page appears in its resting
    // position before jumping to the starting position of the animation.
    //
    // We decelerate fairly noticeably as the content comes to rest. The
    // intention is for most of the movement to happen early, with the
    // remaining time spent settling the content into its final position.
    //
    gsap.fromTo (e, {x: d * m.shift, opacity: 0}, {
      x:          0,
      opacity:    1,
      duration:   m.enter,
      ease:       "power3.out",

      // Once the movement is over, return control of these properties to
      // the stylesheet. Leaving the inline properties set by GSAP on the
      // elements could interfere with subsequent changes to their
      // appearance, particularly if React happens to reuse the elements
      // for another presentation.
      //
      clearProps: "transform,opacity",

      onComplete: () =>
      {
        // There may already be another generation waiting for us by now.
        // Returning to idle gives the outgoing effect another opportunity
        // to compare the presentation on the stage with the one currently
        // supplied by the main process.
        //
        // This way we finish the transition already underway and converge
        // on the latest presentation without maintaining a queue of views
        // to animate through.
        //
        set_phase ("idle");
      },
    });
  }, [shown, phase, m]);

  // @@ Both effects currently assume that their animations can run to
  //    completion. We should revisit their lifetime if the stage can be
  //    unmounted during a transition or if the motion parameters can
  //    change with an animation in progress. In particular, we would
  //    probably want to arrange for the outstanding GSAP animations to
  //    be killed as part of the effect cleanup.
  //

  // Keep the stage itself mounted throughout the transitions. It gives us
  // a stable DOM element on which to manage inertness and from which to
  // find the elements belonging to whichever page is currently mounted.
  //
  // The caller supplies the actual page for the presentation we have
  // selected. This is the extent of the stage's involvement in deciding
  // what gets rendered.
  //
  return (
    <div className="stage" ref={box}>
      {children (current)}
    </div>
  );
}
