import type {
  depot_plan,
  steam_ownership,
} from "../core/contract";

// Select the depots of MW2 to install from the two apps' appinfo, which
// steam-user gives as parsed KeyValues: objects whose values are strings
// and objects, numbers as decimal strings.
//
// MW2 is two Steam apps: the single player one, which has most of the
// content, and the multiplayer one, which IW4x is. The multiplayer app's
// appinfo lists its depots together with the ones it borrows from the
// single player app (depotfromapp), which is how Steam ends up with one
// directory for both, and the manifests of a borrowed depot are in the
// single player app's entry for it.
//

export const single_player_app = 10180;
export const multiplayer_app   = 10190;

export interface depot_selection
{
  readonly depots: readonly depot_plan[];
  readonly size:   number;
}

type object_value = Readonly<Record<string, unknown>>;

function
is_object (v: unknown): v is object_value
{
  return typeof v === "object" && v !== null && !Array.isArray (v);
}

function
field (v: unknown, k: string): unknown
{
  return is_object (v) && Object.hasOwn (v, k) ? v[k] : undefined;
}

const decimal_text = /^(0|[1-9][0-9]*)$/;

// Return the decimal string as a number, and null if it isn't one, which
// includes a number too large to be exact.
//
function
decimal (v: unknown): number | null
{
  if (typeof v !== "string" || !decimal_text.test (v))
    return null;

  const n = Number (v);
  return Number.isSafeInteger (n) ? n : null;
}

// Return the depot's public manifest, and null if there isn't one with its
// size. An older appinfo had a bare gid there, without the size, which
// leaves us nothing to check the free space against.
//
// Note that the gid is a 64-bit id, most of which are too large for a
// number to hold exactly, so we only check that it is decimal and keep the
// string.
//
function
public_manifest (depot: unknown): {gid: string; size: number} | null
{
  const m    = field (field (depot, "manifests"), "public");
  const gid  = field (m, "gid");
  const size = decimal (field (m, "size"));

  return typeof gid === "string" && decimal_text.test (gid) && size !== null
    ? {gid, size}
    : null;
}

// Return the depots to install, in the order the multiplayer app lists
// them, with the sum of their sizes, and null if the appinfo isn't what
// we expect: Steam must have changed something, and we would rather fail
// than install half of MW2. The apps are the appinfo by app id.
//
export function
select_depots (apps: ReadonlyMap<number, unknown>,
               owns: steam_ownership): depot_selection | null
{
  const mp = field (apps.get (multiplayer_app), "depots");
  const sp = field (apps.get (single_player_app), "depots");

  if (!is_object (mp) || !is_object (sp))
    return null;

  const depots: depot_plan[] = [];
  let size = 0;

  for (const [k, d] of Object.entries (mp))
  {
    // Besides the depots, the section has entries like branches and
    // baselanguages, none of which have a numeric key.
    //
    const id = decimal (k);

    if (id === null || !is_object (d))
      continue;

    // IW4x is a Windows program, which runs under Proton on Linux, so we
    // want the Windows depots wherever we run. And it is played in
    // English, which its servers and mods assume.
    //
    const config = field (d, "config");
    const os     = field (config, "oslist");
    const lang   = field (config, "language");

    if (typeof os !== "string" || !os.split (",").includes ("windows"))
      continue;

    if (lang !== undefined && lang !== "" && lang !== "english")
      continue;

    // We only follow depotfromapp to the single player app. The others (the
    // Steamworks redistributables) Steam installs into a common directory,
    // not MW2's.
    //
    const from = field (d, "depotfromapp");

    if (from !== undefined && decimal (from) !== single_player_app)
      continue;

    // An account doesn't have every depot of an app it has (a DLC's, for
    // one). A DLC's license usually lists its depot too, but not always,
    // so we check both, like Valve's DepotDownloader.
    //
    const dlc = decimal (field (d, "dlcappid"));

    if (!owns.owns_depot (id) && (dlc === null || !owns.owns_app (dlc)))
      continue;

    const m = public_manifest (from === undefined ? d : field (sp, k));

    if (m === null)
      return null;

    depots.push ({depot: id, manifest: m.gid, size: m.size});
    size += m.size;
  }

  return depots.length === 0 ? null : {depots, size};
}
