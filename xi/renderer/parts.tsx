import gsap from "gsap";

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";

import {
  start_glide,
  step_glide,
} from "./glide";

import {
  HeadIcon,
  SmallIcon,
  Spinner,
} from "./icons";

import type {
  ReactNode,
  RefObject,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  glide,
} from "./glide";

import type {
  head_icon,
} from "./icons";

import type {
  failure,
  progress,
} from "../shared/view";

// The common parts of which the pages are composed.
//
// The idea here is to keep the individual pages concerned with what we are
// asking of (or telling) the user and have the mechanics of presenting a
// page in one place. For example, a page with a form should be able to say
// which form is to be submitted by the Next button without having to arrange
// for the button to appear in the appropriate place itself.
//
export const XiUpdate = createContext<string | null> (null);

export const finishing_note = "This can take a few minutes. Xi isn't stuck.";

export interface page_props
{
  readonly send:     send;
  readonly children: ReactNode;

  // There are two ways in which we position the contents of a page. For
  // pages with forms we want the contents to start at a common height so
  // that, as the user proceeds through the installation, the next form
  // appears more or less in place of the previous one. Otherwise, centre
  // the contents in the available space.
  //
  // The width is that of the contents, independent of the space occupied
  // by the buttons on either side of it.
  //
  readonly layout?:  "form" | "centred";
  readonly width?:   400 | 440 | 480 | 560;

  // Whether the user can go back from this page. This is something the
  // caller knows from the presentation it is rendering.
  //
  readonly back?:    boolean;

  // The Next button, if any, submits the form identified here. Note that
  // the form itself belongs to the page's contents and we don't need to
  // know anything about what is in it in order to submit it.
  //
  readonly next?:    {readonly form: string; readonly disabled: boolean};

  readonly bottom?:  ReactNode;
}

export function
Page ({send,
       children,
       layout,
       width,
       back,
       next,
       bottom}: page_props): ReactNode
{
  // The availability of an Xi update is something we need to cater for
  // on every page of the installer. From the point of view of the
  // current page, an update may become available at any time during its
  // lifetime (we may, for example, be sitting on the Steam sign-in page
  // waiting for the user to enter their credentials).
  //
  // We get this information from the context so that the caller don't
  // need to know anything about Xi updates when constructing the page.
  // If there is an update ready, then we make room for the banner as
  // part of laying out the page. The rest of the page should continue
  // to function as it did prior to the appearance of the banner.
  //
  // Note that all we do in response to the user clicking Restart is
  // send an intent to the main process. There may be some work in
  // progress at this point that we need to finish before restarting Xi.
  //
  const u = useContext (XiUpdate);

  // The idea here is to let the caller determine how much of the page it
  // needs for its contents without having this affect the positioning of
  // the buttons. For example, on a page where we only ask the user to enter
  // a Steam Guard code, we may wish to make the column considerably
  // narrower than on the page where we present a choice of installation
  // locations. We still expect the buttons to be in the same place from
  // one page to the next.
  //
  // This is why the buttons are immediate children of the page and why
  // we apply the requested width further down, to the column containing
  // the caller's contents.
  //
  // We always provide a way for the user to ask to close the window.
  // Whether we can actually close it is something for the main process
  // to figure out in the context of its current state. Consider, for
  // example, the user closing the window in the middle of downloading
  // a release. There may be some state we need to write out before we
  // can let the process exit.
  //
  // Going back is a little different in that there are pages for which
  // the notion of going back makes no sense. The caller tells us whether
  // to provide the button. What going back actually entails is still
  // something for the main process to figure out upon receiving the
  // intent, at which point it will know what state it is in.
  //
  // The somewhat interesting bit here is the Next button. We expect
  // the contents of the page to contain a form if the caller specifies
  // this button. Since the button is outside the form (for the layout
  // reasons discussed above), we use the HTML form attribute to associate
  // it with the form by id.
  //
  // This is rather handy since the form can deal with submission in the
  // usual way. The code that knows how to obtain the information entered
  // by the user is presumably already in the component that renders the
  // form. There is no need for Page to get involved in any of this.
  //
  // In particular, we would like pressing Enter in an input to submit
  // the form in much the same way as clicking Next, subject to the usual
  // HTML form submission rules.
  //
  // @@ Currently we rely on the caller to arrange for the form id to
  //    correspond to that specified in next.form. Perhaps at some point
  //    we should have Page provide this id to the caller.
  //
  // Note that disabling Next only disables this particular means of
  // submitting the form. The form may have another submit button, for
  // example. So the submission handler should still check that we have
  // sufficient information to construct the intent it is about to send.
  //
  return (
    <div className={`page ${layout ?? "centred"}` +
                    (u !== null ? " with-banner" : "")}>
      {u !== null &&
        <div className="banner" role="status">
          <p>Xi {u} is ready. Restart Xi to use it.</p>
          <button type="button"
            className="pill primary"
            onClick={() => {send ({kind: "restart_xi"});}}>
            Restart
          </button>
        </div>}
      <button type="button"
        className="round close"
        aria-label="Close"
        onClick={() => {send ({kind: "request_close"});}}>
        <SmallIcon icon="close" />
      </button>
      {back === true &&
        <button type="button"
          className="round side back"
          aria-label="Back"
          onClick={() => {send ({kind: "go_back"});}}>
          <SmallIcon icon="back" />
        </button>}
      {next !== undefined &&
        <button type="submit"
          form={next.form}
          className="round side next"
          aria-label="Next"
          disabled={next.disabled}>
          <SmallIcon icon="next" />
        </button>}
      <div className={`column w${String (width ?? 560)}`} data-content="">
        {children}
      </div>
      {bottom}
      <p className="footer">Xi · IW4x Installer</p>
    </div>
  );
}

// The IW4x wordmark as text.
//
export function
Alternative ({icon,
              label,
              press}: {readonly icon:  "qr" | "person";
                       readonly label: string;
                       readonly press: () => void}): ReactNode
{
  return (
    <div className="alternative" data-content="">
      <div className="or" aria-hidden="true">
        <span />or<span />
      </div>
      <button type="button" className="flat" onClick={press}>
        <SmallIcon icon={icon} />
        {label}
      </button>
    </div>
  );
}

export function
Wordmark ({size}: {readonly size?: "small"}): ReactNode
{
  // Spell out the wordmark here and leave its appearance to the stylesheet
  // (the span allows us to colour the x independently of the rest of the
  // text). This way we can use the same wordmark at the head of a page and
  // in places where there is considerably less space for it.
  //
  // Its use here is decorative, so hide it from assistive technology. The
  // page in which it appears should have a heading of its own that makes
  // sense when read without the wordmark.
  //
  return (
    <div className={size === "small" ? "wordmark small" : "wordmark"}
      aria-hidden="true">
      IW4<span>x</span>
    </div>
  );
}

// The heading common to the installation pages.
//
export function
Head ({icon,
       title,
       lead}: {readonly icon:  head_icon | "wordmark";
               readonly title: string;
               readonly lead?: ReactNode}): ReactNode
{
  // Some pages have an icon associated with what is happening on them.
  // For those where there is no particularly meaningful icon we use the
  // IW4x wordmark in its place. We represent this choice explicitly so
  // that the caller has to decide what makes sense for its page.
  //
  // The title is the actual heading of the page. The text underneath it,
  // if any, is a paragraph and can contain markup (for example, we may
  // wish to set off a part of the explanation in bold).
  //
  // Omit the paragraph altogether if the caller hasn't supplied one since
  // it would otherwise participate in the layout of the contents.
  //
  return (
    <>
      {icon === "wordmark" ? <Wordmark /> : <HeadIcon icon={icon} />}
      <h1>{title}</h1>
      {lead !== undefined && <p className="lead">{lead}</p>}
    </>
  );
}

// A piece of information accompanying the contents of a page.
//
export function
Note ({kind, children}: {readonly kind:     "info" | "warning";
                         readonly children: ReactNode}): ReactNode
{
  // Use the kind of note to select its appearance. The text should explain
  // the significance of what we are telling the user on its own since the
  // user may have no way of distinguishing the two icons (or their colours).
  //
  // Note that we treat the entire thing as a paragraph. The children should
  // consequently be something that can appear inside a paragraph.
  //
  return (
    <p className={`note ${kind}`}>
      <SmallIcon icon={kind} />
      <span>{children}</span>
    </p>
  );
}

// The error code accompanying the explanation of a failure.
//
export function
Code ({f}: {readonly f: failure}): ReactNode
{
  // The explanation of a failure can be fairly generic since there is only
  // so much that makes sense to tell the user about what went wrong. The
  // error code, on the other hand, gives someone looking into the problem
  // something more useful to work with.
  //
  // Make an exception to the usual text selection behaviour of the page
  // for the code itself so that the user can copy it when reporting a
  // problem. There is little reason to make them transcribe it from the
  // screen.
  //
  return (
    <p className="note code">
      <b>Error code <span className="selectable">{f.code}</span></b>
    </p>
  );
}

// A page for an operation whose progress we cannot meaningfully express
// as a fraction of the work to be done.
//
export function
Busy ({send, title, lead, back}: {readonly send:  send;
                                  readonly title: string;
                                  readonly lead?: string;
                                  readonly back?: boolean}): ReactNode
{
  // There isn't anything for the user to do on this page except wait
  // (though in some cases we may be able to let them go back). All we can
  // tell them is what is happening and show that we are doing something.
  //
  // Note that we don't pass the lead to Head() here. We want a separate
  // element with status semantics so that changes to the explanation
  // within the same page can be announced by assistive technology.
  //
  // Keep this element around even if we don't currently have anything
  // to say in it. In particular, we may receive the initial presentation
  // of the page without an explanation and get one on a subsequent
  // presentation of the same operation.
  //
  return (
    <Page send={send} back={back === true}>
      <Head icon="wordmark" title={title} />
      <p className="lead busy" role="status">{lead ?? ""}</p>
      <Spinner size="normal" />
    </Page>
  );
}

// Return a size suitable for showing to the user in the installation
// pages. Use decimal units (1 GB is 1000 MB).
//
export function
format_size (bytes: number): string
{
  const units = ["bytes", "kB", "MB", "GB", "TB"] as const;
  let n = bytes;
  let u = 0;

  // Find the largest unit in which we can express the size without the
  // integral part becoming zero. For example, there isn't much point in
  // expressing 500 MB as 0.5 GB when we have a perfectly good unit for
  // expressing the former.
  //
  // Stop at the last unit we know about. Presumably we won't be dealing
  // with installations whose size makes this particularly interesting.
  //
  // @@ We use decimal units throughout the installer. Note that Windows
  //    Explorer uses binary quantities under some of the same unit names,
  //    so the sizes the user sees there may differ from what we say here.
  //
  while (n >= 1000 && u < units.length - 1)
  {
    n /= 1000;
    u++;
  }

  // For small quantities in a given unit keep one decimal place since
  // rounding to the nearest integer would lose a fair amount of useful
  // information (consider the difference between 1.1 GB and 1.4 GB).
  //
  // Once we get to two digits we can afford to lose the fractional part.
  // This is especially useful in a progress display where the value is
  // changing frequently and we have relatively little space to show it.
  // For a quantity expressed in bytes we have the exact value already.
  //
  return u === 0
    ? `${String (bytes)} bytes`
    : `${n.toFixed (n < 10 ? 1 : 0)} ${units[u] ?? ""}`;
}

// Return a human-readable estimate of the time remaining.
//
export function
format_left (seconds: number): string
{
  // Once we are down to less than a minute it makes sense to tell the
  // user approximately how many seconds are left. Round up since saying
  // there are no seconds left on an operation which hasn't finished yet
  // would be somewhat confusing.
  //
  // In fact, we keep saying there is one second left even if the estimate
  // has reached zero. The page will stop showing the estimate once the
  // operation has moved on to its next state.
  //
  if (seconds < 60)
  {
    const s = Math.max (1, Math.ceil (seconds));
    return s === 1 ? "1 second left" : `${String (s)} seconds left`;
  }

  // For longer operations an estimate to the nearest minute seems quite
  // sufficient. There is little reason to suggest that we know how many
  // seconds a download which takes several minutes is going to take.
  //
  // Round up here too so that, for example, 65 seconds is about two
  // minutes left.
  //
  // @@ At some point it may make sense to express sufficiently long
  //    estimates in hours. For now the number of minutes is probably
  //    good enough for the amount of data we expect to download.
  //
  const m = Math.ceil (seconds / 60);
  return m === 1 ? "About 1 minute left" : `About ${String (m)} minutes left`;
}

// A point from which we measure the progress of an operation.
//
// Note that done need not be zero. The operation may have been in progress
// for some time by the time the page that estimates its duration gets to
// see it.
//
interface sample
{
  readonly done:  number;
  readonly total: number;
  readonly at_ms: number;
  readonly phase: string;
}

// Estimate the number of seconds remaining at the average rate of progress
// observed by this instance of the page. Return null if we haven't observed
// enough of the operation to come up with a useful estimate.
//
// The estimate is for display purposes only. The completion of an operation
// is established by the main process.
//
export function
useEstimate (p: progress | null,
             now_ms: () => number,
             phase = ""): number | null
{
  // What we need to know is how much work has been done over a period of
  // time. Since the progress we receive is cumulative, we only need to
  // keep the value at the beginning of the period and can work out the
  // rest from the latest progress.
  //
  // Keep the sample for the lifetime of this instance of the page. There
  // is no need to schedule a render when we establish the sample since
  // there is nothing useful to display until we receive further progress.
  //
  // @@ Note that we establish (and potentially replace) the sample in the
  //    course of rendering the page. This assumes that a render which
  //    doesn't end up being committed can still serve as an observation
  //    of progress. It may make sense to move the sampling out of the
  //    render altogether at some point.
  //
  const first = useRef<sample | null> (null);

  // Bail out if we don't yet have progress from which we can work out the
  // remaining amount of work.
  //
  // Note that we leave any previous sample alone in this case. A temporary
  // absence of progress does not in itself tell us that the operation has
  // started afresh.
  //
  if (p === null || p.total === 0)
    return null;

  const t = now_ms ();
  const f = first.current;

  // Establish the point from which we are going to measure progress if
  // this is the first usable progress we have received.
  //
  // We may need to do this again in the course of an installation. For
  // example, once we are done downloading the Steam depots we may be
  // presented with progress for downloading the IW4x files. It wouldn't
  // make much sense to include the time spent downloading the depots in
  // the estimate for the latter.
  //
  // For now we infer that we are dealing with a new sequence of progress
  // if the total amount of work has changed or if the amount done has
  // fallen below that of our initial sample.
  //
  // @@ This is admittedly somewhat of a heuristic. In particular, we
  //    won't notice a restart of the operation with the same total if
  //    the new done is at least as large as that of the initial sample.
  //    Perhaps the presentation should eventually identify the sequence
  //    of progress to which a value belongs.
  //
  if (f === null ||
      f.total !== p.total ||
      p.done < f.done ||
      f.phase !== phase)
  {
    first.current = {done: p.done, total: p.total, at_ms: t, phase};
    return null;
  }

  // Work out how many bytes per second we have been getting on average
  // since establishing the sample. Note that the clock returns milliseconds
  // whereas we want the rate in bytes per second.
  //
  // We subtract the amount already done at the time of the sample since
  // we have no idea how long it took to do that part of the work. This
  // matters, for example, if we are resuming a partially downloaded
  // installation and the first progress we see already accounts for
  // several gigabytes of data.
  //
  // We deliberately keep measuring from the initial sample for the time
  // being. This should give us a reasonably steady estimate in the
  // presence of the usual short-lived variations in the download rate.
  //
  // @@ The flip side of this is that the longer the operation has been
  //    running the less responsive the estimate becomes to a sustained
  //    change in the rate. We will probably want to see how this behaves
  //    in practice before introducing some form of moving average.
  //
  // @@ Note that any time spent paused is included in elapsed if the
  //    instance of the page survives the pause. Whether this is what
  //    we want is another question.
  //
  const elapsed = (t - f.at_ms) / 1000;
  const rate    = (p.done - f.done) / elapsed;

  // Give the operation a few seconds to get going before telling the user
  // how long we think it is going to take. The first bit of progress may
  // be fairly unrepresentative of the rate at which the rest of the work
  // will proceed.
  //
  // We need to have made some progress during this time for the calculation
  // to make sense. If we have, the estimate is simply the amount of work
  // remaining divided by the rate at which we have been doing it.
  //
  return elapsed < 5 || rate <= 0 ? null : (p.total - p.done) / rate;
}

// Format a download speed for display alongside the amount downloaded,
// using the same units as for the latter.
//
export function
format_speed (bytes_per_second: number): string
{
  // The rate we calculate below is in fractional bytes per second. Round
  // it to a whole number of bytes before passing it to format_size(),
  // which takes care of picking a suitable unit for us.
  //
  return `${format_size (Math.round (bytes_per_second))}/s`;
}

// Estimate the current download speed from the progress observed by this
// instance of the page. Return null if we have yet to observe enough
// progress to come up with a meaningful figure.
//
export function
useSpeed (p: progress | null,
          now_ms: () => number,
          phase = ""): number | null
{
  // For the purposes of showing the download speed, what we would like
  // to know is roughly how fast the download has been going as of late.
  //
  // The difficulty with measuring this from individual progress updates
  // is that the Steam download proceeds in bursts. We could get the
  // progress for several chunks within a very short period of time and
  // then get nothing for a second or so. Calculating the rate between
  // successive updates would give us a figure that jumps around quite
  // considerably even on a perfectly good connection.
  //
  // So for now we calculate the average over the last 30 seconds or so.
  // This should still give the user a reasonably timely indication of
  // a change in the download speed (say, if they started downloading
  // something else over the same connection).
  //
  // As in useEstimate(), keep the samples in a ref and collect them as
  // part of rendering the page. We can calculate the new figure from
  // the progress that caused us to render in the first place and have
  // no need to arrange for another render to show it.
  //
  const window_ms = 30_000;
  const samples   = useRef<sample[]> ([]);

  // Discard whatever measurements we have accumulated if there is no
  // longer a download in progress.
  //
  // Consider what would happen if we kept them across a pause. On
  // resuming the download we would end up dividing the number of bytes
  // received by a period of time during part of which we weren't even
  // trying to download anything. So start measuring afresh once we
  // have some progress again.
  //
  if (p === null || p.total === 0)
  {
    samples.current = [];
    return null;
  }

  // As in useEstimate(), we assume that the progress belongs to the
  // same download for as long as the total remains the same and the
  // amount done doesn't go backwards.
  //
  // If either of these assumptions no longer holds, we cannot use the
  // previous samples to calculate how much was downloaded over a
  // period of time. In particular, part of the difference in the amount
  // done could be accounted for by a change in what we are downloading.
  //
  const t  = now_ms ();
  const ss = samples.current;
  const l  = ss.at (-1);

  if (l !== undefined &&
      (l.total !== p.total || p.done < l.done || l.phase !== phase))
    ss.length = 0;

  // Record the progress even if the amount done hasn't changed since
  // the last time we rendered. A period during which the download made
  // no progress is still part of the time over which we want to measure
  // its speed.
  //
  ss.push ({done: p.done, total: p.total, at_ms: t, phase});

  // Get rid of the samples that we no longer need for calculating the
  // rate. Note that we look at the second sample when deciding whether
  // to discard the first one.
  //
  // The idea here is to retain the last sample at or before the start
  // of the window, provided we have one. Had we simply discarded all
  // the samples older than 30 seconds, the period over which we
  // calculate the rate could end up being considerably shorter
  // depending on how frequently we happened to get progress updates.
  //
  // As a result, the period we measure over can be somewhat longer than
  // 30 seconds. This seems preferable to trying to interpolate the
  // amount done at the exact start of the window, seeing that we have
  // little idea of how the bytes arrived between two samples.
  //
  // @@ If there can be sufficiently long gaps between progress updates,
  //    we may need to put an upper limit on the age of the first sample.
  //
  while (ss.length > 2 && t - (ss[1]?.at_ms ?? t) >= window_ms)
    ss.shift ();

  // We don't have to wait for the entire window to fill up before
  // showing the speed. On the other hand, the first few progress
  // updates could all come from the same burst of chunks, in which
  // case the figure we would calculate could be quite misleading.
  //
  // For now require at least three seconds' worth of observations.
  // From that point on, the period over which we calculate the rate
  // will grow until we have approximately a full window's worth of
  // samples.
  //
  const f       = ss[0];
  const elapsed = f === undefined ? 0 : (t - f.at_ms) / 1000;

  if (f === undefined || elapsed < 3)
    return null;

  // Calculate the average rate over the period covered by the samples.
  // Note that elapsed is in seconds so the resulting figure is in
  // bytes per second regardless of the unit in which we eventually
  // present it to the user.
  //
  // If we haven't made any progress over this period, leave the speed
  // out of the presentation for now. It will reappear once we have
  // observed some more bytes being downloaded.
  //
  // @@ Should we distinguish a download that has stalled from one for
  //    which we have yet to calculate the speed? Currently both are
  //    represented by null.
  //
  const r = (p.done - f.done) / elapsed;
  return r > 0 ? r : null;
}

// Return the ref to the element whose width we are to adjust as new
// progress reports come in (see glide.ts for how we move the fill).
//
// Note that we maintain the position of the fill outside of React's
// state. The only thing that changes from one animation frame to the
// next is the width of this element and it seems wasteful to go through
// React's rendering machinery to update it.
//
function
useGlide (width: number): RefObject<HTMLDivElement | null>
{
  const fill   = useRef<HTMLDivElement> (null);
  const target = useRef (width);
  const g      = useRef<glide | null> (null);

  // Pass the new width on to the ticker whenever React commits a change
  // to it. Note that the ticker may still be moving the fill to the
  // width from the previous render. All we need to do in this case is
  // change its destination, leaving the position and velocity of the
  // fill as they were.
  //
  useLayoutEffect (() =>
  {
    const f = fill.current;

    target.current = width;

    // The first time around we have no previous position to move from.
    // And starting at zero would be somewhat strange if, for example,
    // we are opening a page for a download that is already halfway
    // through.
    //
    // We do this in a layout effect so that the fill has the correct
    // width by the time the browser paints the page for the first time.
    //
    // We treat every report as the starting position if the user has
    // asked for reduced motion. In this case there is no intermediate
    // movement for the ticker to perform and we can update the width
    // here.
    //
    if (g.current === null || reduced ())
    {
      g.current = start_glide (width);

      if (f !== null)
        f.style.width = `${String (width)}%`;
    }
  }, [width]);

  // Arrange to move the fill on each animation frame for as long as
  // the element is around.
  //
  // Note that there is no need to register a new callback every time
  // the width changes. The callback gets the latest target from the
  // ref that we update in the layout effect above.
  //
  useEffect (() =>
  {
    const f = fill.current;

    // There is nothing for the ticker to do if we are updating the
    // width directly in response to each progress report.
    //
    // @@ We only examine the motion preference when setting up the
    //    ticker. If the user changes it with the page open, we may
    //    need to register the callback that we didn't register here
    //    (or remove the one that we did). Should we listen for changes
    //    to the media query for the lifetime of the element?
    //
    if (f === null || reduced ())
      return;

    // The first argument passed to us by GSAP is the time elapsed
    // since its ticker started. What we need for stepping the spring
    // is the time elapsed since the previous tick, which GSAP passes
    // as its second argument, in milliseconds.
    //
    const tick = (_t: number, frame_ms: number): void =>
    {
      // Normally the layout effect will have established the initial
      // position of the fill before we get here. If for some reason
      // it hasn't, start at the latest reported width, just as we
      // would have done in the layout effect.
      //
      // Note that we need to retain the entire state returned by
      // step_glide(), including the velocity. The width of the
      // element alone would tell us where the fill is but not how
      // fast it was moving when we last updated it.
      //
      const n = step_glide (g.current ?? start_glide (target.current),
                            target.current,
                            frame_ms);

      g.current     = n;
      f.style.width = `${String (n.value)}%`;
    };

    gsap.ticker.add (tick);

    // The ticker is shared and will keep calling us after the component
    // has been unmounted if we leave the callback registered. In
    // particular, the callback holds a reference to the element we
    // obtained above, which would otherwise be kept alive.
    //
    return (): void => {gsap.ticker.remove (tick);};
  }, []);

  return fill;
}

// Return whether the user has asked for reduced motion. We consult
// the browser each time since the preference can change in the course
// of running the application.
//
function
reduced (): boolean
{
  return window.matchMedia ("(prefers-reduced-motion: reduce)").matches;
}

// A progress bar for an operation which may or may not have progress that
// can be expressed in bytes.
//
export function
Bar ({p,
      label,
      extra,
      size,
      paused}: {readonly p:       progress | null;
                readonly label:   string;
                readonly extra?:  string;
                readonly size?:   "small";
                readonly paused?: boolean}): ReactNode
{
  // Note that we may have started receiving progress reports by the time
  // we know how much work there is to do. It is equally possible for us
  // to get here before we have received the first progress report.
  //
  // For now we show 0% in both cases. The trouble with an indeterminate
  // progress bar is that, from the user's point of view, it is difficult
  // to tell whether anything is actually happening. We expect to have
  // the total fairly early on, so there seems to be little benefit in
  // having a separate presentation for this case.
  //
  // @@ Revisit if obtaining the total ends up taking a significant
  //    amount of time.
  //
  const known = p !== null && p.total !== 0;

  // Round the percentage down since we don't want to give the user the
  // impression that we are done when there is still some work to do.
  // In particular, on a download of this size, the last half a percent
  // (which would otherwise be rounded to 100%) can take a fair amount
  // of time to download.
  //
  // Note that we use the rounded value for the width of the bar as well.
  // Consider, for example, what happens when we are downloading the game:
  // a single percentage point corresponds to well over 100 MB of data, and
  // a progress report to a small fraction of that. If we were to follow
  // the bytes, the fill would creep by amounts too small to see and the
  // bar would look stuck in spite of us receiving progress reports at
  // regular intervals.
  //
  // So we move the fill a whole percentage point at a time, which is a
  // step the user can see, and leave the movement from one width to the
  // next to useGlide().
  //
  const percent = known ? Math.floor (p.done * 100 / p.total) : 0;
  const fill    = useGlide (percent);

  // The sizes underneath the bar serve to put the percentage into context.
  // Knowing that we have downloaded 90% is considerably more useful if we
  // can see whether the remaining 10% amounts to a few megabytes or a few
  // gigabytes.
  //
  // Note that we format the two sizes independently. Near the beginning
  // of a download we may, for example, have downloaded 50 MB of a total
  // of 20 GB.
  //
  const sizes = known
    ? `${format_size (p.done)} of ${format_size (p.total)}`
    : "";

  // Until we have the total, there isn't much useful information we can
  // give the user apart from the fact that we haven't made any measurable
  // progress yet. In particular, showing the number of bytes processed
  // so far without any indication of how much there is left to do is
  // unlikely to be of much help.
  //
  // Note that we suppress the extra text in this case as well. The
  // expectation here is that the caller will normally use it to show
  // an estimate of the time remaining, which only makes sense once we
  // know the total. So we leave that part of the presentation empty
  // until we can show the sizes.
  //
  return (
    <div className={size === "small" ? "bar small" : "bar"}>
      <div className="track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}>
        {/*
          The shine along the fill (see .moving in the stylesheet) says
          that something is happening even when the percentage doesn't
          move for a while, such as during a big file. A paused bar has
          nothing happening, so it stays still.
        */}
        <div className={paused === true ? "fill" : "fill moving"}
          ref={fill} />
      </div>
      <div className="numbers">
        <span className="percent">{percent}%</span>
        {known &&
          <span>{extra === undefined ? sizes : `${sizes} · ${extra}`}</span>}
      </div>
    </div>
  );
}

// Return the explanation of a failure to accompany its error code.
//
export function
failure_text (f: failure): string
{
  // The failure has already been classified by the time it reaches the
  // renderer. The idea behind the classification is that we can group
  // failures for which there is more or less the same thing the user can
  // do to recover.
  //
  // For example, there can be any number of reasons for a network operation
  // to fail, most of which the user couldn't do much about individually.
  // What they can do is check their connection and ask us to try the
  // operation again.
  //
  // Note that the error code remains available separately for the cases
  // where someone needs to establish what actually went wrong.
  //
  // We keep the switch exhaustive so that introducing another class of
  // failure entails deciding what we are going to tell the user about it.
  // The other class is for failures for which we haven't been able to
  // come up with anything particularly useful to suggest.
  //
  switch (f.class)
  {
    case "network":
      return "Xi couldn't connect. Check your internet connection and try " +
             "again.";
    case "no_space":
      return "The drive is full. Free some space and try again.";
    case "in_use":
      return "A file Xi needs to change is in use. Close IW4x and try again.";
    case "other":
      return "Xi ran into a problem it didn't expect. Please try again. If " +
             "it keeps happening, we can help.";
  }
}

// Return what the user is likely to know their system's menu of installed
// applications as.
//
export function
menu_name (): string
{
  // The distinction here is purely in what we call the menu in the UI.
  // We don't make any decisions about how to install a shortcut based on
  // this information (that is something the main process deals with).
  //
  // As such, checking the user agent seems sufficient for our purposes.
  // On Windows the name of the menu is fairly well established. On Linux
  // it depends somewhat on the desktop environment, so for now we use a
  // name that should make sense to most users.
  //
  // @@ On GNOME this would presumably be called the applications overview.
  //    Is there a better common name for this without getting into which
  //    desktop environment we happen to be running under?
  //
  return navigator.userAgent.includes ("Windows")
    ? "Start menu"
    : "Applications menu";
}
