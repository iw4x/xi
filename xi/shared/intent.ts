import {
  exact,
  try_flag,
  try_plain,
  try_text,
} from "./decode";

// The channels that can be specified in an intent. Keep the list here
// and derive the type from it since we will need to consult the same
// list when decoding an intent.
//
// Note that this is the set of channels that we know how to deal with
// in the protocol. Whether a particular channel is available to the
// user at any one time is something the machine will have to establish
// separately.
//
const channels = ["stable", "nightly", "devel"] as const;

export type channel = typeof channels[number];

// Identifiers assigned by the main process to choices that it presents
// to the user.
//
// The idea is that when we present the user with a choice, we retain
// enough information on the main process side to act on that choice
// later. All the renderer needs to know is how to present the choice
// to the user and which identifier to send back if the user selects
// it.
//
// Consider, for example, the choice of an installation location. We
// already know quite a bit about each of the drives by the time we
// present them to the user. There would be little sense in having the
// renderer pass some of this information back to us and then having
// to establish whether it corresponds to what we knew about the drive
// in the first place.
//
// There is a complication here in that some time may pass between
// presenting the choices and receiving the user's selection. In the
// meantime the machine may have moved to another state in which the
// choices are no longer applicable. And, of course, the renderer can
// send us an arbitrary string in place of an identifier.
//
// Keep this in mind when dealing with these types. The brand gives us
// some compile-time protection against inadvertently using the wrong
// kind of identifier in the machine. Having a drive_id, for example,
// says very little about whether there is a drive corresponding to it.
// We can only establish that by looking it up among the choices that
// are applicable to the current state of the machine.
//
export type drive_id   = string & {readonly brand: "drive_id"};
export type release_id = string & {readonly brand: "release_id"};

// Make the identifier for the n-th choice offered by the machine.
//
// We assume that n comes from a counter maintained by the machine and
// that we never reuse a value from this counter in the same run. This
// way an intent left over from an earlier presentation cannot end up
// referring to a different choice that happens to occupy the same
// position in a subsequent presentation.
//
// Note that the identifiers have meaning only for the duration of the
// run in which they were assigned. We have no provision for restoring
// a choice by its identifier across runs of the application.
//
export function
make_drive_id (n: number): drive_id
{
  // We prefix the number with a letter identifying the kind of choice.
  // This is mostly for the benefit of someone looking at an identifier
  // when investigating what happened in the machine.
  //
  // Note that the assertion is where we introduce the brand. There is
  // nothing in the representation of a string at runtime corresponding
  // to the brand in drive_id.
  //
  // We leave establishing the validity of n to the code maintaining
  // the counter. In particular, calling this function twice with the
  // same n will produce the same identifier.
  //
  // @@ Presumably we will run out of other resources long before we
  //    exhaust the range of exactly representable integers. It may
  //    still make sense to have the counter check for this where it
  //    is incremented.
  //
  return `d${String (n)}` as drive_id;
}

export function
make_release_id (n: number): release_id
{
  // Use the same scheme as for drive identifiers (see above). The
  // different prefix gives us separate string representations even
  // if the two kinds of identifiers happen to be made with the same
  // value of n.
  //
  return `r${String (n)}` as release_id;
}

// An action requested by the renderer.
//
// An intent describes something the user wants the machine to do. The
// renderer should be able to express this without having to know much
// about the work that will be involved in doing it.
//
// For example, consider changing the installation location after we
// have already downloaded part of the installation. From the renderer's
// point of view this amounts to asking the machine for an opportunity
// to choose another location. What happens to the files that we have
// already downloaded is up to the machine. The decision may depend on
// information that we have never had any reason to present to the user.
//
// Note that there are two fairly independent questions that we have
// to answer upon receiving an intent. Here we establish whether we
// can make an intent out of what we received. Once we have done that,
// the machine can establish whether the intent is applicable to its
// current state.
//
// In particular, we can receive a perfectly well-formed intent which
// we have no business acting on. The fact that we presented the user
// with a way of requesting an action some time ago does not imply
// that the action is still possible.
//
// We will have to be somewhat careful when dealing with intents in
// diagnostics. In most cases the kind of intent will tell us enough
// about what the renderer was trying to do. Some intents contain
// information that the user has entrusted to us for authentication
// and which must remain confined to the code that needs it.
//
// Keep this in mind if adding diagnostic code somewhere between
// receiving an intent and submitting it to the machine. In particular,
// don't serialize the intent as a convenient way of seeing what came
// in from the renderer.
//
export type intent =
  | {readonly kind: "begin"}
  | {readonly kind: "go_back"}
  | {readonly kind: "request_close"}
  | {readonly kind: "restart_xi"}
  | {readonly kind: "retry"}
  | {readonly kind: "install_xi"}
  | {readonly kind: "repair_xi"}
  | {readonly kind:     "sign_in";
     readonly account:  string;
     readonly password: string}
  | {readonly kind: "sign_in_qr"}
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
  | {readonly kind: "play_anyway"}
  | {readonly kind: "play"};

// Try to make a channel out of the specified value. Return null if
// it doesn't name one of the channels we know about.
//
export function
try_channel (v: unknown): channel | null
{
  // There is a small convenience in doing the lookup this way. The
  // value we get back from find() comes from the tuple from which we
  // derived the channel type. So the compiler already knows that, if
  // found, the value is a channel.
  //
  // Were we to test for membership and then return v, we would still
  // have to explain to the compiler that the test establishes the
  // type of v. Here we get the appropriately typed value as part of
  // performing the test.
  //
  // Note that the comparison is exact. There is no reason for us to
  // accommodate different spellings of a channel at this level since
  // the value is supposed to have come from a selection made by the
  // renderer.
  //
  return channels.find ((c) => c === v) ?? null;
}

// Try to decode a value received from the renderer as an intent (see
// decode.ts for the assumptions we make about values that have come
// through IPC). Return null if the value cannot be represented as one
// of the intents above.
//
// We expect each kind of intent to have exactly the fields specified
// for it. This is a fairly strict interpretation of the protocol but
// it seems appropriate here. The two ends of the protocol are shipped
// as part of the same application and we have no reason to accommodate
// a renderer developed independently of the main process.
//
// In fact, accepting fields that we know nothing about could make
// certain programming errors on the renderer side rather difficult
// to notice. Consider adding a field to an intent on the assumption
// that the machine will take it into account when performing some
// action. If we silently discard the field here, then everything may
// appear to work, except that the machine will be acting on incomplete
// information.
//
// We expect changes to the representation of an intent to be made
// at both ends of the protocol. The exact field checks below give us
// a convenient place to discover discrepancies between the two.
//
// Note that the strings we get out of the decoder are intended to
// retain their original contents. Any interpretation of the contents
// of a string belongs in the code that knows what the string means.
// This is particularly relevant to authentication, where the apparent
// insignificance of a character to us says very little about its
// significance to the authentication service.
//
// A successful return from this function establishes the representation
// of the intent. The caller still has to submit the intent to the
// machine for consideration in the context of its current state.
//
export function
try_parse_intent (v: unknown): intent | null
{
  // Start by establishing that we have an object of the kind that the
  // decoding primitives know how to deal with.
  //
  // At this point we don't yet know what fields the object is supposed
  // to have. We do know that every intent has a kind field which will
  // tell us how to interpret the rest of the object. So look for this
  // field before attempting to establish anything about its shape.
  //
  // Note that looking up o["kind"] alone would be insufficient here.
  // An ordinary property lookup can find a property in the object's
  // prototype, in which case we would end up using information that
  // isn't part of the object being decoded.
  //
  // We want the sender to have supplied kind as part of the intent
  // itself. The own property check establishes this independently of
  // whatever may happen to be present in the object's prototype.
  //
  const o = try_plain (v);

  if (o === null || !Object.hasOwn (o, "kind"))
    return null;

  const k = o["kind"];

  // We can use k directly in the switch since every case compares it
  // with a string literal. If the sender supplied some other kind of
  // value here, then we will end up in the default case.
  //
  // For each recognized kind we can now establish the exact shape
  // that the object is supposed to have. Do this before decoding the
  // individual fields so that we know that all the fields we are
  // about to look at actually belong to the object.
  //
  // Note also that we construct a new object for the result in each
  // case. By the time we construct it we have established the type of
  // each value going into it. This confines the assumptions we make
  // about the incoming object to this function.
  //
  // The code dealing with an intent can consequently work with the
  // TypeScript representation without having to revisit the question
  // of how we obtained it from a value of unknown type.
  //
  switch (k)
  {
    case "begin":
    case "go_back":
    case "request_close":
    case "restart_xi":
    case "retry":
    case "install_xi":
    case "repair_xi":
    case "sign_in_qr":
    case "pause":
    case "resume":
    case "change_location":
    case "start_over":
    case "play_anyway":
    case "play":
    {
      // These are the intents for which knowing the requested action
      // is sufficient to describe what the user wants to do.
      //
      // Consider retry, for example. The machine should already know
      // what it was doing when it encountered the failure that we are
      // now asking it to recover from. It should be possible for it
      // to establish what retry means from the state it is in when
      // the intent arrives.
      //
      // The same applies to going back. The renderer has no business
      // specifying the state to which the machine should go. In fact,
      // going back may involve some work on the main process side
      // before we can present the user with the previous page.
      //
      // Note that we perform the exact field check even in these
      // cases. It is tempting to simply return {kind: k} here since
      // we already know everything that goes into the result.
      //
      // Doing so would mean that a malformed version of one of these
      // intents would be accepted where a similarly malformed version
      // of an intent with an argument would be rejected. We want the
      // representation of an intent to be subject to the same rules
      // regardless of how much information it carries.
      //
      return exact (o, ["kind"]) ? {kind: k} : null;
    }

    case "sign_in":
    {
      // Establish that we have both parts of the credentials before
      // attempting to decode either of them. There is no provision in
      // this intent for supplying part of the credentials and having
      // the machine obtain the other part from an earlier attempt.
      //
      if (!exact (o, ["kind", "account", "password"]))
        return null;

      // There is fairly little we can establish about the credentials
      // here beyond their being non-empty strings.
      //
      // In particular, we know very little about what the authentication
      // service considers a valid account name. Trying to establish
      // that here would involve reproducing some of the rules of a
      // service whose behaviour may change independently of Xi.
      //
      // The same applies to the password. The user may have created
      // the account under a set of rules quite different from those
      // that the service applies to newly created accounts today.
      // It seems reasonable to leave the question of whether the
      // credentials are acceptable to the service itself.
      //
      // Note that we want to preserve the exact strings entered by
      // the user. For example, whitespace at either end of a password
      // may well be part of the password. By trimming it here we could
      // make it impossible for the user to sign in with otherwise
      // valid credentials.
      //
      // @@ Should we have some upper limit on the size of a string
      //    accepted as part of the credentials? It would seem useful
      //    to establish what limits the service imposes before deciding
      //    on any of our own. Note that a check here would still be
      //    performed after Electron has received and deserialized the
      //    value.
      //
      const account  = try_text (o["account"]);
      const password = try_text (o["password"]);

      // We only have a sign-in intent if we managed to decode both
      // strings. Leave reporting an unsuccessful authentication
      // attempt to the code that actually performs the authentication.
      //
      // A failure here means that we couldn't even represent the
      // request in the form expected by that code.
      //
      return account !== null && password !== null
        ? {kind: k, account, password}
        : null;
    }

    case "submit_code":
    {
      if (!exact (o, ["kind", "code"]))
        return null;

      // Treat the code as an opaque string for much the same reasons
      // as the credentials above.
      //
      // There is some information about the circumstances under which
      // the code was requested that we don't have here. For example,
      // the authentication service may expect a different kind of
      // code depending on how it is trying to establish that the user
      // has access to the account.
      //
      // The code entered by the user could have a representation
      // that happens to look like a number. We still need to retain
      // its string representation since something like a leading zero
      // may be significant to the service.
      //
      // It is up to the machine to establish whether there is an
      // authentication attempt in progress for which we are expecting
      // a code. We have no way of establishing this here, nor do we
      // need to know it to decode the intent.
      //
      const code = try_text (o["code"]);

      return code !== null ? {kind: k, code} : null;
    }

    case "choose_channel":
    case "switch_channel":
    {
      if (!exact (o, ["kind", "channel"]))
        return null;

      // There are two places in the application where the user can
      // specify a channel. In one case we are still working out what
      // to install and in the other we already have an installation
      // whose channel the user would like to change.
      //
      // As far as decoding the channel is concerned, there is very
      // little difference between the two cases. In both we expect
      // the renderer to specify one of the channels from the set
      // defined at the beginning of this file.
      //
      // Note that we retain the original kind in the resulting
      // intent. The machine needs to know which of these two actions
      // the user is requesting since they can have quite different
      // implications for an installation.
      //
      // For example, switching a channel may involve establishing
      // whether the release that we already have installed can be
      // used on the newly selected channel. This is something we
      // wouldn't have to deal with during the initial selection.
      //
      // We don't attempt to establish the availability of the channel
      // here. A channel can be perfectly well known to us and yet
      // there may be nothing available for installation from it at
      // the moment.
      //
      const channel = try_channel (o["channel"]);

      return channel !== null ? {kind: k, channel} : null;
    }

    case "choose_location":
    {
      if (!exact (o, ["kind", "drive"]))
        return null;

      const drive = try_text (o["drive"]);

      // The value we expect here is the identifier we assigned to
      // one of the drives when preparing the selection for the user.
      // See the notes on drive_id above for the rationale behind this
      // arrangement.
      //
      // In particular, we don't need the renderer to tell us where
      // in the filesystem the installation is to go. We have enough
      // information on the main process side to derive the installation
      // path once we have established which drive the user selected.
      //
      // There are actually two questions regarding the drive that the
      // code handling this intent will have to deal with. It will
      // have to establish whether the identifier names one of the
      // choices that the machine is currently offering. It may then
      // have to establish whether we can still use the corresponding
      // drive.
      //
      // Consider what happens if the user removes a removable drive
      // after we have presented the selection. We may well still have
      // an entry for the drive in the machine's state at the time the
      // intent arrives. The existence of the entry says very little
      // about whether the drive is accessible at that point.
      //
      // Neither question can be answered by inspecting the string
      // we received here. For the purposes of representing the intent
      // it is sufficient to establish that we have a non-empty string
      // and introduce the appropriate brand.
      //
      // Note that the assertion below must not be taken to mean that
      // the identifier has been looked up. The lookup is what gives
      // the string its meaning as far as the machine is concerned.
      //
      // @@ We could check that the string has the form produced by
      //    make_drive_id(). It is unclear what this would buy us
      //    since we would still need to perform exactly the same
      //    lookup in the machine. For now treat the representation
      //    of an identifier as an implementation detail of the code
      //    that assigns it.
      //
      return drive !== null ? {kind: k, drive: drive as drive_id} : null;
    }

    case "hold_release":
    {
      if (!exact (o, ["kind", "release"]))
        return null;

      const release = try_text (o["release"]);

      // Much like the drive selection above, we expect the user to
      // select a release from a set of choices that we have prepared
      // on the main process side.
      //
      // By the time we present these choices we have presumably
      // obtained enough information about each release to be able
      // to distinguish it from the other releases that we know about.
      // All we need from the renderer is the identifier corresponding
      // to the choice made by the user.
      //
      // There is a good reason to keep the lifetime of such an
      // identifier in mind. Suppose we obtain a new release history
      // at about the same time as the user makes a selection based
      // on the history we presented earlier.
      //
      // We want the old identifier to continue referring to the
      // original choice for as long as that choice remains meaningful
      // to the machine. If we have discarded the choice, then the
      // identifier should cease to resolve to anything. It must never
      // resolve to some other release that we happened to put in the
      // same position in a newly prepared list.
      //
      // The identifier allocation scheme is what allows us to make
      // this distinction when looking up the release later.
      //
      // As with drive_id, the assertion establishes the representation
      // of the identifier for the purposes of the intent. The machine
      // still has to establish that the release is an admissible choice
      // at the time it handles the intent.
      //
      return release !== null
        ? {kind: k, release: release as release_id}
        : null;
    }

    case "choose_shortcuts":
    case "change_shortcuts":
    {
      // In both cases we expect the renderer to send us the complete
      // selection of shortcut preferences as it stood when the user
      // submitted it.
      //
      // There is deliberately no provision for expressing a partial
      // change here. Consider, for example, changing the preferences
      // of an existing installation. Were we to receive just one
      // changed preference, then we would have to obtain the remaining
      // preferences from the state we have on the main process side.
      //
      // There is no guarantee that this state still corresponds to
      // the selection that the user was looking at when making the
      // change. We could consequently end up applying a combination
      // of preferences that the user has never seen.
      //
      // Sending the complete selection is inexpensive in this case
      // and gives the machine an unambiguous description of the
      // requested preferences.
      //
      // Note that this describes what the user would like to have.
      // The machine will have to deal with the possibility that some
      // of the requested shortcuts cannot be created on the system
      // on which we are running.
      //
      if (!exact (o, ["kind", "desktop", "menu", "steam"]))
        return null;

      const desktop = try_flag (o["desktop"]);
      const menu    = try_flag (o["menu"]);
      const steam   = try_flag (o["steam"]);

      // Note that the test here is for null. Both values of a boolean
      // represent a decision on the part of the user and we must be
      // able to distinguish either of them from a failure to decode
      // the field.
      //
      // In particular, a selection with all the flags set to false
      // is perfectly legitimate. In the case of change_shortcuts it
      // may mean that the user would like us to remove the shortcuts
      // that we created for the installation previously.
      //
      // The interpretation of the selection in the context of an
      // existing installation is left to the machine. Here we preserve
      // the selection in its entirety, including the preferences for
      // shortcuts that are already in the desired state.
      //
      return desktop !== null && menu !== null && steam !== null
        ? {kind: k, desktop, menu, steam}
        : null;
    }

    case "remove_xi":
    {
      if (!exact (o, ["kind", "settings"]))
        return null;

      // There is a decision associated with removing the application
      // which we want the user to have made explicitly. Namely, what
      // should happen to the settings that would otherwise be available
      // if the application were installed again at some later point.
      //
      // We expect the renderer to communicate this decision as part
      // of the request to remove Xi. In particular, the absence of
      // the settings field must never acquire some implicit meaning
      // in the removal protocol.
      //
      // Consider what could happen if we made this field optional
      // and supplied a default here. A programming error in the
      // renderer could cause the user's selection to be omitted from
      // the intent altogether. The machine would then proceed with
      // the removal based on a decision that the user hasn't actually
      // communicated to it.
      //
      // It seems preferable for such an intent to be malformed and
      // for the removal to never get under way.
      //
      // Note that false is a perfectly valid decision here. We are
      // asking whether the user supplied a boolean value, irrespective
      // of what that value happens to be.
      //
      const settings = try_flag (o["settings"]);

      return settings !== null ? {kind: k, settings} : null;
    }

    default:
    {
      // We get here if the value of kind isn't one of the string
      // literals above. This includes both strings naming intents
      // that we know nothing about and values that couldn't possibly
      // name an intent in the first place.
      //
      // For the purposes of this interface there is little to be
      // gained by distinguishing these cases. In both we have failed
      // to make an intent that we could submit to the machine.
      //
      // Note that we refrain from including the offending value in
      // a diagnostic here. We have established very little about its
      // contents and it may well contain information that should not
      // find its way into a diagnostic.
      //
      // @@ It may eventually be useful to distinguish an unrecognized
      //    kind from a malformed instance of a recognized kind when
      //    investigating problems with the protocol. For now the
      //    caller only needs to know whether decoding succeeded.
      //
      return null;
    }
  }
}
