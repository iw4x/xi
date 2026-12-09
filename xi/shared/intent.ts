import {
  exact,
  try_flag,
  try_plain,
  try_text,
} from "./decode";

// Keep the set of channels that can be specified in an intent here so that
// the definition of the channel type and the code that decodes it cannot
// get out of step.
//
const channels = ["stable", "nightly", "devel"] as const;

export type channel = typeof channels[number];

// Identifiers assigned by the main process to choices that it presents to
// the user. The renderer remembers these identifiers and sends one back
// to us when the user makes a choice.
//
// Note that we may receive an identifier for a choice that is no longer
// available by the time we get around to handling the intent. And, of
// course, there is nothing preventing the renderer from making up an
// identifier of its own.
//
// The distinction between the two types is for the benefit of the code
// that deals with the decoded intent. In particular, having a value of
// type drive_id doesn't imply that we have a corresponding drive. This
// has to be established by looking up the identifier in the appropriate
// part of the machine's current state.
//
export type drive_id   = string & {readonly brand: "drive_id"};
export type release_id = string & {readonly brand: "release_id"};

// Return the identifier the main process gives the n-th choice it offers.
// The machine takes n from a counter that only grows, so an identifier is
// never given to another choice in the same run.
//
export function
make_drive_id (n: number): drive_id
{
  // The brand only says what kind of choice the identifier is for (see
  // drive_id).
  //
  return `d${String (n)}` as drive_id;
}

export function
make_release_id (n: number): release_id
{
  // As above (see release_id).
  //
  return `r${String (n)}` as release_id;
}

// An action requested by the renderer.
//
// The idea here is that the renderer can express what the user wants to
// do without having to know how the machine goes about doing it. For
// example, in the case of a change of installation location, it is up
// to the machine to decide what to do with any work that has already
// been done at the old location.
//
// A successfully decoded intent is one that we know how to represent
// in the machine. Whether it makes sense to act on it is something we
// can only establish in the context of the machine's current state.
// Keep in mind that the state in which the intent was generated on the
// renderer side may be different from the state in which we receive it.
//
// Note that we have to be somewhat careful about diagnostics involving
// intents. Some of the information carried by an intent is supplied to
// us for the purposes of authentication and should go no further than
// the code that needs it. We can include the kind of a decoded intent
// in a diagnostic. We must refrain from dumping the entire object.
//
export type intent =
  | {readonly kind: "begin"}
  | {readonly kind: "go_back"}
  | {readonly kind: "request_close"}
  | {readonly kind: "retry"}
  | {readonly kind: "install_xi"}
  | {readonly kind: "repair_xi"}
  | {readonly kind:     "sign_in";
     readonly account:  string;
     readonly password: string}
  | {readonly kind: "submit_code"; readonly code: string}
  | {readonly kind: "choose_channel"; readonly channel: channel}
  | {readonly kind: "choose_location"; readonly drive: drive_id}
  | {readonly kind:    "choose_shortcuts";
     readonly desktop: boolean;
     readonly menu:    boolean;
     readonly steam:   boolean}
  | {readonly kind: "pause"}
  | {readonly kind: "resume"}
  | {readonly kind: "change_location"}
  | {readonly kind: "start_over"}
  | {readonly kind: "switch_channel"; readonly channel: channel}
  | {readonly kind: "hold_release"; readonly release: release_id}
  | {readonly kind:    "change_shortcuts";
     readonly desktop: boolean;
     readonly menu:    boolean;
     readonly steam:   boolean}
  | {readonly kind: "remove_xi"; readonly settings: boolean}
  | {readonly kind: "play_anyway"};

export function
try_channel (v: unknown): channel | null
{
  // Return the corresponding value from our list of channels. This way
  // the compiler can deduce the type of the result from the list itself
  // and there is no need for a type assertion on the value we received.
  //
  return channels.find ((c) => c === v) ?? null;
}

// Try to decode a value received from the renderer as an intent (see
// decode.ts for what we assume about values received through IPC).
// Return null if we cannot make an intent out of it.
//
// We expect each kind of intent to have a particular set of fields,
// all of which must be present. In particular, if we receive a field
// that we don't know what to do with, then we consider the whole intent
// malformed. Since the two ends of this protocol are part of the same
// application, we have no need to accommodate differences in their
// respective versions of the protocol.
//
// Note that we preserve the contents of strings as received. This is
// particularly relevant to authentication where seemingly insignificant
// changes to a string could change the credentials supplied by the user.
//
export function
try_parse_intent (v: unknown): intent | null
{
  // Before we can make any assumptions about the fields of the object,
  // we need to establish what kind of intent it purports to be.
  //
  // Note that we require kind to be a field of the object itself. We
  // shouldn't end up interpreting an object as an intent on account of
  // something that happens to be present in its prototype.
  //
  const o = try_plain (v);

  if (o === null || !Object.hasOwn (o, "kind"))
    return null;

  const k = o["kind"];

  // Once we know the kind, we know exactly what the corresponding
  // object should look like. Check this before trying to decode any
  // of its other fields.
  //
  // Note that we construct the result ourselves in each case. The
  // receiving code gets an object made up entirely of values for
  // which we have established the corresponding TypeScript types.
  //
  switch (k)
  {
    case "begin":
    case "go_back":
    case "request_close":
    case "retry":
    case "install_xi":
    case "repair_xi":
    case "pause":
    case "resume":
    case "change_location":
    case "start_over":
    case "play_anyway":
    {
      // These intents carry no information beyond the action being
      // requested. Everything the machine needs in order to carry
      // out the action should already be available to it.
      //
      // We still check the set of fields here. Otherwise an intent
      // of one of these kinds would be able to carry arbitrary data
      // without being considered malformed, which would make its
      // decoding inconsistent with the rest of the protocol.
      //
      return exact (o, ["kind"]) ? {kind: k} : null;
    }
    case "sign_in":
    {
      if (!exact (o, ["kind", "account", "password"]))
        return null;

      // There is little we can establish about the credentials at
      // this point beyond their being non-empty strings. In particular,
      // we shouldn't be making assumptions about what constitutes a
      // valid account name or password here. The authentication service
      // is in a much better position to tell us that.
      //
      // Note that whitespace in the password may well be intentional.
      // We want the service to see precisely what the user entered.
      //
      // @@ Should we impose an upper bound on the size of the
      //    credentials here? If the authentication service has such
      //    a limit, it would seem reasonable to reject anything larger
      //    before passing it on. We would need to establish the actual
      //    limit first.
      //
      const account  = try_text (o["account"]);
      const password = try_text (o["password"]);

      return account !== null && password !== null
        ? {kind: k, account, password}
        : null;
    }
    case "submit_code":
    {
      if (!exact (o, ["kind", "code"]))
        return null;

      // Treat the code as an opaque string. What the code is supposed
      // to look like may depend on the authentication challenge that
      // prompted us to ask the user for it. We have no knowledge of
      // that challenge here.
      //
      const code = try_text (o["code"]);

      return code !== null ? {kind: k, code} : null;
    }
    case "choose_channel":
    case "switch_channel":
    {
      if (!exact (o, ["kind", "channel"]))
        return null;

      // The initial choice of a channel and a request to change the
      // channel of an existing installation have the same representation
      // as far as the channel itself is concerned.
      //
      // We preserve the distinction between the two intents since their
      // meaning to the machine is quite different. For example, in the
      // latter case there may already be an installed release whose
      // relationship to the newly selected channel needs to be established.
      //
      const channel = try_channel (o["channel"]);

      return channel !== null ? {kind: k, channel} : null;
    }
    case "choose_location":
    {
      if (!exact (o, ["kind", "drive"]))
        return null;

      const drive = try_text (o["drive"]);

      // The renderer specifies the installation location by referring
      // to one of the drives that the main process has made available
      // for selection. The information necessary to construct the
      // actual installation path stays on the main process side.
      //
      // There is little we can do to validate the identifier itself
      // here since its meaning is local to a particular state of the
      // machine. For example, the user could have removed a drive
      // between the time it was offered for selection and the time
      // we received the intent.
      //
      // The type assertion below is sufficient for representing the
      // identifier in the intent. The code handling the intent still
      // needs to find the corresponding drive before it can make use
      // of it (see drive_id above).
      //
      return drive !== null ? {kind: k, drive: drive as drive_id} : null;
    }
    case "hold_release":
    {
      if (!exact (o, ["kind", "release"]))
        return null;

      const release = try_text (o["release"]);

      // Much like the drive identifier above, the release identifier
      // refers to information that we have already made available to
      // the renderer.
      //
      // Note that the set of releases from which the user can make a
      // choice may change independently of the renderer's view of it
      // (for example, as a result of refreshing the release history).
      // The machine will have to establish that the requested release
      // is still an admissible choice when it handles the intent.
      //
      return release !== null
        ? {kind: k, release: release as release_id}
        : null;
    }
    case "choose_shortcuts":
    case "change_shortcuts":
    {
      // In both cases the renderer supplies the complete set of
      // shortcut preferences. In particular, there is no provision
      // here for changing an individual preference by leaving the
      // rest of the fields out.
      //
      // This is useful in the latter case since the machine doesn't
      // have to reconstruct the user's selection from some previous
      // selection that may no longer correspond to what the renderer
      // is showing.
      //
      if (!exact (o, ["kind", "desktop", "menu", "steam"]))
        return null;

      const desktop = try_flag (o["desktop"]);
      const menu    = try_flag (o["menu"]);
      const steam   = try_flag (o["steam"]);

      // Note that false is just as meaningful a value here as true.
      // In fact, having all three flags set to false is a perfectly
      // legitimate choice on the part of the user.
      //
      return desktop !== null && menu !== null && steam !== null
        ? {kind: k, desktop, menu, steam}
        : null;
    }
    case "remove_xi":
    {
      if (!exact (o, ["kind", "settings"]))
        return null;

      // Whether to remove the settings along with the application is
      // something we want the user to have made an explicit decision
      // about. There is deliberately no default value for this flag
      // in the protocol.
      //
      // If we get an intent without this information, then we have
      // no business proceeding with the removal.
      //
      const settings = try_flag (o["settings"]);

      return settings !== null ? {kind: k, settings} : null;
    }
    default:
    {
      // We get here both for kinds that we don't recognize and for
      // values that couldn't possibly name a kind of intent (such
      // as a number).
      //
      // From the caller's point of view there is little difference
      // between the two: in either case we have received something
      // that cannot be submitted to the machine as an intent.
      //
      return null;
    }
  }
}
