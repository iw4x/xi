import gsap from "gsap";

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  CheckIcon,
  ChevronDownIcon,
  ChoiceIcon,
  SmallIcon,
} from "./icons";

import {
  Alternative,
  Head,
  Note,
  Page,
  format_size,
  menu_name,
} from "./parts";

import {
  motion_of_system,
  reduced_motion,
} from "./stage";

import type {
  ClipboardEvent,
  FocusEvent,
  KeyboardEvent,
  ReactNode,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  choice_icon,
} from "./icons";

import type {
  channel,
  drive_id,
} from "../shared/intent";

import type {
  drive,
  shortcut_choice,
  sign_in_failure,
  steam_installation,
  view,
} from "../shared/view";

// The forms that take the user through the initial installation.
//
// The main process supplies the initial values of a form and from then on
// the form keeps whatever the user enters until they decide to proceed.
// In particular, there is no need for the main process to know what the
// user is doing with a partially filled-in form.
//
// Note that the stage keys the page by the presentation generation. So
// if the main process needs to ask the user for something again, it can
// present another generation of the same view and get a newly initialized
// form. Quite a bit of the code below relies on this arrangement (see the
// password and Steam Guard code in particular).
//
// Once the form is submitted, it is up to the main process to decide what
// happens next. From the renderer's point of view, sending the intent is
// where the responsibility of the form ends.
//
export type view_of<k extends view["kind"]> = Extract<view, {kind: k}>;

// The state of the sign-in form that we want to retain independently
// of the form itself.
//
// Consider the user filling in the sign-in form, going back to the
// welcome page to read something there, and then proceeding to the
// sign-in page again. By that point the original instance of the
// form will have been destroyed and we would lose whatever the user
// had entered if we kept the fields as part of the form's state.
//
// So we keep an instance of this in the renderer's root (see index.tsx),
// where it lives for as long as the window does, and let each instance
// of the form pick up where the previous one left off.
//
// Note that we retain the password here as well. For the purposes of
// going back and forth between pages, the password remains in the
// renderer's memory and is never saved to disk. Once the user actually
// submits the form, we clear the retained password. If the sign-in
// fails and we present the form again, the user will have to enter
// the password afresh.
//
export interface sign_in_fields
{
  account:  string;
  password: string;
}

export const SignInFields = createContext<sign_in_fields | null> (null);

interface props<k extends view["kind"]>
{
  readonly v:    view_of<k>;
  readonly send: send;
}

export function
Welcome ({send}: props<"welcome">): ReactNode
{
  // There is nothing for us to keep track of on this page. The user is
  // essentially deciding whether to enter the installation procedure.
  //
  // Note that by the time the user gets to the sign-in form they should
  // already know why we are asking them to sign in to Steam.
  //
  // The "Not now" action goes through the usual close procedure. It is
  // up to the main process to decide whether it can close immediately.
  //
  return (
    <Page send={send}>
      <Head icon="wordmark"
        title="Let's get your game ready"
        lead="Xi will install Modern Warfare 2 and IW4x for you." />

      <Note kind="info">
        You'll need Modern Warfare 2 in your Steam library.
      </Note>

      <div className="actions">
        <button type="button"
          className="pill"
          onClick={() => {send ({kind: "request_close"});}}>
          Not now
        </button>

        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "begin"});}}>
          Continue
        </button>
      </div>
    </Page>
  );
}

// Return the text to show above the sign-in form if the previous attempt
// failed. We get the interpretation of the failure from the main process
// and only have to decide how to explain it to the user here.
//
function
sign_in_text (f: sign_in_failure): string
{
  // In each of the cases we recognize, we can say something reasonably
  // useful about what happened. For example, there is little point in
  // having the user re-enter their password if Steam is currently
  // limiting sign-in attempts.
  //
  // For a failure that we don't know how to explain, the caller will
  // display the failure code along with the message.
  //
  switch (f.reason)
  {
    case "credentials":
      return "Steam didn't accept that account name and password.";
    case "attempts":
      return "Steam is limiting sign-ins for now. Try again later.";
    case "network":
      return "Xi couldn't reach Steam. Check your internet connection.";
    case "expired":
      return "The QR code ran out before your phone scanned it.";
    case "declined":
      return "The sign-in was denied in the Steam app.";
    case "other":
      return "Something went wrong signing in.";
  }
}

export function
SignIn ({v, send}: props<"sign_in">): ReactNode
{
  // We may be coming back here from the welcome page, in which case
  // pick up whatever the user had entered before going back (see
  // sign_in_fields).
  //
  // The other way we can get a new instance of this page is following
  // an unsuccessful attempt to sign in. In this case the main process
  // supplies the account name in the view. Use that in preference to
  // whatever we have retained locally since it is the account for
  // which we are reporting the failure.
  //
  // Note that there is no provision for supplying a password in the
  // view. We clear the retained password when submitting the form,
  // so in the case of a failed attempt the password field will start
  // out empty.
  //
  // In either case, start with the password concealed. The user may
  // have chosen to reveal it before leaving the page, but we shouldn't
  // assume they expect it to be visible when we present the form again.
  //
  const kept = useContext (SignInFields);

  const [account, set_account]   = useState (v.account ??
                                             kept?.account ??
                                             "");
  const [password, set_password] = useState (kept?.password ?? "");
  const [shown, set_shown]       = useState (false);

  // Put the focus in the account name field when we present the page so
  // that the user can start typing without having to select the field
  // first.
  //
  // Note that we can't achieve this with autoFocus. React would attempt
  // to focus the field as part of mounting it, at which point the page
  // is still inert (see stage.tsx). The attempt to focus the field would
  // have no effect and React wouldn't try again once the page is no
  // longer inert.
  //
  // So arrange to focus the field in an effect. By the time this effect
  // runs, the stage's layout effect will have made the page interactive
  // and the field can receive the focus.
  //
  const name = useRef<HTMLInputElement> (null);

  useEffect (() => {name.current?.focus ();}, []);

  // All we can reasonably check here is that the user has entered
  // something in both fields. Steam will tell us if the credentials are
  // acceptable.
  //
  // Note that we pass the strings on as entered. We don't, for example,
  // know whether whitespace in the password is intentional.
  //
  const filled = account !== "" && password !== "";

  // If Steam rejected the credentials, mark the password field as
  // invalid. Note that we clear the password on a failed sign-in
  // attempt, so we can use the fact that the field is still empty
  // to tell whether the user has started entering a new password.
  //
  const f       = v.previous_failure;
  const invalid = f !== null && f.reason === "credentials" && password === "";

  // The Next button belongs to Page and is associated with the form by
  // its id. This arrangement gives us the usual form submission
  // semantics, including submission with Enter, with the actual sending
  // of the intent confined to the form's submit handler.
  //
  // If we got here following a failed attempt, leave the form available
  // and show the reason under the password field. For the catch-all
  // failure we show the code too, since this may be the only useful
  // information the user can give us if they report the problem.
  //
  return (
    <Page send={send}
      layout="form"
      width={400}
      back
      next={{form: "sign-in", disabled: !filled}}
      bottom={
        <Alternative icon="qr"
          label="Sign in with a QR code"
          press={() => {send ({kind: "sign_in_qr"});}} />
      }>
      <Head icon="person"
        title="Sign in to Steam"
        lead="Use the Steam account that has Modern Warfare 2." />

      <form id="sign-in"
        className="fields"
        onSubmit={(e) =>
        {
          // We use the form's submission event to send the intent. The
          // document itself must stay where it is.
          //
          e.preventDefault ();

          // Check that both fields have been filled in here as well. The
          // disabled state of the Next button only governs submission via
          // that button, whereas we want this to hold regardless of how
          // we ended up in the submit handler.
          //
          // Note that we clear the password in the retained fields but
          // leave the form itself alone. The main process will present
          // another view in response to the intent, at which point this
          // instance of the form will go away. There is little point in
          // having the user see the password field go empty in the meantime.
          //
          // Clearing the retained password here means that if we come back
          // to this page following an unsuccessful attempt, the new instance
          // of the form will have an empty password field.
          //
          if (filled)
          {
            if (kept !== null)
              kept.password = "";

            send ({kind: "sign_in", account, password});
          }
        }}>

        <label className="field">
          Account name
          <input type="text"
            ref={name}
            autoComplete="username"
            value={account}
            onChange={(e) =>
            {
              // Keep the account name as the user types it. If the user
              // goes back to the welcome page without submitting the form,
              // we should still be able to restore what they had entered
              // when they come forward again.
              //
              set_account (e.target.value);

              if (kept !== null)
                kept.account = e.target.value;
            }} />
        </label>

        <div className="field">
          <label htmlFor="xi-password">Password</label>
          <div className="with-button">
            <input id="xi-password"
              type={shown ? "text" : "password"}
              className={invalid ? "invalid" : undefined}
              autoComplete="current-password"
              aria-invalid={invalid}
              aria-describedby={f === null ? undefined : "xi-sign-in-failure"}
              value={password}
              onChange={(e) =>
              {
                // As with the account name, keep the password as the user types
                // it so that going back to the welcome page doesn't lose what
                // they have entered. Note that we clear the retained password
                // when submitting the form (see above), so it won't carry over
                // to the next sign-in attempt.
                //
                set_password (e.target.value);

                if (kept !== null)
                  kept.password = e.target.value;
              }} />

            <button type="button"
              className="eye"
              aria-label={shown ? "Hide password" : "Show password"}
              onClick={() => {set_shown (!shown);}}>
              <SmallIcon icon={shown ? "eye_off" : "eye"} />
            </button>
          </div>

          {f !== null &&
            <p id="xi-sign-in-failure" className="field-error" role="alert">
              <SmallIcon icon="error" />
              <span>
                {sign_in_text (f)}
                {f.reason === "other" &&
                  <>
                    {" "}
                    <span className="code">
                      Error code <b className="selectable">{f.failure.code}</b>
                    </span>
                  </>}
              </span>
            </p>}
        </div>
      </form>
    </Page>
  );
}

// The length of a Steam Guard code. For now we assume it is the same
// regardless of how Steam supplies the code.
//
const code_length = 5;

// Extract the characters that we can put into the Steam Guard code
// fields, in the form in which we intend to send them to Steam.
//
function
code_characters (s: string): string[]
{
  // The argument may be the contents of the clipboard and, as a result,
  // may contain something besides the code itself (a trailing newline,
  // for example).
  //
  // For our purposes it is sufficient to retain the ASCII letters and
  // digits, converting the letters to upper case. We leave checking
  // whether a particular character is actually used in Steam Guard
  // codes to Steam.
  //
  // Note that this is only a character filter. We make no attempt to
  // locate a code within a larger piece of text that happens to contain
  // one.
  //
  const t = s.toUpperCase ().replace (/[^0-9A-Z]/g, "");

  // Represent the result in the same form in which the page keeps the
  // code, with one character per array element. The caller will decide
  // how many of these characters it has room for.
  //
  const r: string[] = [];

  for (let i = 0; i < t.length; i++)
    r.push (t.charAt (i));

  return r;
}

export function
SteamGuard ({v, send}: props<"steam_guard">): ReactNode
{
  // Present the code as a row of individual input fields with a fair
  // amount of the editing behaviour implemented here. In particular,
  // typing a character should take us to the next field and pasting a
  // code should fill as many fields as there is room for.
  //
  // We keep one array element for each position in the code, including
  // the positions that have yet to be filled in. This is useful when,
  // for example, the user wants to go back and change a character in the
  // middle of a code they have already entered.
  //
  // As with the password, we get an empty code whenever the main process
  // presents a new generation of this view. This includes the case where
  // Steam rejected the code and we are being asked for another one.
  //
  const [chars, set_chars] = useState<readonly string[]> (
    Array.from ({length: code_length}, () => ""));

  // Keep the DOM elements separately from the contents of the fields.
  // The only thing we need the elements themselves for is moving the
  // focus in response to the user's editing actions.
  //
  // Changing one of these references need not cause a render. The ref
  // callbacks below arrange for the array to follow the lifetime of
  // the corresponding input elements.
  //
  const boxes = useRef<(HTMLInputElement | null)[]> ([]);

  // Since each element is either empty or contains exactly one ASCII
  // character, the length of the joined string tells us whether every
  // position has been filled in.
  //
  // In particular, a hole in the middle of the array makes the form
  // incomplete even if the last field contains a character.
  //
  const code   = chars.join ("");
  const filled = code.length === code_length;

  const focus = (i: number): void =>
  {
    // Most callers will want to move to the field following the one
    // they have just filled in. After entering the last character this
    // would take us one past the end, so keep the focus on the last
    // field in this case.
    //
    // The reference may be absent if the element is no longer mounted.
    // There is nothing for us to do about the focus in that case.
    //
    boxes.current[Math.min (i, code_length - 1)]?.focus ();
  };

  // Enter one or more characters starting at the specified position.
  // Both typing and pasting can be expressed in terms of this operation.
  //
  const put = (i: number, s: string): void =>
  {
    const cs = code_characters (s);

    // Bail out if there is nothing we can put into the fields. In
    // particular, don't advance the focus when the user types a space
    // or pastes something that contains no usable characters.
    //
    if (cs.length === 0)
      return;

    // Start with the current contents and overwrite as many positions
    // as we have characters for.
    //
    // For example, if the user pastes two characters into the second
    // field of an already filled-in code, then we want to replace just
    // the second and third characters. The rest of the code should stay
    // as it was.
    //
    // Note that we must make a copy here. The current array is part of
    // the React state and we want React to see the change when we
    // replace it with the new one.
    //
    const next = [...chars];

    // There may be more characters in the argument than we have fields
    // left. This is quite easy to do by pasting a complete code into a
    // field somewhere in the middle.
    //
    // For now we fill what we can from the position the user chose and
    // discard the excess.
    //
    // @@ Would it make more sense to treat pasting a complete code as
    //    replacing the entire code regardless of which field happens
    //    to have the focus?
    //
    for (let k = 0; k < cs.length && i + k < code_length; k++)
      next[i + k] = cs[k] ?? "";

    // Publish the new contents in one go and move the focus past the
    // characters we have just entered. If there is no field at that
    // position, focus() will keep us on the last one.
    //
    // Note that we can move the focus here without waiting for React to
    // render the new contents since the input elements themselves stay
    // in place.
    //
    set_chars (next);
    focus (i + cs.length);
  };

  const on_key = (i: number, e: KeyboardEvent<HTMLInputElement>): void =>
  {
    // Backspace needs special treatment if we want editing the code to
    // feel somewhat like editing a single input field.
    //
    // In particular, once the user types a character we immediately
    // move them to the next field. Pressing Backspace at that point
    // should take them back to the character they have just entered
    // and erase it.
    //
    // Leave the rest of the keyboard handling to the input element.
    //
    if (e.key !== "Backspace")
      return;

    // We are going to perform the deletion ourselves. Suppress the
    // native editing operation so that it doesn't try to change the
    // contents of the field independently of what we do here.
    //
    e.preventDefault ();

    const next = [...chars];

    // If there is a character in the current field, erase it and leave
    // the focus there. Otherwise, erase the preceding character and
    // move back to its field, provided there is one.
    //
    // At the first field there is nowhere further to go.
    //
    const at = next[i] === "" && i > 0 ? i - 1 : i;

    next[at] = "";

    // Keep the positions of the remaining characters intact. The user
    // can now type a replacement without having to re-enter everything
    // following the character they have erased.
    //
    set_chars (next);
    focus (at);

    // @@ Do we want to handle Delete and moving between fields with the
    //    arrow keys here as well? Currently these have their usual
    //    meaning within an individual input element.
    //
  };

  const on_paste = (i: number, e: ClipboardEvent<HTMLInputElement>): void =>
  {
    // Each input has a maximum length of one character, so letting the
    // input handle the paste would lose most of the code before we get
    // a chance to distribute it among the remaining fields.
    //
    // Intercept the paste and give put() the original clipboard text.
    // This way pasting a code into the first field can fill the entire
    // form in one operation.
    //
    e.preventDefault ();
    put (i, e.clipboardData.getData ("text"));
  };

  // We get the method by which Steam expects the user to obtain the
  // code in the view. For an email challenge Steam may have supplied
  // the email domain, which is a useful hint if the user has several
  // email accounts and is wondering where to look for the message.
  //
  // We can still give the user a reasonable instruction if the domain
  // is unavailable.
  //
  const lead = v.method === "device"
    ? "Enter the code from the Steam Mobile App."
    : v.domain === null
      ? "Enter the code Steam sent to your email."
      : `Enter the code Steam sent to your email at ${v.domain}.`;

  // There is always the same number of fields and each field represents
  // a fixed position in the code. It is consequently safe to use the
  // position as the React key here. In fact, we want the input element
  // at that position to survive changes to its character since focus
  // may already have been moved to it by put().
  //
  // We advertise the first field as accepting a one-time code in case
  // the surrounding environment knows how to supply one.
  //
  // @@ Check how Chromium's one-time-code completion interacts with
  //    maxLength on the first field. An ordinary paste is handled
  //    explicitly above, but completion may follow a different path.
  //
  // @@ Clearing a field via an input event (as opposed to Backspace)
  //    currently ends up passing an empty string to put(), which
  //    ignores it. We may need to accommodate this for input methods
  //    that don't produce the usual keyboard events.
  //
  return (
    <Page send={send}
      layout="form"
      width={400}
      back
      next={{form: "steam-guard", disabled: !filled}}>
      <Head icon="shield" title="Steam Guard" lead={lead} />

      {v.wrong_code &&
        <div className="alert" role="alert">
          <Note kind="warning">That code didn't work. Try again.</Note>
        </div>}

      <form id="steam-guard"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          // Getting a character into the last field doesn't submit the
          // code. The user may still want to correct something before
          // proceeding.
          //
          // Check for completeness again here and send the code as a
          // single string. The individual fields are purely a detail of
          // how we let the user enter it.
          //
          if (filled)
            send ({kind: "submit_code", code});
        }}>

        <div className="code-boxes" role="group" aria-label="Steam Guard code">
          {chars.map ((c, i) =>
            <input key={i}
              ref={(e) => {boxes.current[i] = e;}}
              aria-label={`Character ${String (i + 1)}`}
              autoComplete={i === 0 ? "one-time-code" : "off"}
              maxLength={1}
              value={c}
              onKeyDown={(e) => {on_key (i, e);}}
              onPaste={(e) => {on_paste (i, e);}}
              onChange={(e) => {put (i, e.target.value);}} />)}
        </div>
      </form>
    </Page>
  );
}

export function
NoGame ({v, send}: props<"no_game">): ReactNode
{
  // By the time we get here the user has successfully signed in, but
  // the main process has determined that the account cannot be used
  // to install the game.
  //
  // Include the account name in the explanation since the user may
  // have signed in with the wrong account without realizing it.
  //
  // There is nothing to retry on this page. To proceed the user needs
  // to go through sign-in again, which the main process arranges in
  // response to go_back (including dealing with the current session).
  //
  return (
    <Page send={send} width={480}>
      <Head icon="error"
        title="Modern Warfare 2 isn't in this library"
        lead={`The Steam account ${v.account} doesn't have Modern ` +
              "Warfare 2. If you have another account, sign in with that " +
              "one."} />

      <div className="actions">
        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "go_back"});}}>
          Use another account
        </button>
      </div>
    </Page>
  );
}

// An entry in a set of mutually exclusive choices. Each entry has an
// identity supplied by the caller which stays the same regardless of
// how we present the entry to the user.
//
// A disabled entry remains in the set so that the user can see why a
// particular choice is unavailable (a drive without sufficient free
// space, for example).
//
export interface card
{
  readonly id:        string;
  readonly icon:      choice_icon;
  readonly name:      string;
  readonly sub:       string;
  readonly badge:     string | null;
  readonly disabled?: boolean;
}

export function
Cards ({label,
        cards,
        selected,
        on_pick}: {readonly label:    string;
                   readonly cards:    readonly card[];
                   readonly selected: string | null;
                   readonly on_pick:  (id: string) => void}): ReactNode
{
  // The caller owns the selection. All we do here is present the set
  // of choices in its current state and tell the caller which entry
  // the user would like to select.
  //
  // Use actual radio inputs and make the entire card their label.
  // This gives us the usual keyboard interaction of a radio group
  // and lets the user click anywhere on a card to select it.
  //
  // Note that the selected appearance of the card and the checked
  // state of its input are both derived from the same id. There is
  // no separate selection state for the styled part of the card to
  // get out of step with.
  //
  // We use the label as the radio group's name. This works for the
  // current uses of Cards where each group has its own label.
  //
  // @@ If we end up using several instances with the same label in
  //    one form, then we will need to arrange for a separate radio
  //    group name for each instance (useId(), perhaps).
  //
  return (
    <div className="cards" role="radiogroup" aria-label={label}>
      {cards.map ((c) =>
        <label key={c.id}
          className={[
            "card",
            c.id === selected ? "selected" : "",
            c.disabled === true ? "disabled" : "",
          ].join (" ").trim ()}>
          <input type="radio"
            name={label}
            checked={c.id === selected}
            disabled={c.disabled === true}
            onChange={() => {on_pick (c.id);}} />

          <ChoiceIcon icon={c.icon} />

          <span className="text">
            <span className="name">{c.name}</span>
            <span className="sub">{c.sub}</span>
          </span>

          {c.badge !== null && <span className="badge">{c.badge}</span>}
        </label>)}
    </div>
  );
}

// The release channels in the order in which we want to present them
// to the user. Keep the description of a channel here so that choosing
// one during installation and changing it later can use the same set
// of cards.
//
// Note that we retain the channel type for the id even though Cards
// itself only deals in strings.
//
export const channel_cards: readonly (card & {readonly id: channel})[] = [
  {id:    "stable",
   icon:  "stable",
   name:  "Stable",
   sub:   "Tested releases.",
   badge: "Recommended"},

  {id:    "nightly",
   icon:  "nightly",
   name:  "Nightly",
   sub:   "Prereleases, ahead of Stable.",
   badge: null},

  {id:    "devel",
   icon:  "devel",
   name:  "Devel",
   sub:   "Every change as it lands. Expect bugs.",
   badge: null},
];

// Recover the channel type from an id supplied by Cards.
//
export function
channel_of (id: string): channel
{
  // Since Cards is shared with other kinds of choices, its callback
  // gives us a string. Look the id up in the set of cards from which
  // it should have originated to recover the more restricted type.
  //
  // In practice the lookup should always succeed since the caller
  // will have passed channel_cards to Cards.
  //
  // @@ An unknown id probably indicates a programming error here.
  //    Should we diagnose it as such instead of quietly selecting
  //    Stable? We could potentially do away with this function by
  //    making Cards generic in the type of its id.
  //
  return channel_cards.find ((c) => c.id === id)?.id ?? "stable";
}

export function
Channel ({v, send}: props<"channel">): ReactNode
{
  // There may already be a selection if the user has gone through
  // this page and subsequently come back to it. Start with whatever
  // the main process has supplied in this case.
  //
  // For the initial visit preselect Stable, which is what we recommend
  // to someone who has no particular reason to choose another channel.
  //
  // We always have a valid selection on this page, including before
  // the user interacts with any of the cards, so Next can be enabled
  // from the start.
  //
  const [selected, set_selected] = useState<channel> (v.selected ?? "stable");

  return (
    <Page send={send}
      layout="form"
      width={400}
      back
      next={{form: "channel", disabled: false}}>
      <Head icon="updates"
        title="Choose your updates"
        lead="Stable suits most players. The others update sooner." />

      <form id="channel"
        className="stretch"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          // Selecting a card only changes the pending choice in the
          // form. It is at this point that the main process gets the
          // channel and can start resolving the content to install.
          //
          send ({kind: "choose_channel", channel: selected});
        }}>

        <Cards label="Release channel"
          cards={channel_cards}
          selected={selected}
          on_pick={(id) => {set_selected (channel_of (id));}} />
      </form>
    </Page>
  );
}

export function
Location ({v, send}: props<"location">): ReactNode
{
  // If we got here by going back from one of the subsequent pages, then
  // presumably the user is still interested in the drive they picked the
  // first time around. Otherwise, start with the drive recommended by the
  // main process so that in the common case the user can simply click Next.
  //
  // Note that what we keep here is the identity of the drive. We will look
  // up the corresponding drive in the current presentation below since what
  // we know about a drive can change during the lifetime of this page.
  //
  const [chosen, set_chosen] = useState<drive_id | null> (v.selected ??
                                                         v.recommended);

  // There are two somewhat different points at which we could consider the
  // list closed. From the user's point of view it is closed as soon as we
  // start closing it (and any further interaction should be with the field).
  // From the rendering point of view we still need the list for the duration
  // of the closing animation.
  //
  // So keep it in the DOM for as long as listed is true and use open to
  // decide whether the user can interact with it. The animation's completion
  // handler will take care of setting listed to false.
  //
  const [open, set_open]     = useState (false);
  const [listed, set_listed] = useState (false);

  // The active drive is the one the user is currently looking at in the
  // open list. Think of opening the list and moving down a couple of entries
  // with the arrow keys before deciding to go back to the original choice
  // by pressing Escape. During all this chosen should remain unchanged.
  //
  const [active, set_active] = useState (0);

  const list_id = useId ();
  const field   = useRef<HTMLButtonElement> (null);
  const list    = useRef<HTMLUListElement> (null);

  // Resolve the selected drive against the current presentation. It is
  // conceivable that a drive we were able to install on the first time
  // around no longer has enough space by the time we get back here.
  // In this case we would like to show the user what they picked and let
  // them see why they can no longer proceed with it.
  //
  // Note that the main process has already established whether there is
  // enough space on each drive. We should use its answer here since any
  // change to what constitutes enough space would otherwise have to be
  // reflected in the renderer as well.
  //
  const current = v.drives.find ((d) => d.id === chosen) ?? null;
  const ok      = current !== null && current.enough;

  // Once the list is in the DOM, move the focus from the field to the list.
  // The list itself remains focused for the duration of the interaction,
  // with the active entry communicated via aria-activedescendant (see below).
  // This way we can handle all the keyboard interaction in one place.
  //
  useEffect (() =>
  {
    if (open)
      list.current?.focus ();
  }, [open]);

  // Normally there will be sufficiently few drives that the entire list
  // fits in the available space. If it doesn't, we need to make sure the
  // entry the user has moved to with the keyboard is actually visible.
  //
  // We need to do this on opening the list as well since the entry we
  // start on may be somewhere near the end of the list.
  //
  useEffect (() =>
  {
    if (open)
      list.current?.children[active]?.scrollIntoView ({block: "nearest"});
  }, [open, active]);

  // Set up the animation in a layout effect so that we have a chance to
  // establish the initial appearance of the list before the browser
  // paints it. Otherwise we could briefly see the list in its fully open
  // state before the opening animation starts.
  //
  useLayoutEffect (() =>
  {
    const l = list.current;

    if (l === null)
      return;

    // If the user has asked the system for reduced motion, then keep the
    // list in its final position throughout the animation. We can still
    // give some indication of it appearing/disappearing by changing its
    // opacity.
    //
    const still = motion_of_system () === reduced_motion;

    if (!open)
    {
      // At this point the list is already considered closed as far as
      // interaction with it is concerned (see inert below). All that is
      // left to do here is get it off the screen and then arrange for
      // React to remove it from the DOM.
      //
      // Note that closing the list is often followed immediately by
      // another action (for example, clicking Next after picking a
      // drive), so make this animation somewhat shorter than the opening
      // one.
      //
      gsap.to (l, {
        opacity:         0,
        y:               still ? 0 : -8,
        scaleY:          still ? 1 : 0.96,
        transformOrigin: "top center",
        duration:        0.12,
        ease:            "power1.in",
        overwrite:       true,
        onComplete:      () => {set_listed (false);},
      });
    }
    else
    {
      // Have the list appear from just above its final position with
      // its upper edge serving as the origin of the transformation.
      // The idea here is to make it appear as if the list extends out
      // of the field that opened it.
      //
      // Once we are done, give the stylesheet control over the
      // properties we have been animating. GSAP would otherwise leave
      // them specified inline on the element for the rest of its
      // lifetime.
      //
      // @@ If the user opens the list again before it has finished
      //    closing, we start over from the initial appearance specified
      //    here. Would probably look better if we continued from where
      //    the closing animation got to.
      //
      gsap.fromTo (l,
                   {opacity: 0, y: still ? 0 : -8, scaleY: still ? 1 : 0.96},
                   {opacity:         1,
                    y:               0,
                    scaleY:          1,
                    transformOrigin: "top center",
                    duration:        0.2,
                    ease:            "power2.out",
                    overwrite:       true,
                    clearProps:      "opacity,transform"});

      // Start bringing in the entries a little after we have started
      // opening the list itself. With the entries appearing in quick
      // succession there should already be some indication of what is
      // in the list by the time the list has reached its final size.
      //
      // @@ Should we get rid of the delay between the entries in the
      //    reduced motion case as well? For now they still appear one
      //    after the other, albeit without changing position.
      //
      gsap.fromTo (l.children,
                   {opacity: 0, y: still ? 0 : -4},
                   {opacity:    1,
                    y:          0,
                    duration:   0.2,
                    delay:      0.04,
                    stagger:    0.03,
                    ease:       "power2.out",
                    clearProps: "opacity,transform"});
    }

    // We may get here with the previous animation still in progress.
    // Consider the user closing the list and then opening it again
    // before the closing animation has completed. We certainly don't
    // want the completion handler of that animation to remove the list
    // just as we are opening it.
    //
    // So stop everything we started here before setting up another
    // animation. This will take care of the page going away altogether
    // as well.
    //
    return (): void =>
    {
      gsap.killTweensOf ([l, ...l.children]);
    };
  }, [open, listed]);

  const show = (): void =>
  {
    // Each time we open the list, start on the drive currently shown in
    // the field. The active entry from the previous time the list was
    // open is of no particular interest here (the user may have closed
    // the list without picking it).
    //
    const i = v.drives.findIndex ((d) => d.id === chosen);

    set_active (i === -1 ? 0 : i);
    set_open (true);
    set_listed (true);
  };

  const hide = (): void =>
  {
    set_open (false);

    // The focus is presumably still on the list at this point. Since
    // the list is about to become inert and eventually disappear, we
    // need to put the focus somewhere sensible. In particular, after
    // picking a drive with Enter, the user should be able to continue
    // from the field using the keyboard.
    //
    field.current?.focus ();
  };

  const pick = (i: number): void =>
  {
    const d = v.drives[i];

    // We allow the user to move over drives that don't have enough
    // space so that they can see how much space is available on them.
    // Such a drive can therefore quite legitimately be the active
    // entry when we get here.
    //
    // Since both clicking on an entry and pressing Enter end up here,
    // this seems like a good place to enforce that only a suitable
    // drive can become the selected one.
    //
    if (d === undefined || !d.enough)
      return;

    set_chosen (d.id);
    hide ();
  };

  // Handle the keyboard interaction with the open list. Moving around
  // the list only changes the active entry. We commit to a drive when
  // the user presses Enter or Space, which is equivalent to clicking
  // on the corresponding entry.
  //
  // For now we don't support looking up an entry by typing the first
  // few characters of its name. With the number of drives we expect
  // to be dealing with here this is probably of little use.
  //
  const list_key = (e: KeyboardEvent<HTMLUListElement>): void =>
  {
    const last = v.drives.length - 1;

    // Note that we stop at either end of the list. In particular, the
    // user can keep pressing Down without accidentally ending up back
    // at the first drive.
    //
    // @@ Handling Tab here amounts to dismissing the list and putting
    //    the focus back on the field. Would it make more sense to let
    //    Tab (and Shift-Tab) continue through the page as they normally
    //    would after dismissing the list?
    //
    switch (e.key)
    {
      case "ArrowDown": set_active (Math.min (active + 1, last)); break;
      case "ArrowUp":   set_active (Math.max (active - 1, 0)); break;
      case "Home":      set_active (0); break;
      case "End":       set_active (last); break;
      case "Enter":
      case " ":         pick (active); break;
      case "Escape":
      case "Tab":       hide (); break;
      default:          return;
    }

    // We have already acted on the key, so suppress whatever the
    // browser would normally do with it (for example, scrolling the
    // page on Space).
    //
    e.preventDefault ();
  };

  const field_key = (e: KeyboardEvent<HTMLButtonElement>): void =>
  {
    // The field is a button so opening the list with Enter or Space
    // is already taken care of by its click handler. Here we just
    // provide the additional means of opening it that one would
    // expect from a field of this kind.
    //
    if (e.key === "ArrowDown" || e.key === "ArrowUp")
    {
      e.preventDefault ();
      show ();
    }
  };

  const list_blur = (e: FocusEvent<HTMLUListElement>): void =>
  {
    const to = e.relatedTarget;

    // A click elsewhere on the page should dismiss the list without
    // interfering with whatever the user clicked on. This is why we
    // don't go through hide() here, which would move the focus back
    // to the field.
    //
    // The somewhat tricky case is clicking on the field itself while
    // the list is open. We can receive the blur before the field's
    // click handler runs. If we closed the list here, then by the time
    // we handled the click we could conclude that the list was closed
    // and proceed to open it again.
    //
    // So leave this particular case to the field's click handler.
    //
    if (to !== field.current && !e.currentTarget.contains (to))
      set_open (false);
  };

  // We need an id for each entry so that the list can refer to the
  // active one via aria-activedescendant. Since these references are
  // confined to this list, its id together with the entry's position
  // should suffice.
  //
  const option_id = (i: number): string => `${list_id}-${String (i)}`;

  // If the main process couldn't recommend a drive and there is no
  // previously selected drive, then presumably there is nowhere we
  // can install the game. There doesn't seem to be much point in
  // presenting an empty field in this case. Instead, use the space
  // occupied by the field to explain why the user can't proceed.
  //
  // @@ What if we got here with a previously selected drive that has
  //    since disappeared (for example, a removable drive)? There may
  //    still be other suitable drives, including the recommended one,
  //    in which case the message below would be misleading. Perhaps
  //    we should fall back to the recommendation in this case.
  //
  const picker = current === null
    ? (
      <p className="problem" role="alert">
        None of your drives has enough free space. Please free up some
        space and open Xi again.
      </p>
    )
    : (
      <button type="button"
        ref={field}
        className="picker-field"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={list_id}
        aria-label={`Drive: ${drive_name (current)}, ${free_text (current)}`}
        onClick={() =>
        {
          if (open)
            hide ();
          else
            show ();
        }}
        onKeyDown={field_key}>
        <ChoiceIcon icon="drive" />
        <span className="drive-text">
          <span className="drive-name">{drive_name (current)}</span>
          <span className="drive-free">{free_text (current)}</span>
        </span>
        {current.id === v.recommended &&
          <span className="badge">Recommended</span>}
        <ChevronDownIcon />
      </button>
    );

  return (
    <Page send={send}
      layout="form"
      width={400}
      back
      next={{form: "location", disabled: !ok}}>
      <Head icon="drive"
        title="Choose where to install"
        lead={`IW4x needs about ${format_size (v.required_size)} of free ` +
              "space."} />

      <form id="location"
        className="picker"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          // Check the choice here as well since the disabled state of
          // Next is a property of that particular means of submitting
          // the form.
          //
          // Up to this point we have been keeping the choice local to
          // the page. It is only once the user submits the form that
          // we tell the main process where they would like to install
          // the game.
          //
          if (current !== null && ok)
            send ({kind: "choose_location", drive: current.id});
        }}>
        {picker}

        {listed &&
          <ul ref={list}
            inert={!open}
            id={list_id}
            className="drives"
            role="listbox"
            aria-label="Drives"
            aria-activedescendant={option_id (active)}
            tabIndex={-1}
            onKeyDown={list_key}
            onBlur={list_blur}>
            {v.drives.map ((d, i) => (
              <li key={d.id}
                id={option_id (i)}
                className={i === active ? "drive active" : "drive"}
                role="option"
                aria-selected={d.id === chosen}
                aria-disabled={!d.enough}
                onMouseEnter={() => {set_active (i);}}
                onClick={() => {pick (i);}}>
                <span className="drive-text">
                  <span className="drive-name">{drive_name (d)}</span>
                  <span className="drive-free">{free_text (d)}</span>
                </span>
                {d.id === v.recommended &&
                  <span className="badge">Recommended</span>}
                <span className="drive-check" aria-hidden="true">
                  {d.id === chosen && <CheckIcon />}
                </span>
              </li>
            ))}
          </ul>}
      </form>
    </Page>
  );
}

// Return the name by which we refer to the drive in the UI.
//
function
drive_name (d: drive): string
{
  // A drive need not have a volume label. We still need some means by
  // which the user can identify it, so in this case use the mount point
  // (which on Windows will normally be the drive letter).
  //
  // @@ It is quite possible to have several drives with the same label.
  //    Perhaps we should show the mount point along with the label?
  //
  return d.label === "" ? d.mount : d.label;
}

// Return the text that accompanies the drive's name in the picker.
//
function
free_text (d: drive): string
{
  const f = `${format_size (d.free_size)} free`;

  // We show the free space even for a drive we can't install on. The
  // user may be interested in installing the game on that particular
  // drive and would presumably like to know how much more space they
  // need to free up (see the required size at the top of the page).
  //
  // In this case make it explicit why the drive cannot be picked.
  //
  return d.enough ? f : `${f} · Not enough space`;
}

// The places where we can add a shortcut, in the order in which we
// present them to the user.
//
// Each entry corresponds to a field in shortcut_choice. This lets us
// use the same description of a shortcut wherever we let the user
// choose which ones they want and wherever we need to say which ones
// have been chosen.
//
// We obtain the name through a function since the name of the
// application menu depends on the platform.
//
const places: readonly {readonly id:   keyof shortcut_choice;
                        readonly icon: choice_icon;
                        readonly name: () => string;
                        readonly sub:  string}[] = [
  {id:   "desktop",
   icon: "desktop",
   name: () => "Desktop",
   sub:  "A shortcut on your desktop."},

  {id:   "menu",
   icon: "menu",
   name: menu_name,
   sub:  "IW4x in the list of your apps."},

  {id:   "steam",
   icon: "steam",
   name: () => "Steam library",
   sub:  "Next to your games, once Steam restarts."},
];

// Return the names of the places enabled in the choice, in presentation
// order.
//
export function
place_names (c: shortcut_choice): string[]
{
  // Iterate over places so that the order of the names agrees with the
  // order in which the user sees the switches, regardless of how the
  // shortcut_choice object was constructed.
  //
  // Note that we take the choice at face value here. If the availability
  // of a particular kind of shortcut affects what the caller wants to
  // describe, the caller should account for it in the choice it passes
  // to us.
  //
  return places.filter ((p) => c[p.id]).map ((p) => p.name ());
}

// The switches for editing a shortcut choice. The choice itself belongs
// to the caller who may, depending on what stage of the installation we
// are at, prevent it from being edited altogether.
//
export function
Switches ({choice,
           set_choice,
           steam,
           disabled}: {readonly choice:     shortcut_choice;
                       readonly set_choice: (c: shortcut_choice) => void;
                       readonly steam:      steam_installation;
                       readonly disabled?:  boolean}): ReactNode
{
  // Enabling the Steam shortcut in the case of a Flatpak installation
  // has some implications beyond adding an entry to the Steam library.
  // We need to give Steam access to files it otherwise wouldn't be able
  // to see and make some concessions in how we run Xi from its sandbox.
  //
  // Keep the pending confirmation local to this component. As far as
  // the caller is concerned, the choice remains as it was until the user
  // has agreed to these changes.
  //
  const [asking, set_asking] = useState (false);

  // For the duration of the confirmation, replace the switches with an
  // explanation of what enabling the Steam shortcut entails. Once the
  // user has made their decision, we return to displaying the switches
  // with the resulting choice.
  //
  // Note that we are only obtaining the user's consent here. The actual
  // changes to Steam's permissions will be made when the caller acts on
  // the choice, at which point we will know where the game is installed.
  //
  if (asking)
  {
    return (
      <div className="switches consent"
        role="group"
        aria-label="Allow Steam to start IW4x">
        <p className="name">Allow Steam to start IW4x?</p>
        <p className="sub">
          Your Steam runs in a Flatpak, which keeps it away from your files.
          Xi will let Steam read and change Xi's folders and the game's
          folder, and Xi will run without Chromium's sandbox when Steam
          starts it.
        </p>

        <div className="dialog-actions">
          <button type="button"
            className="pill"
            onClick={() =>
            {
              // There is nothing to undo here since we haven't reported
              // any change to the choice yet. Simply go back to displaying
              // the switches.
              //
              set_asking (false);
            }}>
            Don't allow
          </button>

          <button type="button"
            className="pill primary"
            onClick={() =>
            {
              // We now have the user's consent to enable the Steam
              // shortcut. Report the new choice to the caller, preserving
              // whatever the user selected for the other shortcuts.
              //
              set_asking (false);
              set_choice ({...choice, steam: true});
            }}>
            Allow
          </button>
        </div>
      </div>
    );
  }

  // There is a little more to displaying the choice than reflecting
  // the boolean in each of its fields. In particular, whether the
  // Steam library is an available place for a shortcut depends on
  // whether we have a Steam installation to work with.
  //
  // Keep that switch visible when Steam is unavailable so that someone
  // looking for this option can see why they cannot use it.
  //
  // The disabled argument is for the caller that needs to temporarily
  // prevent changes to the choice. In that case we still want to show
  // the user what their current choice amounts to.
  //
  return (
    <div className="switches" role="list" aria-label="Shortcuts">
      {places.map ((p) =>
      {
        // There may be a choice for a Steam shortcut left over from
        // when Steam was available (for example, when editing a
        // previously saved choice after Steam has been uninstalled).
        //
        // In this case show the switch as off regardless of the value
        // in the choice. This only affects the presentation here. The
        // caller still owns the actual choice.
        //
        const no_steam = p.id === "steam" && steam === "none";
        const on       = choice[p.id] && !no_steam;
        const consent  = p.id === "steam" && steam === "flatpak" && !on;

        // Note that we represent the whole row as a button with switch
        // semantics. The visual toggle at the end is part of that
        // button and is hidden from assistive technology since the
        // button itself conveys the checked state.
        //
        // When a switch is operated, replace the corresponding field
        // in a copy of the choice. The remaining fields must retain
        // their values since each switch can be operated independently.
        //
        // For an enabled switch, on is necessarily the value of the
        // corresponding field in choice. So negating on gives us the
        // new value regardless of which kind of shortcut we are
        // dealing with.
        //
        // @@ There is some potential for confusion between the saved
        //    choice and the effective choice when Steam is unavailable.
        //    For now it is up to the caller to account for this when
        //    submitting the form (see Shortcuts below).
        //
        return (
          <div key={p.id} role="listitem">
            <button type="button"
              role="switch"
              aria-checked={on}
              aria-label={p.name ()}
              disabled={disabled === true || no_steam}
              onClick={() =>
              {
                if (consent)
                  set_asking (true);
                else
                  set_choice ({...choice, [p.id]: !on});
              }}>

              <ChoiceIcon icon={p.icon} />

              <span className="text">
                <span className="name">{p.name ()}</span>
                <span className="sub">
                  {no_steam ? "Steam isn't installed." : p.sub}
                </span>
              </span>

              <span className={on ? "toggle on" : "toggle"} aria-hidden="true">
                <span className="knob" />
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function
Shortcuts ({v, send}: props<"shortcuts">): ReactNode
{
  // The main process supplies the initial choice, which may be the
  // defaults on the first visit or a choice the user made on an
  // earlier visit to this page.
  //
  // As with the other forms, any subsequent changes stay here until
  // the user proceeds.
  //
  // Note that every combination is a valid choice on this page,
  // including no shortcuts at all. There is consequently no reason
  // to disable Next based on the contents of choice.
  //
  const [choice, set_choice] = useState (v.choice);

  return (
    <Page send={send}
      layout="form"
      width={400}
      back
      next={{form: "shortcuts", disabled: false}}>
      <Head icon="shortcuts"
        title="Add shortcuts"
        lead="Choose where you want to start IW4x." />

      <form id="shortcuts"
        className="stretch"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          // Account for the availability of Steam when constructing
          // the intent.
          //
          // Recall that Switches only presents the Steam switch as
          // off when Steam is unavailable. It doesn't change the
          // corresponding field in choice, which may still be true
          // if that was the value supplied to us initially.
          //
          // At this point we want to give the main process the choice
          // as it was presented to the user. In particular, we should
          // not ask for a Steam library shortcut if we have just told
          // the user that Steam isn't installed.
          //
          send ({kind:    "choose_shortcuts",
                 desktop: choice.desktop,
                 menu:    choice.menu,
                 steam:   choice.steam && v.steam !== "none"});
        }}>

        <Switches choice={choice}
          set_choice={set_choice}
          steam={v.steam} />
      </form>
    </Page>
  );
}
