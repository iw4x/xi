import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  ChoiceIcon,
  SmallIcon,
} from "./icons";

import {
  Head,
  Note,
  Page,
  format_size,
  menu_name,
} from "./parts";

import type {
  ClipboardEvent,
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
  shortcut_choice,
  sign_in_failure,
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
      next={{form: "sign-in", disabled: !filled}}>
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
  // Keep the identity of the drive the user has selected. The drive
  // information itself comes from the main process and we can always
  // obtain the corresponding entry from the view.
  //
  // Note that there need not be a selection when we first get here.
  // We may, for example, have several drives with sufficient space
  // and be waiting for the user to decide which one to use.
  //
  const [selected, set_selected] = useState<drive_id | null> (v.selected);

  // Resolve the selection against the current set of drives. There
  // are two conditions for proceeding: we must still have an entry
  // for the selected drive and that entry must say we have enough
  // space to perform the installation.
  //
  // Keeping this check separate from the selection is useful in case
  // we get updated drive information with the same presentation
  // generation. A previously usable drive may cease to be so without
  // the user having changed their selection.
  //
  // The free space information is a snapshot from the main process.
  // The actual installation procedure will still have to contend
  // with the possibility of the available space changing.
  //
  const chosen = v.drives.find ((d) => d.id === selected);
  const ok     = chosen?.enough === true;

  // Adapt the drive information to the common card representation.
  //
  // A drive may have no human-readable label, in which case the mount
  // location is the name by which we can identify it to the user.
  // Internally we continue to use the drive id throughout.
  //
  // Leave drives with insufficient space in the list. If the user
  // came here expecting to install on a particular drive, they should
  // be able to see the drive and the reason they cannot select it.
  //
  // The main process has already decided whether there is sufficient
  // space. There is no need for us to reproduce the calculation using
  // the sizes supplied for display.
  //
  const cards: card[] = v.drives.map ((d) => ({
    id:       d.id,
    icon:     "drive",
    name:     d.label === "" ? d.mount : d.label,
    sub:      d.enough
      ? `${format_size (d.free_size)} free`
      : `${format_size (d.free_size)} free · Not enough space`,
    badge:    null,
    disabled: !d.enough,
  }));

  return (
    <Page send={send}
      layout="form"
      width={440}
      back
      next={{form: "location", disabled: !ok}}>
      <Head icon="drive"
        title="Choose where to install"
        lead={`IW4x needs about ${format_size (v.required_size)} of free ` +
              "space."} />

      <form id="location"
        onSubmit={(e) =>
        {
          e.preventDefault ();

          // Use the resolved drive entry here so that the id we send
          // belongs to a drive in the current view.
          //
          // Note that ok already implies that chosen is defined. We
          // check chosen explicitly to make this fact apparent to the
          // TypeScript type checker as well.
          //
          if (chosen !== undefined && ok)
            send ({kind: "choose_location", drive: chosen.id});
        }}>

        <Cards label="Drive"
          cards={cards}
          selected={selected}
          on_pick={(id) =>
          {
            // Cards gives us an ordinary string. Recover the drive id
            // from the entry that gave rise to this card.
            //
            // If for some reason there is no such entry, leave the
            // form without a selection, which prevents us from
            // proceeding until the user picks an available drive.
            //
            set_selected (v.drives.find ((d) => d.id === id)?.id ?? null);
          }} />
      </form>
    </Page>
  );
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

// The switches for editing a shortcut choice. The caller owns the
// choice and may prevent it from being edited altogether.
//
export function
Switches ({choice,
           set_choice,
           steam_installed,
           disabled}: {readonly choice:          shortcut_choice;
                       readonly set_choice:      (c: shortcut_choice) => void;
                       readonly steam_installed: boolean;
                       readonly disabled?:       boolean}): ReactNode
{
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
        const no_steam = p.id === "steam" && !steam_installed;
        const on       = choice[p.id] && !no_steam;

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
              onClick={() => {set_choice ({...choice, [p.id]: !on});}}>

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
                 steam:   choice.steam && v.steam_installed});
        }}>

        <Switches choice={choice}
          set_choice={set_choice}
          steam_installed={v.steam_installed} />
      </form>
    </Page>
  );
}
