import type {
  logger,
} from "../core/contract";

// Xi's own update is handled by Velopack. There is relatively little for
// us to do here since Velopack knows which release we are running and how
// to get from it to a newer one.
//
// Note that loading velopack involves loading its native module. We keep
// this confined to the composition root, which gives us access to the
// relevant parts of its update manager through the interface below. This
// leaves us with the policy for updating Xi, which we should be able to
// exercise without having to run an installed copy of Xi under Electron.
//

// A release that the update manager would like us to download.
//
// Note that there may be several packages involved in getting from the
// currently installed release to this one. We expect to be given the
// names of all the packages that the manager may download, including
// the full package in case downloading or applying the deltas fails.
//
// We keep the manager's description of the update around as an opaque
// value. Having decided that we are happy with the update, we can hand
// it back to the manager without having to know anything about its
// contents.
//
export interface update_offer<update>
{
  readonly version: string;
  readonly files:   readonly string[];
  readonly update:  update;
}

// A release that has already been downloaded and is waiting to be
// applied. Normally we will have downloaded it during a previous run
// of Xi and will discover it here the next time Xi is started.
//
// As with update_offer above, we only need to know enough about the
// release to decide whether we are prepared to proceed with it. The
// rest is passed back to the update manager when applying the release.
//
export interface pending_update<asset>
{
  readonly version: string;
  readonly file:    string;
  readonly asset:   asset;
}

export interface update_manager<update, asset>
{
  // Return the latest release if the manager considers it an update
  // to the currently installed release and null otherwise.
  //
  // Note that the comparison with the installed version happens on the
  // manager's side.
  //
  check (): Promise<update_offer<update> | null>;

  // Download the packages necessary to get to the offered release and
  // leave the resulting package in the packages directory for us to
  // apply at some later point.
  //
  download (u: update): Promise<void>;

  // See if there is a package left in the packages directory which the
  // manager considers ready to be applied. Return null if there is
  // nothing for us to do on this start.
  //
  pending (): pending_update<asset> | null;

  // Start the updater and arrange for it to wait for this process to
  // exit before replacing the installed release.
  //
  // Note that once this function has returned successfully it is up
  // to us to get out of the way. The updater will start the new Xi
  // with the specified arguments once it is done.
  //
  apply (a: asset, args: readonly string[]): void;
}

// Return true if the name is a plain package file name (that is, a
// single path component with the .nupkg extension).
//
// The reason we care about this is that Velopack takes the file name
// from the release feed and joins it onto the packages directory when
// deciding where to download the package. If the feed were to specify
// a name such as ../foo.nupkg, then we could end up writing the package
// outside of the directory we set aside for this purpose.
//
export function
plain_package (n: string): boolean
{
  // We only expect a file name here, so there seems to be little reason
  // to permit anything that could be interpreted as part of a path.
  //
  // Note that we check for both kinds of directory separators regardless
  // of the platform we are running on. On Windows we have to watch out
  // for the colon as well since, for example, C:foo.nupkg is a valid
  // drive-relative path without any directory separators in it.
  //
  // Requiring the .nupkg extension takes care of the special directory
  // entries "." and ".." without having to check for them separately.
  //
  // @@ Should we check for the other peculiarities of Windows file names
  //    here (in particular, the reserved device names)? For now we are
  //    concerned with the name being a single path component.
  //
  return /^[^/\\:\0]+\.nupkg$/.test (n);
}

// The layout of a running AppImage as packaged by Velopack.
//
// There are two places of interest to us here. There is the AppImage
// file on the user's filesystem, which is what the updater will
// eventually replace, and there is the mounted image from which Xi
// is currently running.
//
// The packages directory is outside of the image and is somewhere we
// arrange for Velopack to be able to write to.
//
export interface appimage_location
{
  readonly appimage: string;
  readonly binaries: string;
  readonly updater:  string;
  readonly manifest: string;
  readonly packages: string;
}

// Given the path to the running executable, work out where Velopack's
// files are in the mounted AppImage. Return null if the executable's
// path does not look like one Velopack would recognize.
//
export function
locate_appimage (exe: string,
                 appimage: string,
                 packages: string): appimage_location | null
{
  // Follow the same logic as Velopack when locating the binaries
  // directory. In particular, it takes the first occurrence of
  // /usr/bin/ in the executable's path to be the one belonging to
  // the AppImage.
  //
  // This is worth keeping in sync with Velopack since otherwise we
  // could end up looking for its files in one directory and have
  // Velopack itself operate on another.
  //
  const i = exe.indexOf ("/usr/bin/");

  if (i < 0)
    return null;

  // We need the path up to and including usr/bin, without the
  // trailing slash or whatever comes after it in the executable's
  // path.
  //
  const b = exe.slice (0, i + "/usr/bin".length);

  // Both UpdateNix and sq.version are placed in usr/bin when Velopack
  // packs the AppImage, so we can work out their locations now that
  // we know where this directory is.
  //
  // Note that the path to the AppImage file itself is something we
  // have to be told by the caller. The path to the running executable
  // only tells us where the image has been mounted and there is no
  // way to derive the original file's location from it.
  //
  return {
    appimage,
    binaries: b,
    updater:  `${b}/UpdateNix`,
    manifest: `${b}/sq.version`,
    packages,
  };
}

// See if there is a newer release of Xi and, if so, download it for
// the next start of Xi to apply.
//
// From the point of view of the rest of Xi, updating Xi itself is
// something we do on a best-effort basis. A failure to download an
// update should leave the user able to carry on with whatever they
// started Xi to do. So we log any such failure and try again the next
// time Xi is started.
//
export async function
download_update<update, asset> (m: update_manager<update, asset>,
                                log: logger): Promise<string | null>
{
  try
  {
    // See what the update manager has found for us. At this point
    // the manager has already established whether the release is
    // newer than the one we are running and what would be involved
    // in downloading it.
    //
    const o = await m.check ();

    if (o === null)
    {
      log.debug ("xi is up to date");
      return null;
    }

    // Before letting Velopack get on with the download, check the
    // names of all the packages it may end up writing (see
    // plain_package() above for the rationale).
    //
    // Note that knowing which package Velopack intends to download
    // first is of little help here. It may start with a delta and
    // later decide that it needs the full package, by which point
    // we will have relinquished control over the download.
    //
    // So we check all the names up front and refuse the update if
    // we find one we are unhappy with. There is probably something
    // wrong with the release feed in this case and knowing which
    // name caused us to refuse the update should be sufficient to
    // investigate it.
    //
    const bad = o.files.find ((f) => !plain_package (f));

    if (bad !== undefined)
    {
      log.warn ("refusing xi update", {version: o.version, file: bad});
      return null;
    }

    // At this point we have checked the names of the files Velopack
    // may write and can hand its description of the update back to
    // it. How it gets from the installed release to the offered one
    // is entirely its business.
    //
    // Note that there is nothing to be done with the downloaded
    // package here. We leave it where Velopack puts it and let
    // apply_pending() pick it up the next time Xi is started. This
    // way there is no need to interrupt the user's current session
    // just to apply an update to Xi.
    //
    log.info ("downloading xi update", {version: o.version});
    await m.download (o.update);
    log.info ("downloaded xi update", {version: o.version});

    return o.version;
  }
  catch (e)
  {
    // There is little we can do about a failure here other than
    // record it in the log. In particular, we don't know how far
    // Velopack got with the download and leave it to figure out
    // what can be reused the next time we try.
    //
    log.error ("unable to update xi", e);
    return null;
  }
}

// See if there is an update waiting to be applied and, if there is,
// start the updater. Return true if the caller needs to terminate
// the current instance of Xi for the update to proceed.
//
// The idea is to do this sufficiently early during startup that there
// is little for us to undo should we discover that we need to exit
// and start again.
//
export function
apply_pending<update, asset> (m: update_manager<update, asset>,
                              args: readonly string[],
                              log: logger): boolean
{
  try
  {
    // Ask the manager if there is anything left for us to apply from
    // a previous run of Xi. Note that the fact that there are packages
    // in the packages directory doesn't necessarily mean there is an
    // update to apply. The manager knows which of these, if any, is
    // a pending update.
    //
    const p = m.pending ();

    if (p === null)
      return false;

    // It may seem somewhat redundant to check the package's name
    // here seeing that we have already checked it before downloading
    // the package (see download_update() above).
    //
    // There is potentially quite some time between the two operations,
    // though, and we have no way of knowing that the package we are
    // being offered now came from a download that went through that
    // check. For example, it could have been downloaded by an older
    // version of Xi which did things differently.
    //
    // Since Velopack will again use this name to construct the path
    // to the package when applying the update, we repeat the check
    // here.
    //
    if (!plain_package (p.file))
    {
      log.warn ("refusing xi update", {version: p.version, file: p.file});
      return false;
    }

    // Arrange for the updater to replace the currently installed
    // release as soon as we are out of the way.
    //
    // Note that we pass along the arguments with which we would like
    // the new Xi to be started so that, as far as possible, it can
    // carry on with the invocation that brought us here.
    //
    log.info ("applying xi update", {version: p.version});
    m.apply (p.asset, args);

    // At this point the updater has been started and is presumably
    // waiting for us to exit. It is now the caller's responsibility
    // to terminate Xi without proceeding any further with startup.
    //
    return true;
  }
  catch (e)
  {
    // If we couldn't arrange for the update to be applied, let the
    // current Xi finish starting. There seems to be little point in
    // depriving the user of a working Xi just on account of there
    // being a newer release that we couldn't install.
    //
    log.error ("unable to apply xi update", e);
    return false;
  }
}
