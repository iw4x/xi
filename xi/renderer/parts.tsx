import {
  useRef,
} from "react";

import {
  HeadIcon,
  SmallIcon,
  Spinner,
} from "./icons";

import type {
  ReactNode,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  head_icon,
} from "./icons";

import type {
  failure,
  progress,
} from "../shared/view";

// The parts that pages are made of: the shell with its round buttons, the
// head, the notes, the progress bar, and the pieces of text they show.
//

export interface page_props
{
  readonly send:     send;
  readonly children: ReactNode;

  // A form's column starts at the same height on every form, so that one
  // follows the other in place. Everything else is centred.
  //
  readonly layout?:  "form" | "centred";
  readonly width?:   400 | 440 | 480 | 560;

  // The round buttons at the sides: back sends go_back, and next submits
  // the page's form, which disabled stops.
  //
  readonly back?:    boolean;
  readonly next?:    {readonly form: string; readonly disabled: boolean};
}

export function
Page ({send, children, layout, width, back, next}: page_props): ReactNode
{
  return (
    <div className={`page ${layout ?? "centred"}`}>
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
      <p className="footer">Xi · IW4x Installer</p>
    </div>
  );
}

// IW4x's wordmark, with the 4 in green.
//
export function
Wordmark ({size}: {readonly size?: "small"}): ReactNode
{
  return (
    <div className={size === "small" ? "wordmark small" : "wordmark"}
      aria-hidden="true">
      IW<span>4</span>x
    </div>
  );
}

// The head of a page: its icon (the wordmark when there is none), the
// title, and the line under it.
//
export function
Head ({icon,
       title,
       lead}: {readonly icon:  head_icon | "wordmark";
               readonly title: string;
               readonly lead?: ReactNode}): ReactNode
{
  return (
    <>
      {icon === "wordmark" ? <Wordmark /> : <HeadIcon icon={icon} />}
      <h1>{title}</h1>
      {lead !== undefined && <p className="lead">{lead}</p>}
    </>
  );
}

// A note: information, and a warning.
//
export function
Note ({kind, children}: {readonly kind:     "info" | "warning";
                         readonly children: ReactNode}): ReactNode
{
  return (
    <p className={`note ${kind}`}>
      <SmallIcon icon={kind} />
      <span>{children}</span>
    </p>
  );
}

// The code of a failure, which the user can select to quote it.
//
export function
Code ({f}: {readonly f: failure}): ReactNode
{
  return (
    <p className="note code">
      <b>Error code <span className="selectable">{f.code}</span></b>
    </p>
  );
}

// A page that says what is happening, with the spinner.
//
export function
Busy ({send, title, lead, back}: {readonly send:  send;
                                  readonly title: string;
                                  readonly lead?: string;
                                  readonly back?: boolean}): ReactNode
{
  return (
    <Page send={send} back={back === true}>
      <Head icon="wordmark" title={title} />
      <p className="lead busy" role="status">{lead ?? ""}</p>
      <Spinner size="normal" />
    </Page>
  );
}

// Return the size in the units people read sizes in, the way Windows and
// GNOME's file managers show them (powers of 1000).
//
export function
format_size (bytes: number): string
{
  const units = ["bytes", "kB", "MB", "GB", "TB"] as const;
  let n = bytes;
  let u = 0;

  while (n >= 1000 && u < units.length - 1)
  {
    n /= 1000;
    u++;
  }

  return u === 0
    ? `${String (bytes)} bytes`
    : `${n.toFixed (n < 10 ? 1 : 0)} ${units[u] ?? ""}`;
}

// Return how long the seconds take, the way the boards say it.
//
export function
format_left (seconds: number): string
{
  if (seconds < 60)
  {
    const s = Math.max (1, Math.ceil (seconds));
    return s === 1 ? "1 second left" : `${String (s)} seconds left`;
  }

  const m = Math.ceil (seconds / 60);
  return m === 1 ? "About 1 minute left" : `About ${String (m)} minutes left`;
}

interface sample
{
  readonly done:  number;
  readonly total: number;
  readonly at_ms: number;
}

// Return the seconds left at the rate the page has seen, null until it has
// seen enough: the bytes since the first sample over the time since, once
// five seconds have passed. A new phase (another total, fewer bytes) starts
// over from its first sample.
//
export function
useEstimate (p: progress | null, now_ms: () => number): number | null
{
  const first = useRef<sample | null> (null);

  if (p === null || p.total === 0)
    return null;

  const t = now_ms ();
  const f = first.current;

  if (f === null || f.total !== p.total || p.done < f.done)
  {
    first.current = {done: p.done, total: p.total, at_ms: t};
    return null;
  }

  const elapsed = (t - f.at_ms) / 1000;
  const rate    = (p.done - f.done) / elapsed;

  return elapsed < 5 || rate <= 0 ? null : (p.total - p.done) / rate;
}

// The progress bar with its percentage and sizes, and an indeterminate one
// while there is nothing to count.
//
export function
Bar ({p,
      label,
      extra,
      size}: {readonly p:      progress | null;
              readonly label:  string;
              readonly extra?: string;
              readonly size?:  "small"}): ReactNode
{
  const known   = p !== null && p.total !== 0;
  const percent = known ? Math.floor (p.done * 100 / p.total) : 0;
  const sizes   = known
    ? `${format_size (p.done)} of ${format_size (p.total)}`
    : "";

  return (
    <div className={size === "small" ? "bar small" : "bar"}>
      <div className={known ? "track" : "track indeterminate"}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={known ? percent : undefined}>
        <div className="fill"
          style={known ? {width: `${String (percent)}%`} : undefined} />
      </div>
      {known &&
        <div className="numbers">
          <span className="percent">{percent}%</span>
          <span>{extra === undefined ? sizes : `${sizes} · ${extra}`}</span>
        </div>}
    </div>
  );
}

// Return what to tell the user about a failure of the class.
//
export function
failure_text (f: failure): string
{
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

// Return the platform's name for its menu of applications.
//
export function
menu_name (): string
{
  return navigator.userAgent.includes ("Windows")
    ? "Start menu"
    : "Applications menu";
}
