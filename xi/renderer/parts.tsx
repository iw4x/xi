import type {
  ReactNode,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  failure,
  progress,
} from "../shared/view";

// The parts that pages are made of: the page itself with its round
// buttons, and the pieces of text, progress and failure they show.
//

export interface page_props
{
  readonly send:      send;
  readonly children:  ReactNode;
  readonly width?:    "narrow" | "normal" | "wide";

  // The round buttons at the sides: back sends go_back, and next submits
  // the page's form, when there is one, which disabled stops.
  //
  readonly back?:     boolean;
  readonly next?:     {readonly form: string; readonly disabled: boolean};
}

export function
Page ({send, children, width, back, next}: page_props): ReactNode
{
  return (
    <div className="page">
      <button type="button"
        className="round close"
        aria-label="Close"
        onClick={() => {send ({kind: "request_close"});}}>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor"
            strokeWidth="1.6" strokeLinecap="round" fill="none" />
        </svg>
      </button>
      {back === true &&
        <button type="button"
          className="round back"
          aria-label="Back"
          onClick={() => {send ({kind: "go_back"});}}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.8"
              strokeLinecap="round" strokeLinejoin="round" fill="none" />
          </svg>
        </button>}
      {next !== undefined &&
        <button type="submit"
          form={next.form}
          className="round next"
          aria-label="Next"
          disabled={next.disabled}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="1.8"
              strokeLinecap="round" strokeLinejoin="round" fill="none" />
          </svg>
        </button>}
      <div className={`column ${width ?? "normal"}`}>
        {children}
      </div>
      <p className="footer">Xi · IW4x Installer</p>
    </div>
  );
}

// A page that only says what is happening.
//
export function
Busy ({send, title, lead, back}: {readonly send:  send;
                                  readonly title: string;
                                  readonly lead?: string;
                                  readonly back?: boolean}): ReactNode
{
  return (
    <Page send={send} back={back === true}>
      <div className="spinner" role="progressbar" aria-label={title} />
      <h1>{title}</h1>
      {lead !== undefined && <p className="lead">{lead}</p>}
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

export function
Progress ({p}: {readonly p: progress | null}): ReactNode
{
  if (p === null || p.total === 0)
    return <progress aria-label="Progress" />;

  return (
    <>
      <progress aria-label="Progress" value={p.done} max={p.total} />
      <p className="lead">
        {format_size (p.done)} of {format_size (p.total)}
      </p>
    </>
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
      return "Something went wrong. If it happens again, tell us the code " +
             "below.";
  }
}

export function
Code ({f}: {readonly f: failure}): ReactNode
{
  return <p className="code">Error code {f.code}</p>;
}
