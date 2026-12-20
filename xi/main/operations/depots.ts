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

// For the purposes of constructing an installation, we distinguish
// between the depots that have to be present in every installation and
// those whose inclusion depends on what we can establish about the
// Steam account.
//
// In particular, we need all the base depots and a single language
// depot to put together what we consider a complete installation of
// the base game. The DLC depots can be considered independently of
// one another and their inclusion is subject to ownership of the
// corresponding DLC application.
//
type depot_role =
  {readonly kind: "base"} |
  {readonly kind: "language"} |
  {readonly kind: "dlc"; readonly app: number};

// A depot at a particular manifest. In Steam terminology the manifest
// identifies a particular revision of the contents of a depot. By
// recording the manifest IDs here we can arrange for every installation
// of IW4x to be based on a known revision of MW2.
//
// We keep the total size of the files in the manifest here for a somewhat
// pragmatic reason. At the time we are asking the user where they would
// like to install the game, we would quite like to know whether there is
// sufficient space at the proposed location. Having the size here allows
// us to work this out without having to retrieve the manifests from
// Steam at that point.
//
// Note that the depot and manifest IDs, both integers as far as Steam
// is concerned, have different representations here. A manifest ID can
// occupy all 64 bits of an unsigned integer and so cannot in general be
// represented exactly by a JavaScript number.
//
// Seeing that we only ever need the manifest ID to refer to the manifest
// in question, there is little to be gained from converting it to a
// numerical representation in the first place. We therefore retain the
// decimal representation in which we obtained it from Steam.
//
interface pinned_depot
{
  readonly depot:    number;
  readonly manifest: string;
  readonly size:     number;
  readonly role:     depot_role;
}

// The depots listed in the multiplayer application's appinfo as of
// 2026-12-10. Each depot is pinned to the manifest associated with the
// public branch on that date.
//
// Note that the choice of depots is independent of the platform on
// which we are installing the game. In particular, on Linux we run
// the Windows version of IW4x under Proton. As far as the game content
// is concerned, there is no reason for the resulting installation to
// differ from one produced on Windows.
//
// There is a slight complication with the way the game content is
// distributed in that a fair amount of it is language-dependent.
// Steam distributes this part of the content in separate depots and
// we have to select one of them when constructing the installation.
//
// For the time being we prefer the English depot whenever the account
// has access to it. There are assumptions about the language of certain
// game assets in the IW4x server and, quite possibly, in some of the mods
// people run on it. It would seem prudent to retain some control over
// which version of these assets ends up in the installation until we
// have a better idea of how much of IW4x depends on this.
//
// Note that the table below describes the set of depots from which an
// installation may be constructed. Of the four language depots listed
// here we will install at most one. The last two depots correspond to
// the DLC and will only be included in the plan if the Steam account
// is entitled to their content (see select_depots() below).
//
// When changing the manifest ID of a depot, make sure to update its size
// at the same time. It is fairly easy for the two to get out of step
// since nothing about the manifest ID itself allows us to establish the
// size of the associated content. Such a discrepancy may go unnoticed
// until someone attempts an installation on a filesystem with relatively
// little free space.
//
// @@ Can an account that purchased a localized edition of MW2 access
//    the English depot? From the testing done so far, an account with
//    the English edition could download most of the other language
//    depots (with the exception of Japanese, if memory serves).
//    We still need to establish whether the reverse holds.
//
const base:     depot_role = {kind: "base"};
const language: depot_role = {kind: "language"};

const pinned_depots: readonly pinned_depot[] = [
  {depot: 10182, manifest: "4763212243329962648", size: 4342862075,
   role:  base},
  {depot: 10183, manifest: "7912706349157053103", size: 7752583665,
   role:  language},
  {depot: 10189, manifest: "928497548174604501",  size: 7830654740,
   role:  language},
  {depot: 10193, manifest: "8794395590069375614", size: 7779916422,
   role:  language},
  {depot: 10192, manifest: "2226474644407549761", size: 7708259413,
   role:  language},
  {depot: 10184, manifest: "5097141936470808264", size: 6378247,
   role:  base},
  {depot: 10195, manifest: "7626146015215533965", size: 353616082,
   role:  {kind: "dlc", app: 10195}},
  {depot: 10196, manifest: "2285673490395439658", size: 373547218,
   role:  {kind: "dlc", app: 10196}},
];

// Expose the depot IDs for use by the code concerned with establishing
// ownership. At that stage we are interested in what access the account
// has to the entire set of depots, irrespective of which of them will
// eventually make it into the installation plan.
//
export const pinned_depot_ids: readonly number[] =
  pinned_depots.map ((p) => p.depot);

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
  const lang = pinned_depots.find ((p) => p.role.kind === "language" &&
                                          owns.owns_depot (p.depot));

  if (lang === undefined)
    return null;

  const depots: depot_plan[] = [];
  let size = 0;

  for (const p of pinned_depots)
  {
    if (p.role.kind === "language" && p !== lang)
      continue;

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
                (p.role.kind === "dlc" && owns.owns_app (p.role.app));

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
      if (p.role.kind !== "dlc")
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
