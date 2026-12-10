import type {
  depot_plan,
  steam_ownership,
} from "../core/contract";

// The Steam depots from which we put together an installation of MW2
// suitable for running IW4x.
//
// As far as Steam is concerned, MW2 is two applications that happen to
// be installed into the same directory. Most of the game's content
// belongs to the single player application and is made available to
// the multiplayer application by way of shared depots. Since it is
// the multiplayer application that we are effectively installing,
// we use its application id when requesting the depots, including
// those that belong to the single player application.
//
// One might wonder why we have a table of depots here seeing that
// Steam can tell us which depots make up the application and which
// manifests correspond to its current build.
//
// The problem with doing it this way is that what constitutes the
// current build of MW2 from Steam's point of view can change without
// a corresponding change in IW4x. We ran into precisely this problem
// when the Steam version of MW2 was switched from x86 to x64. Users
// ended up with installations of the game that the then-current
// version of IW4x could no longer use and we had to put together
// a fix on fairly short notice.
//
// We would like to be able to deal with such changes at our own pace
// without affecting the user's ability to install and run IW4x in
// the meantime.
//
// So for the purposes of installing IW4x, we treat the version of
// MW2 that it runs against as something that needs to be specified
// explicitly. If there is a new build of MW2 on Steam, we can look
// into what has changed and, once IW4x can work with it, arrange
// for a corresponding version of this table to be shipped with Xi.
//
// This way two users installing the game with the same version of
// Xi should get the same version of the game regardless of what may
// have happened to the public branch in the meantime.
//
export const multiplayer_app = 10190;

// A depot at a particular manifest, which is how we specify the version
// of the depot that we want to install. We keep the total size of the
// files in the manifest here so that we can establish how much space an
// installation will require without having to fetch the manifests from
// Steam first.
//
// Note that the depot id and the manifest id, though both numbers as
// far as Steam is concerned, are of different types here. The manifest
// id is a 64-bit integer and converting it to a JavaScript number could
// lose some of the low bits. Seeing that we only ever use it to refer
// to a particular manifest, we can keep it in the decimal representation
// that we get from Steam.
//
// If the depot contains DLC content, we need to know the application id
// of the DLC in question so that we can establish whether the account
// we are installing the game with is entitled to it. We can leave such
// a depot out of the installation and still end up with a working game.
//
// For the depots that make up the base game this member is null, which
// we take to mean that we cannot proceed with the installation if the
// account does not have access to the depot (see select_depots() below).
//
interface pinned_depot
{
  readonly depot:    number;
  readonly manifest: string;
  readonly size:     number;
  readonly dlc:      number | null;
}

// The set of depots as listed in the multiplayer application's appinfo
// on 2026-12-10, with each depot pinned to the manifest that was on its
// public branch at the time.
//
// Note that the choice of depots is independent of the platform we
// are installing on. In particular, on Linux we run the Windows
// version of IW4x under Proton and expect to find the same game files
// as we would on Windows.
//
// We only install the English version of the game for now. There
// are assumptions about the language of the game content in the
// IW4x server and in some of the mods that people run on it, so
// installing the game in the user's preferred language is not
// necessarily going to result in a usable installation.
//
// The first three depots give us everything we need to run the game.
// The remaining two correspond to the DLC and are only included in
// the installation if the Steam account is entitled to them.
//
// When updating this table for a newer build of MW2, make sure the
// size of each depot corresponds to the manifest we are pinning it
// to. It is quite easy to get these out of step if, for example, we
// change a manifest id and leave the size from the previous build
// in place. We would then be working out the space requirements for
// an installation that we are no longer going to perform.
//
// @@ Can an account that purchased MW2 in another language access
//    the English depots? From what we have tested so far, it was
//    possible to download most of the other language depots with
//    an account that owns the English version (with the exception
//    of Japanese, if memory serves). We should check whether the
//    reverse is true as well.
//
const pinned_depots: readonly pinned_depot[] = [
  {depot: 10182, manifest: "4763212243329962648", size: 4342862075, dlc: null},
  {depot: 10183, manifest: "7912706349157053103", size: 7752583665, dlc: null},
  {depot: 10184, manifest: "5097141936470808264", size: 6378247,    dlc: null},
  {depot: 10195, manifest: "7626146015215533965", size: 353616082,  dlc: 10195},
  {depot: 10196, manifest: "2285673490395439658", size: 373547218,  dlc: 10196},
];

// The part of the above table that pertains to a particular Steam
// account together with the total size of the files that we expect
// to get from these depots.
//
// We keep the size alongside the selection since what we are going
// to download depends on which of the DLCs the account owns. This
// way the code that works out whether an installation will fit on
// a given filesystem need not know anything about the game's DLC.
//
// Note that this is the sum of the sizes of the individual depots.
// We make no attempt here to account for files that may occur in
// more than one depot. Nor does it include any additional space
// that the downloader may need in the course of putting these
// files in place.
//
export interface depot_selection
{
  readonly depots: readonly depot_plan[];
  readonly size:   number;
}

// Return the selection of depots for the specified account or null if
// we cannot put together a complete installation of the base game
// with the depots to which the account is entitled.
//
// For the purposes of establishing whether the user owns MW2, what
// we are really interested in is whether we will be able to obtain
// the version of the game specified above. An account may well own
// some version of MW2 for which this function returns null (see the
// note about the language of the depots above).
//
export function
select_depots (owns: steam_ownership): depot_selection | null
{
  const depots: depot_plan[] = [];
  let size = 0;

  for (const p of pinned_depots)
  {
    // The information we get from Steam about what the account owns
    // comes from the packages for which the account has licenses.
    // A package can specify which depots it gives access to and it
    // is normally sufficient for us to find the depot id in one of
    // these packages.
    //
    // There is a wrinkle with the DLC depots, though. In particular,
    // we can come across a package that lists the application id of
    // the DLC without listing its depot id as such.
    //
    // Since we know which DLC the depot belongs to (there is just
    // one depot per DLC in MW2), we can check whether the account
    // owns the corresponding application in this case. Note that
    // DepotDownloader deals with much the same issue by looking
    // for the id in both the appids and depotids sections of the
    // package (see AccountHasAccess()).
    //
    // For the base game depots we require the depot itself to be
    // covered by one of the licenses. Knowing that the account owns
    // the multiplayer application tells us little about whether it
    // has access to the particular language of the game that we
    // intend to install.
    //
    // Note that this is as much as we can establish from the
    // ownership information. Whether Steam will actually let us
    // download the pinned manifest is something we will find out
    // later when we try to obtain it.
    //
    const has = owns.owns_depot (p.depot) ||
                (p.dlc !== null && owns.owns_app (p.dlc));

    if (!has)
    {
      // Bail out if we are missing one of the base game depots.
      //
      // There is little point in proceeding with the rest of the
      // selection in this case since we would end up with a set
      // of depots from which the downloader cannot put together
      // a usable installation.
      //
      // Note that by this point we may have established that the
      // account has access to some of the other base game depots.
      // The selection is only of interest to the caller if we
      // manage to get all of them.
      //
      // @@ We currently use null to indicate to the caller that
      //    the account does not own the game for our purposes.
      //    If it turns out that some of the regional versions of
      //    MW2 don't give access to the English depots, we will
      //    probably want to distinguish this case so that we can
      //    explain to the user why we cannot install the game
      //    they quite legitimately own.
      //
      if (p.dlc === null)
        return null;

      // A missing DLC depot, on the other hand, is quite normal.
      // The user may have purchased just the base game and we
      // should be able to install IW4x with what they have.
      //
      // Note that we skip the depot before accounting for its size
      // below. Otherwise we could end up asking the user to make
      // room for content that we are never going to download.
      //
      continue;
    }

    // At this point we have established that this depot should be
    // accessible to the account and can include it in the installation.
    //
    // From here on the fact that a depot happens to contain DLC is
    // of no interest to the downloader. All it needs to know is which
    // depot to download and which version of it we expect to find in
    // the resulting installation.
    //
    // Note that we take the manifest id from the same entry as the
    // size. If at some point we start selecting manifests dynamically
    // (say, depending on the version of IW4x being installed), we will
    // need to arrange for the corresponding size to come from there
    // as well.
    //
    depots.push ({depot: p.depot, manifest: p.manifest, size: p.size});
    size += p.size;
  }

  // If we made it this far, then we have access to every depot that
  // is necessary to install the base game and have included whatever
  // DLC the account happens to own.
  //
  // The caller can now use the size to work out where the installation
  // will fit and eventually pass the selection to the downloader.
  // There should be no need to revisit the question of which depots
  // to install at that point.
  //
  return {depots, size};
}
