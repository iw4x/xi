import type {
  depot_plan,
  steam_ownership,
} from "../core/contract";

// Figure out which of MW2's Steam depots we need to download in order to
// arrive at an installation suitable for IW4x.
//
// The somewhat peculiar arrangement here is that MW2 is actually two Steam
// apps, each with its own appinfo but with a common installation directory.
// The bulk of the game data is in the single player app and is shared with
// the multiplayer app, which is the one we are interested in.
//
// The way this is expressed in the appinfo is that the multiplayer app
// lists the shared depots along with its own, with depotfromapp referring
// us to the app that owns the depot. In particular, to get the manifest of
// such a depot, we have to look it up in the single player app's appinfo.
//
// Steam-user gives us the appinfo as parsed KeyValues. For our purposes
// this amounts to a tree of objects with strings for the leaf values (so,
// for example, a depot's size is a decimal string).
//
// We only know how to deal with the arrangement of depots as found in
// MW2's appinfo. Should Valve change this arrangement, we may have to
// revisit some of the assumptions below.
//
export const single_player_app = 10180;
export const multiplayer_app   = 10190;

// The selection we are going to hand to the downloader together with the
// amount of disk space the selected manifests say their files occupy.
//
// Note that the size is for the resulting depot contents and is used to
// decide whether we have enough space for the installation. Any space
// needed by the downloader itself has to be accounted for separately.
//
export interface depot_selection
{
  readonly depots: readonly depot_plan[];
  readonly size:   number;
}

type object_value = Readonly<Record<string, unknown>>;

// Return whether the value can be examined as a KeyValues object.
//
// Note that we leave the examination of individual members to the caller
// since what constitutes a sensible object depends on where in the
// appinfo we found it.
//
function
is_object (v: unknown): v is object_value
{
  return typeof v === "object" && v !== null && !Array.isArray (v);
}

// Get a member of a KeyValues object returning undefined if we cannot
// get to it.
//
// This allows us to descend several levels into the appinfo without
// having to deal with a missing intermediate object at each level. The
// caller will normally know what to make of the missing value once it
// gets to the member it is interested in.
//
// Note that we only look at the object's own properties. Anything we
// might find further up its prototype chain is not part of the appinfo.
//
function
field (v: unknown, k: string): unknown
{
  return is_object (v) && Object.hasOwn (v, k) ? v[k] : undefined;
}

const decimal_text = /^(0|[1-9][0-9]*)$/;

// Convert a decimal string from the appinfo to a number returning null
// if we cannot represent its value exactly.
//
function
decimal (v: unknown): number | null
{
  // We could probably get away with passing the value directly to
  // Number() for most of what we read from the appinfo. The problem
  // with doing that is that quite a few things which have no business
  // appearing here would end up being interpreted as valid numbers
  // (an empty string, for example, would become zero).
  //
  // Note that we expect the canonical decimal representation here,
  // which is how the numbers of interest to us are represented in the
  // appinfo.
  //
  if (typeof v !== "string" || !decimal_text.test (v))
    return null;

  // Having established that this is a non-negative decimal integer,
  // the remaining question is whether we can represent it as a number
  // without losing any of its value.
  //
  // This should be sufficient for the sizes of the depots we are
  // dealing with, and is certainly sufficient for the app and depot
  // ids. The manifest ids are a different story (see below).
  //
  const n = Number (v);
  return Number.isSafeInteger (n) ? n : null;
}

// Get the information about the depot's manifest on the public branch
// that we need for the installation. Return null if we cannot get it
// from the appinfo.
//
function
public_manifest (depot: unknown): {gid: string; size: number} | null
{
  // We are installing the publicly available version of MW2 and so
  // only look at the public branch here. In particular, the channel
  // selected for the IW4x installation has no effect on which version
  // of the Steam depots we use.
  //
  // The public entry used to contain just the manifest id. It now
  // contains an object with the manifest id (gid) and the size of its
  // contents.
  //
  // We need the latter before we start downloading anything since at
  // this point we are still figuring out how much disk space to ask
  // the user for.
  //
  // @@ If we ever have to deal with the old representation, presumably
  //    we could obtain the size from the manifest itself. For now we
  //    assume the appinfo contains everything we need to plan the
  //    download.
  //
  const m    = field (field (depot, "manifests"), "public");
  const gid  = field (m, "gid");
  const size = decimal (field (m, "size"));

  // Note that the gid is a 64-bit integer and can easily be outside
  // the range of integers representable exactly by a JavaScript
  // number. Converting it to a number and then back to a string when
  // requesting the manifest could get us a different manifest id.
  //
  // We can conveniently avoid the whole issue by keeping the decimal
  // representation throughout. All we need to establish here is that
  // what we are going to pass on to the downloader looks like a
  // manifest id.
  //
  return typeof gid === "string" && decimal_text.test (gid) && size !== null
    ? {gid, size}
    : null;
}

// Figure out the set of depots that make up the multiplayer installation
// for the given Steam account.
//
// The apps argument is the appinfo indexed by app id. The owns argument
// describes what the account's Steam licenses give it access to.
//
// Return null if we cannot arrive at a usable selection from this
// information. In particular, if we have determined that a depot should
// be installed but cannot get its manifest, then we have to give up on
// the selection as a whole.
//
export function
select_depots (apps: ReadonlyMap<number, unknown>,
               owns: steam_ownership): depot_selection | null
{
  // We are going to use the multiplayer app as the starting point for
  // figuring out what belongs in the installation.
  //
  // It may be tempting to go through the depots of both apps seeing
  // how the two share an installation directory. The reason we don't
  // need to do that is that the multiplayer app already describes
  // which of the single player depots it needs. We only need the
  // single player appinfo to fill in the information missing from
  // those entries.
  //
  const mp = field (apps.get (multiplayer_app), "depots");
  const sp = field (apps.get (single_player_app), "depots");

  // Bail out if we didn't get the depot section of either app.
  //
  // In particular, proceeding without the single player section would
  // leave us unable to make sense of much of what we are about to
  // find in the multiplayer section.
  //
  if (!is_object (mp) || !is_object (sp))
    return null;

  const depots: depot_plan[] = [];
  let size = 0;

  for (const [k, d] of Object.entries (mp))
  {
    // The depots section is a bit of a mixed bag. It contains the
    // description of each depot keyed by its id but it is used to
    // store some information pertaining to the app's depots as a
    // whole (branches, for example).
    //
    // Fortunately, we can distinguish the depot entries by their
    // keys and so don't need to know about all the other things
    // Steam may put in this section.
    //
    const id = decimal (k);

    if (id === null || !is_object (d))
      continue;

    // Figure out whether this depot is applicable to the installation
    // we are putting together.
    //
    // Steam uses the depot's config to describe the circumstances
    // under which it would install the depot. In our case some of
    // these circumstances are fixed regardless of the machine Xi
    // happens to be running on.
    //
    const config = field (d, "config");
    const os     = field (config, "oslist");
    const lang   = field (config, "language");

    // In particular, on Linux we are still installing the Windows
    // version of MW2 since this is what IW4x uses under Proton. So
    // there is no point in consulting the host's operating system
    // here.
    //
    // Note that oslist may name more than one operating system. We
    // are interested in the depot as long as Windows is one of them.
    //
    // @@ For now we assume all the depots applicable to MW2 have an
    //    explicit oslist. A depot without one would presumably be
    //    applicable to all operating systems as far as Steam is
    //    concerned. Should such a depot appear in the appinfo, we
    //    will need to revisit this check.
    //
    if (typeof os !== "string" || !os.split (",").includes ("windows"))
      continue;

    // We install the English version of the game since this is the
    // version the IW4x servers and mods are generally made for.
    //
    // A good portion of the game data is common to all languages
    // and is in depots without a language restriction. Note that
    // these may have an empty language entry as well as no entry
    // at all.
    //
    if (lang !== undefined && lang !== "" && lang !== "english")
      continue;

    // Next see where the depot comes from.
    //
    // There are two kinds of borrowed depots we can encounter here.
    // Most of them come from the single player app and belong in the
    // game's installation directory. There are some that come from
    // app 228980 (Steam Common Redistributables) which Steam keeps
    // elsewhere and which we have no business putting in the game's
    // directory.
    //
    // Note that we keep using the multiplayer entry to decide
    // whether the depot is applicable to us. We will consult the
    // single player entry later to get the manifest of the depot
    // we have decided to install.
    //
    const from = field (d, "depotfromapp");

    if (from !== undefined && decimal (from) !== single_player_app)
      continue;

    // Now that we have established that this is a depot we would
    // otherwise install, see if the account actually owns it.
    //
    // The fact that the depot is mentioned in the appinfo says
    // nothing about whether this particular account has access to
    // it. For example, the DLC depots are listed in the same section
    // regardless of whether the account has bought any of the DLCs.
    //
    // There is a bit of a complication here in that the account's
    // licenses may grant access to a DLC by its app id without
    // explicitly naming its depot. The appinfo associates such a
    // depot with its DLC app by means of dlcappid.
    //
    // So if the account owns the depot, we are good. Failing that,
    // see if it owns the DLC app with which the depot is associated.
    //
    const dlc = decimal (field (d, "dlcappid"));

    if (!owns.owns_depot (id) && (dlc === null || !owns.owns_app (dlc)))
      continue;

    // At this point we have decided that this depot belongs in the
    // installation. All that remains is to figure out which manifest
    // of it we are going to download.
    //
    // For a depot that belongs to the multiplayer app itself, the
    // manifest information is in the entry we have been examining.
    // For a borrowed depot, this entry is effectively a reference
    // to the depot in the single player app's depot section.
    //
    // Note that the depot id is the same in both apps and so we can
    // use the original key to look up the corresponding entry in
    // the single player section.
    //
    const m = public_manifest (from === undefined ? d : field (sp, k));

    // Note the distinction between arriving here without a usable
    // manifest and the cases above where we simply skipped the depot.
    //
    // Here we already know that we need the depot. If we were to
    // continue without it, we could end up presenting the user with
    // what looks like a successful installation plan but with some
    // of the game data missing. The space requirement would be off
    // as well.
    //
    // So bail out and let the caller deal with the fact that we
    // couldn't make sense of the appinfo.
    //
    if (m === null)
      return null;

    // From this point on the downloader needn't concern itself with
    // how we arrived at the depot. It has the depot id and the exact
    // manifest to request from Steam.
    //
    // Keeping the manifest id in the plan is particularly useful
    // since we will have done the selection some time before the
    // actual download begins (the user still has to select where
    // to install, etc.). There is no need to consult the public
    // branch again and potentially get a different manifest.
    //
    // The size we accumulate here is for the same manifests that
    // we are going to download.
    //
    // @@ We have checked that each individual size is representable
    //    exactly but haven't done the same for their sum. With the
    //    amount of data in MW2 this is unlikely to be an issue.
    //
    depots.push ({depot: id, manifest: m.gid, size: m.size});
    size += m.size;
  }

  // If we haven't come up with a single depot, then presumably
  // something about the appinfo or the account's ownership doesn't
  // agree with what we expect.
  //
  // There is no sensible interpretation of an empty MW2 installation
  // and so treat this the same way as being unable to make a selection.
  //
  // Note that a non-empty selection by itself doesn't establish that
  // we have all the depots necessary to run the game. We rely on
  // MW2's appinfo describing a usable installation when interpreted
  // according to the rules above.
  //
  // @@ Should we check for the presence of certain known depots
  //    here? For example, it would be useful to detect a change in
  //    the appinfo which causes us to skip the main game data but
  //    still select one of the smaller depots.
  //
  return depots.length === 0 ? null : {depots, size};
}
