import type {
  ReactNode,
} from "react";

// The icons of the boards, drawn in the current colour so that the
// stylesheet colours them. They are decoration: what they stand for is
// always in the text next to them.
//

// The longer paths, which don't fit on the line of their element.
//
const flask_path =
  "M9.5 3.5h5M10.5 3.5v5.2L5.6 17.4A2 2 0 0 0 7.4 20.5h9.2" +
  "a2 2 0 0 0 1.8-3.1l-4.9-8.7V3.5M8 15h8";

const link_path =
  "M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7" +
  "a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3";

const signal_path =
  "M8 25c6.5-6 15-9.5 24-9.5 3 0 6 .4 8.8 1.2M56 25" +
  "c-2.5-2.3-5.3-4.2-8.3-5.7";

const arrows_path =
  "M50 26A19 19 0 0 0 16 21M51 14v12H39M14 38a19 19 0 0 0 34 5" +
  "M13 50V38h12";

const eye_path =
  "M2.5 10s2.8-5.5 7.5-5.5S17.5 10 17.5 10s-2.8 5.5-7.5 5.5" +
  "S2.5 10 2.5 10z";

// The heads' icons, 64 pixels.
//
export type head_icon =
  | "person" | "shield" | "updates" | "drive" | "shortcuts"
  | "error" | "offline" | "full";

export function
HeadIcon ({icon}: {readonly icon: head_icon}): ReactNode
{
  return (
    <svg className={icon === "error" || icon === "offline" || icon === "full"
      ? "head-icon failure"
      : "head-icon"}
    width="64"
    height="64"
    viewBox="0 0 64 64"
    aria-hidden="true">
      {head_paths (icon)}
    </svg>
  );
}

function
head_paths (icon: head_icon): ReactNode
{
  switch (icon)
  {
    case "person":
      return (
        <>
          <circle cx="32" cy="22" r="11" />
          <path d="M12 56c1.5-11 9.5-18 20-18s18.5 7 20 18" />
        </>
      );
    case "shield":
      return (
        <>
          <path d="M32 6l20 8v15c0 14-9 24-20 29C21 53 12 43 12 29V14z" />
          <path d="M24 32l6 6 11-12" />
        </>
      );
    case "updates":
      return (
        <path d={arrows_path} />
      );
    case "drive":
      return (
        <>
          <rect x="8" y="14" width="48" height="36" rx="6" />
          <path d="M8 36h48" />
          <circle className="fill" cx="46" cy="43" r="2.5" />
        </>
      );
    case "shortcuts":
      return (
        <>
          <rect x="10" y="10" width="44" height="34" rx="6" />
          <path d="M24 54h16M32 44v10M26 32l10-10M28 22h8v8" />
        </>
      );
    case "error":
      return (
        <>
          <circle cx="32" cy="32" r="24" />
          <path d="M32 20v15" />
          <circle className="fill" cx="32" cy="43.5" r="2.75" />
        </>
      );
    case "offline":
      return (
        <>
          <path d={signal_path} />
          <path d="M17 34.5c4-3.7 9.3-6 15-6M47 34.5c-1.5-1.4-3.2-2.6-5-3.5" />
          <path d="M25.5 43.5c1.8-1.6 4-2.5 6.5-2.5" />
          <circle className="fill" cx="32" cy="51" r="3" />
          <path d="M12 10l40 44" />
        </>
      );
    case "full":
      return (
        <>
          <rect x="8" y="16" width="48" height="32" rx="6" />
          <rect className="fill" x="16" y="28" width="32" height="8" rx="2" />
        </>
      );
  }
}

// The choices' icons, 24 pixels for the cards and 20 for the switches.
//
export type choice_icon =
  | "stable" | "nightly" | "devel" | "drive"
  | "desktop" | "menu" | "steam";

export function
ChoiceIcon ({icon}: {readonly icon: choice_icon}): ReactNode
{
  switch (icon)
  {
    case "stable":
      return (
        <svg className="choice-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
          <path d="M8.8 12.2l2.2 2.2 4.2-4.4" />
        </svg>
      );
    case "nightly":
      return (
        <svg className="choice-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z" />
        </svg>
      );
    case "devel":
      return (
        <svg className="choice-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d={flask_path} />
        </svg>
      );
    case "drive":
      return (
        <svg className="choice-icon" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="6" width="18" height="12" rx="2.5" />
          <circle className="fill" cx="17" cy="12" r="1.2" />
          <path d="M6.5 12h6" />
        </svg>
      );
    case "desktop":
      return (
        <svg className="switch-icon" viewBox="0 0 20 20" aria-hidden="true">
          <rect x="2.5" y="3" width="15" height="10" rx="1.75" />
          <path d="M7.5 17h5M10 13v4" />
        </svg>
      );
    case "menu":
      return (
        <svg className="switch-icon" viewBox="0 0 20 20" aria-hidden="true">
          <rect x="3" y="3" width="5.5" height="5.5" rx="1.25" />
          <rect x="11.5" y="3" width="5.5" height="5.5" rx="1.25" />
          <rect x="3" y="11.5" width="5.5" height="5.5" rx="1.25" />
          <rect x="11.5" y="11.5" width="5.5" height="5.5" rx="1.25" />
        </svg>
      );
    case "steam":
      return (
        <svg className="switch-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 5h14M3 10h14M3 15h8" />
          <circle cx="15" cy="15" r="2" />
        </svg>
      );
  }
}

// The small icons: the notes' (16 pixels), the rows' and the buttons'.
//
export type small_icon =
  | "info" | "warning" | "close" | "back" | "next" | "chevron"
  | "eye" | "eye_off" | "row_updates" | "row_shortcuts";

export function
SmallIcon ({icon}: {readonly icon: small_icon}): ReactNode
{
  switch (icon)
  {
    case "info":
      return (
        <svg className="small-icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" />
          <path d="M8 7.2v3.6" />
          <circle className="fill" cx="8" cy="5" r="0.9" />
        </svg>
      );
    case "warning":
      return (
        <svg className="small-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 2.2L14.3 13.2H1.7z" />
          <path d="M8 6.4v3.2" />
          <circle className="fill" cx="8" cy="11.4" r="0.85" />
        </svg>
      );
    case "close":
      return (
        <svg className="close-icon" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 2l8 8M10 2l-8 8" />
        </svg>
      );
    case "back":
      return (
        <svg className="arrow-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M10 3L5 8l5 5" />
        </svg>
      );
    case "next":
    case "chevron":
      return (
        <svg className={icon === "next" ? "arrow-icon" : "chevron-icon"}
          viewBox="0 0 16 16"
          aria-hidden="true">
          <path d="M6 3l5 5-5 5" />
        </svg>
      );
    case "eye":
    case "eye_off":
      return (
        <svg className="eye-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d={eye_path} />
          <circle cx="10" cy="10" r="2.5" />
          {icon === "eye_off" && <path d="M3.5 3.5l13 13" />}
        </svg>
      );
    case "row_updates":
      return (
        <svg className="row-icon" viewBox="0 0 64 64" aria-hidden="true">
          <path className="thick"
            d={arrows_path} />
        </svg>
      );
    case "row_shortcuts":
      return (
        <svg className="row-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d={link_path} />
        </svg>
      );
  }
}

// The boards' spinner: an arc turning on a faint track.
//
export function
Spinner ({size}: {readonly size: "small" | "normal"}): ReactNode
{
  return (
    <svg className={`spinner ${size}`} viewBox="0 0 50 50" aria-hidden="true">
      <circle className="spin-track" cx="25" cy="25" r="20" />
      <circle className="spin-arc" cx="25" cy="25" r="20" />
    </svg>
  );
}
