import type {
  ReactNode,
} from "react";

// The icons used throughout the boards.
//
// The drawings are made in terms of the current colour, with the actual
// colour coming from the stylesheet. This way an icon follows the appearance
// of whatever it is part of without having to know anything about the state
// of the board.
//
// Note that all the icons here are decorative as far as accessibility is
// concerned. The meaning of an icon should be apparent from the text of the
// surrounding element. In the case of a button that consists entirely of an
// icon, it is the responsibility of the button to provide an accessible name.
//
// Most of the drawings consist of strokes. Where a part of a drawing needs
// to be filled in (the indicator light on a drive, for example), we mark it
// with the fill class and let the stylesheet take care of it. See the
// corresponding rules before changing how an icon is drawn.
//

// Keep the longer paths out of the markup so that we can still read the
// structure of the drawing without having to work around a particularly
// long attribute value.
//
// Note that the coordinates belong to the view box of the icon in which
// the path is used. If we reuse a path in an icon of a different size, we
// normally want to retain its original view box and let SVG scale it (see
// the update icon below for an example).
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

// The icons that go into the heads of the boards. These are drawn on a
// 64 by 64 coordinate grid and have a nominal size of 64 pixels.
//
// A board selects an icon according to what it is presenting to the user.
// We can tell from the choice of icon whether it needs the appearance of
// a failure (see HeadIcon()).
//
export type head_icon =
  | "person" | "shield" | "updates" | "drive" | "shortcuts" | "qr"
  | "error" | "offline" | "full";

export function
HeadIcon ({icon}: {readonly icon: head_icon}): ReactNode
{
  // All the head icons occupy the same amount of space on the board and
  // have pretty much the same drawing conventions. So we can take care
  // of the enclosing SVG here and leave head_paths() to supply the actual
  // drawing.
  //
  // The one bit of variation in the enclosing element is the failure
  // class. The offline and full drive icons are currently only used to
  // explain a failure, so we can infer the appearance from the icon
  // without having to pass it separately from each board.
  //
  // @@ If we start using these icons to present ordinary status
  //    information (for example, to indicate that an installation is
  //    available offline), then we will probably want the board to
  //    specify the appearance explicitly.
  //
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

// Return the contents of the SVG element supplied by HeadIcon(). All the
// coordinates below are in terms of its 64 by 64 view box.
//
// Note that where a drawing consists of several elements, we return a
// fragment. There is no need for an intervening SVG group since the
// elements already inherit the drawing properties from the enclosing SVG.
//
function
head_paths (icon: head_icon): ReactNode
{
  // Keep the drawings complete within their respective cases so that it
  // is possible to work on one without having to piece it together from
  // several functions.
  //
  // There should be a drawing for every value of head_icon. In particular,
  // there is no generic drawing to fall back on if we forget to provide
  // one when adding a new icon.
  //
  switch (icon)
  {
    case "person":
      return (
        <>
          <circle cx="32" cy="22" r="11" />
          <path d="M12 56c1.5-11 9.5-18 20-18s18.5 7 20 18" />
        </>
      );

    case "qr":
      return (
        <>
          <rect x="6" y="6" width="20" height="20" rx="4" />
          <path className="fill" d="M13 13h6v6h-6z" />
          <rect x="38" y="6" width="20" height="20" rx="4" />
          <path className="fill" d="M45 13h6v6h-6z" />
          <rect x="6" y="38" width="20" height="20" rx="4" />
          <path className="fill" d="M13 45h6v6h-6z" />
          <path className="fill" d="M36 36h6v6h-6z" />
          <path className="fill" d="M48 36h6v6h-6z" />
          <path className="fill" d="M42 42h6v6h-6z" />
          <path className="fill" d="M36 48h6v6h-6z" />
          <path className="fill" d="M54 48h6v6h-6z" />
          <path className="fill" d="M48 54h6v6h-6z" />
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
      // We use the same drawing for the update row on the ready board.
      // Keep the path in one place so that the two remain recognizably
      // the same icon. The row adjusts the stroke to account for the
      // smaller size at which it is displayed.
      //
      return (
        <path d={arrows_path} />
      );

    case "drive":
      // The indicator light is a solid circle. At this size an outlined
      // circle would leave very little room for the interior of the
      // circle, especially with the stroke used by the head icons.
      //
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
      // Draw the dot of the exclamation mark as a filled circle so that
      // its size is independent of the stroke used for the rest of the
      // drawing.
      //
      return (
        <>
          <circle cx="32" cy="32" r="24" />
          <path d="M32 20v15" />
          <circle className="fill" cx="32" cy="43.5" r="2.75" />
        </>
      );

    case "offline":
      // The signal arcs have gaps where the diagonal crosses them. If we
      // were to draw the complete arcs and then draw the diagonal over
      // them, the strokes would run into one another and the resulting
      // drawing would be somewhat difficult to read.
      //
      // We leave the gaps in the geometry itself. In particular, we
      // don't need to know the background colour of the board to make
      // the diagonal distinguishable from the signal arcs.
      //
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
      // The filled portion of the drive is part of the drawing and does
      // not represent the actual amount of space used. The board supplies
      // the relevant figures separately.
      //
      return (
        <>
          <rect x="8" y="16" width="48" height="32" rx="6" />
          <rect className="fill" x="16" y="28" width="32" height="8" rx="2" />
        </>
      );
  }
}

// The icons that accompany the choices presented to the user.
//
// There are two sizes here. The icons in the choice cards are drawn on a
// 24 by 24 grid, and those accompanying the shortcut switches on a 20 by
// 20 grid. The latter have their own drawings since simply scaling down
// a card icon would make its strokes and the spaces between them rather
// small.
//
export type choice_icon =
  | "stable" | "nightly" | "devel" | "drive"
  | "desktop" | "menu" | "steam";

export function
ChoiceIcon ({icon}: {readonly icon: choice_icon}): ReactNode
{
  // Here we keep the enclosing SVG with the drawing since the choice of
  // icon determines both the coordinate system and the class used to
  // style the element.
  //
  // There is intentionally no size argument. We know where each of these
  // icons is used and can give it the appropriate treatment here. The
  // stylesheet determines how much space the resulting element occupies
  // in the choice.
  //
  switch (icon)
  {
    case "stable":
      // This is essentially the same drawing as the shield in a board's
      // head, except that the proportions have been worked out for the
      // smaller coordinate grid.
      //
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
      // The smaller rendition of the drive icon. We use a horizontal
      // stroke to suggest the front of the drive and retain the filled
      // indicator light so that it still looks like the drive in the
      // board's head.
      //
      return (
        <svg className="choice-icon" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="6" width="18" height="12" rx="2.5" />
          <circle className="fill" cx="17" cy="12" r="1.2" />
          <path d="M6.5 12h6" />
        </svg>
      );

    case "desktop":
      // From here on the icons accompany the shortcut switches. Note
      // the smaller view box and the switch-icon class.
      //
      // The drawing has no knowledge of whether the switch is on. The
      // appearance of the surrounding control communicates that state.
      //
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
      // Represent the Steam library as a list with a distinguished entry.
      // The text accompanying the switch identifies the library as Steam,
      // so there is no need to reproduce the Steam logo here.
      //
      return (
        <svg className="switch-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 5h14M3 10h14M3 15h8" />
          <circle cx="15" cy="15" r="2" />
        </svg>
      );
  }
}

// The remaining icons used by the boards, most of which accompany a small
// piece of text or appear inside a button.
//
// Note that small in this context refers to the size at which we display
// the icon. The view box may be considerably larger, as is the case with
// the update row's icon, which reuses the drawing from the board's head.
//
export type small_icon =
  | "info" | "warning" | "error" | "close" | "back" | "next" | "chevron"
  | "eye" | "eye_off" | "row_updates" | "row_shortcuts" | "qr" | "person";

export function
SmallIcon ({icon}: {readonly icon: small_icon}): ReactNode
{
  // As with ChoiceIcon(), the enclosing SVG is part of the drawing here.
  // The size of the coordinate grid depends on where the icon is used
  // and, in some cases, whether we are reusing an existing drawing.
  //
  // Note that the class of an icon need not be unique to its drawing.
  // For example, the two directions of the button arrow use the same
  // class since they occupy the same place in their respective buttons.
  //
  switch (icon)
  {
    case "info":
      // Keep the dot filled in. At 16 pixels there isn't really enough
      // room to draw it as a stroked circle of this radius.
      //
      return (
        <svg className="small-icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" />
          <path d="M8 7.2v3.6" />
          <circle className="fill" cx="8" cy="5" r="0.9" />
        </svg>
      );

    case "warning":
      // Use a different outline from the information icon so that the
      // two kinds of notes remain distinguishable without their colour.
      //
      return (
        <svg className="small-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 2.2L14.3 13.2H1.7z" />
          <path d="M8 6.4v3.2" />
          <circle className="fill" cx="8" cy="11.4" r="0.85" />
        </svg>
      );

    case "error":
      // Use the same outline as for the information icon but with the
      // exclamation mark we use in the heading of the failure pages.
      // The icon takes its colour from the accompanying text so that
      // the two can be styled together.
      //
      return (
        <svg className="small-icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" />
          <path d="M8 4.8v3.6" />
          <circle className="fill" cx="8" cy="11" r="0.9" />
        </svg>
      );

    case "close":
      // Note that the 12 by 12 view box describes the drawing and has
      // nothing to do with how large an area the user can click on. The
      // enclosing button takes care of that.
      //
      return (
        <svg className="close-icon" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 2l8 8M10 2l-8 8" />
        </svg>
      );

    case "back":
      // The path is the horizontal reflection of the one used for the
      // forward direction below. Both directions use the same coordinate
      // grid so that we can substitute one for the other without
      // affecting the layout of a button.
      //
      return (
        <svg className="arrow-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M10 3L5 8l5 5" />
        </svg>
      );

    case "next":
    case "chevron":
      // The forward arrow of a button and the chevron that indicates
      // there is something beyond a row happen to have exactly the
      // same geometry.
      //
      // We still distinguish the two at the interface level since their
      // appearance in the respective controls is governed by different
      // stylesheet rules. This way we can adjust the size of a chevron
      // without affecting the forward arrows in the buttons.
      //
      return (
        <svg className={icon === "next" ? "arrow-icon" : "chevron-icon"}
          viewBox="0 0 16 16"
          aria-hidden="true">
          <path d="M6 3l5 5-5 5" />
        </svg>
      );

    case "eye":
    case "eye_off":
      // Both variants have the same outline and pupil. The off variant
      // simply adds a diagonal across the drawing. Keeping the common
      // part here means that the position and proportions of the eye
      // stay the same when the user toggles the visibility of a
      // password.
      //
      // Note that this function knows nothing about the visibility of
      // the password itself. In particular, whether the icon describes
      // the current state of the field or the action performed by the
      // button is for the caller to decide. The accessible name of the
      // button should describe the action.
      //
      return (
        <svg className="eye-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d={eye_path} />
          <circle cx="10" cy="10" r="2.5" />
          {icon === "eye_off" && <path d="M3.5 3.5l13 13" />}
        </svg>
      );

    case "qr":
      // Draw something resembling a QR code on the smaller coordinate
      // grid used for icons in the form controls.
      //
      // At this size we can probably get away with drawing the three
      // characteristic position markers and filling in some of the space
      // in the remaining corner. Trying to reproduce the rest of the
      // structure of a QR code here would result in fairly fine detail
      // which we would have difficulty preserving at the rendered size.
      //
      // Note that there is no actual information encoded in this drawing.
      // The QR code displayed during authentication is generated separately
      // from the challenge received from Steam.
      //
      return (
        <svg className="small-icon" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="1.75" y="1.75" width="5" height="5" rx="1" />
          <rect x="9.25" y="1.75" width="5" height="5" rx="1" />
          <rect x="1.75" y="9.25" width="5" height="5" rx="1" />
          <path d="M9.5 9.5h2v2M14 9.5v1M9.5 14h4.5v-1.5" />
        </svg>
      );

    case "person":
      // We currently use this for the alternative to signing in with a QR
      // code. The accompanying text describes the actual authentication
      // method so there is no need to try to convey the distinction here
      // between entering one's account name and signing in by some other
      // means.
      //
      // Keep the drawing on the same coordinate grid as the QR icon above
      // since the two may appear in place of one another depending on which
      // sign-in page we are displaying.
      //
      return (
        <svg className="small-icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="5.5" r="2.75" />
          <path d="M3 14c.5-3 2.5-4.75 5-4.75S12.5 11 13 14" />
        </svg>
      );

    case "row_updates":
      // Reuse the drawing from the head icon, retaining its original
      // coordinate system. SVG will scale it to whatever size is
      // specified for a row icon in the stylesheet.
      //
      // The stroke needs some special treatment here since a stroke
      // that looks reasonable at 64 pixels can end up rather faint
      // when the entire drawing is scaled down to the size of a row
      // icon. Hence the thick class.
      //
      // @@ If we find ourselves having to compensate for much more
      //    than the stroke width, it will probably make sense to draw
      //    a separate version on the smaller coordinate grid.
      //
      return (
        <svg className="row-icon" viewBox="0 0 64 64" aria-hidden="true">
          <path className="thick"
            d={arrows_path} />
        </svg>
      );

    case "row_shortcuts":
      // The shortcut row uses the familiar external link symbol. Its
      // path was drawn for the smaller coordinate grid in the first
      // place, so there is no special provision for scaling down a
      // larger drawing as there is with the update icon.
      //
      return (
        <svg className="row-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d={link_path} />
        </svg>
      );
  }
}

// The spinner used to indicate that the board is waiting for something.
//
// The drawing consists of a stationary track with an arc moving along
// its circumference. The stylesheet takes care of producing the arc
// from a circle and animating it.
//
// Note that the spinner is an indeterminate activity indicator. It
// doesn't know how much of the operation has been completed, nor does
// it have any connection to the lifetime of the operation. The board
// decides when to display it according to the state it is presenting.
//
export function
Spinner ({size}: {readonly size: "small" | "normal"}): ReactNode
{
  // Both sizes use exactly the same drawing. The size class determines
  // the displayed dimensions, leaving the geometry of the spinner
  // unchanged.
  //
  // The two circles must have the same centre and radius so that the
  // moving arc follows the stationary track. We draw the track first
  // since the arc is supposed to appear on top of it.
  //
  // Note that there is no animation logic in the component itself.
  // Once rendered, the SVG contains everything the stylesheet needs to
  // animate it without involving React. We only need to render the
  // component again if its size changes, for example.
  //
  // As with the other icons, the spinner is hidden from assistive
  // technology. The board should provide a textual indication of what
  // it is waiting for.
  //
  return (
    <svg className={`spinner ${size}`} viewBox="0 0 50 50" aria-hidden="true">
      <circle className="spin-track" cx="25" cy="25" r="20" />
      <circle className="spin-arc" cx="25" cy="25" r="20" />
    </svg>
  );
}

// The chevron at the end of a field that opens a list.
//
export function
ChevronDownIcon (): ReactNode
{
  // Draw the chevron pointing down, which is how we want it to appear
  // when the list is closed. The stylesheet turns it over when the
  // field is expanded (see the chevron class). This way the same SVG
  // stays in place for the duration of the transition.
  //
  // Note that we use currentColor for the stroke so that the chevron
  // follows the colour of the field it belongs to.
  //
  return (
    <svg className="chevron"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true">
      <path d="M4 6l4 4 4-4"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none" />
    </svg>
  );
}

// The check mark shown next to the currently selected option in a list.
//
export function
CheckIcon (): ReactNode
{
  // Use the same dimensions as for the chevron above. Here we make
  // the stroke a little thicker since the mark needs to be readily
  // discernible next to the text of the option.
  //
  // The mark is purely visual as far as the option's selected state
  // is concerned. It is up to the code presenting the option to
  // convey that state to assistive technology.
  //
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 8.5l3.2 3L13 4.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none" />
    </svg>
  );
}
