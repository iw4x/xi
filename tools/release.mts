// Make a Velopack release of Xi for the platform we are running on.
//
// The idea here is that by the time we get to this script, Forge has
// produced what is essentially an unpacked installation of Xi. What
// remains is to turn this into something that we can distribute to
// the user and that Velopack can subsequently update.
//
// The result is placed in out/releases/<channel>/ and includes the
// package with which the user installs Xi for the first time (an
// AppImage on Linux and an installer on Windows). The rest of the
// directory is what we need to make available on the CDN for the
// installed instances of Xi to be able to update themselves.
//
// Normally this script is run as part of npm run release, which takes
// care of producing the Forge package first. If we already have the
// package and just want to redo the Velopack part, then we can run it
// directly:
//
// node tools/release.mts
//
// Note that vpk is a .NET tool which we expect to find in PATH (see
// Containerfile for how we arrange this in the development image).
//
// On Windows we may need to sign some of the files that vpk itself
// produces as part of making the release. So we leave the signing to
// vpk, which can get its signing options from the environment. This
// way we don't have to know anything about how the signing is set up
// on the machine making the release.
//
import {
  execFileSync,
} from "node:child_process";

import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  semantic_version,
} from "./version.mts";

// The platform-specific part of the arrangement between this script,
// the Forge configuration, and the Velopack client in Xi.
//
// One thing that is perhaps a bit confusing here is the use of the
// term channel. As far as Velopack is concerned, releases for different
// platforms belong to different channels. So we have a linux channel
// and a win channel, both of which can have a release with the same
// version.
//
// We use Velopack's default channel names so that the client will look
// for updates in the appropriate channel without us having to specify
// it when constructing the update manager.
//
// The package and executable names, on the other hand, come from the
// Forge configuration and need to be kept in sync with it.
//
interface platform
{
  readonly channel:    string;
  readonly package:    string;
  readonly executable: string;
}

// For now we only make x86_64 releases.
//
// @@ If we start making releases for other architectures, we will
//    probably want to revisit how we derive the channel name. In
//    particular, we cannot have two packages for different architectures
//    with the same version in the same channel and expect the client to
//    know which one to download.
//
const platforms: Readonly<Record<string, platform>> = {
  linux: {channel: "linux", package: "Xi-linux-x64", executable: "xi"},
  win32: {channel: "win",   package: "Xi-win32-x64", executable: "xi.exe"},
};

const feed_root = "https://cdn.iw4x.io/xi/";

function
vpk (args: readonly string[]): void
{
  // There is little we can do with the output of vpk programmatically.
  // And whoever is making the release will probably want to see what
  // vpk is doing as it is doing it (making a delta, for example, can
  // take a fair amount of time).
  //
  // So let vpk write directly to our standard streams and let
  // execFileSync() deal with the unsuccessful exit case by throwing.
  // In particular, we don't want to proceed to making a release if
  // we failed to download the previous one.
  //
  execFileSync ("vpk", args, {stdio: "inherit"});
}

// Prepare an AppDir from the directory produced by Forge and return
// its path.
//
// Velopack can make an AppImage from a directory containing the
// application files, in which case it takes care of arranging these
// files into an AppDir. It can take an AppDir that we have prepared
// ourselves, which is what we do here since there are a few things
// we want to have control over (in particular, see AppRun).
//
function
make_appdir (pkg: string): string
{
  const d = join ("out", "Xi.AppDir");

  // Start with an empty directory since there could be an AppDir left
  // over from a previous invocation of this script.
  //
  // Note that copying the new package over the old one would be
  // insufficient here. Consider, for example, a dependency that we
  // have removed since the last release. Any files that belonged to
  // this dependency would still be in the AppDir and would make it
  // into the new release.
  //
  rmSync (d, {recursive: true, force: true});

  // The convention in an AppDir is to have something resembling the
  // filesystem hierarchy of an installed application under usr/.
  //
  // In our case we put the entire Forge package under usr/bin/. The
  // reason for doing it this way is that the Electron executable
  // expects to find various parts of its distribution relative to
  // itself. So we can move the package as a whole into the AppDir
  // and leave the arrangement of the files within it to Forge.
  //
  // Note that we want to preserve any symbolic links exactly as they
  // occur in the package. By default cpSync() resolves the target of
  // a symbolic link when copying it, which could result in a link in
  // the AppImage referring to the directory on the machine where we
  // made the release.
  //
  mkdirSync (join (d, "usr"), {recursive: true});
  cpSync (pkg, join (d, "usr", "bin"), {recursive: true,
                                        verbatimSymlinks: true});

  // When the user runs the AppImage, its runtime mounts the image
  // and executes AppRun in the resulting directory. This gives us
  // an opportunity to do some setup before starting Electron (see
  // the comments in AppRun for details).
  //
  // Set the permissions explicitly since what matters here is that
  // the file in the resulting image is executable. We don't need
  // to rely on how the source file was checked out.
  //
  copyFileSync (join ("assets", "appimage", "AppRun"), join (d, "AppRun"));
  chmodSync (join (d, "AppRun"), 0o755);

  // The AppImage tooling expects to find the application's desktop
  // entry at the root of the AppDir. The icon referred to by this
  // entry is placed alongside it.
  //
  // There is another convention in AppImages whereby the icon can
  // be found under the well-known name .DirIcon. This allows tooling
  // interested in displaying the icon to obtain it without having
  // to interpret the desktop entry.
  //
  // We could make .DirIcon a symbolic link to xi.png, but seeing
  // that this is a fairly small file, there is little reason to
  // complicate things here.
  //
  copyFileSync (join ("assets", "appimage", "xi.desktop"),
                join (d, "xi.desktop"));
  copyFileSync (join ("assets", "xi.png"), join (d, "xi.png"));
  copyFileSync (join ("assets", "xi.png"), join (d, ".DirIcon"));

  return d;
}

function
main (): void
{
  // Figure out what kind of release we are making based on the
  // platform we are running on.
  //
  // For now the assumption is that we package Xi on the same platform
  // as the one for which we are making the release. This is also how
  // we invoke Forge prior to running this script.
  //
  const p = platforms[process.platform];

  if (p === undefined)
    throw new Error (`no release for ${process.platform}`);

  const args = process.argv.slice (2);

  if (args.some ((a) => a !== "--no-previous"))
    throw new Error (`invalid arguments: ${args.join (" ")}`);

  const previous = !args.includes ("--no-previous");

  // There are two places where the version of Xi ends up being
  // recorded. Electron gets it from the package.json that Forge
  // includes in the application and Velopack gets it from the
  // --packVersion option that we pass below.
  //
  // We want both to refer to the same release since some of the code
  // in Xi gets the application version from Electron and some of it
  // deals with versions as reported by Velopack. So we use the same
  // package.json from which Forge got its version when it packaged
  // the application.
  //
  // Note that this assumes package.json has not been modified in
  // between running Forge and running this script.
  //
  // @@ Perhaps we should obtain the version from the packaged
  //    application itself? This would require us to read package.json
  //    from app.asar but would make it impossible to inadvertently
  //    make a release with a version different from that of the
  //    application it contains.
  //
  const m: unknown = JSON.parse (readFileSync ("package.json", "utf8"));
  const v =
    typeof m === "object" && m !== null && "version" in m &&
    typeof m.version === "string"
      ? m.version
      : null;

  // Check the version before we go to the trouble of downloading
  // the previous release and preparing the package.
  //
  // Note that semantic_version() is the same check we use elsewhere
  // when dealing with release versions. We want a version that makes
  // sense to Xi by the time it appears in the update feed.
  //
  if (v === null || !semantic_version (v))
    throw new Error (`invalid version in package.json: ${String (v)}`);

  const pkg = join ("out", p.package);
  const out = join ("out", "releases", p.channel);

  // The output directory is a bit special in that vpk uses it as
  // both an input and an output directory when making a release.
  // In particular, it looks there for any previously made packages
  // that it can use to make a delta for the version being packaged.
  //
  // What we want to make a delta against is the version that the
  // user could have obtained from the CDN. A package left over from
  // a previous invocation of this script may never have made it
  // there (for example, we could have been testing the packaging
  // locally).
  //
  // So start with an empty directory and populate it with the
  // previous release from the CDN. Note that we only remove the
  // directory corresponding to the channel we are dealing with.
  //
  rmSync (out, {recursive: true, force: true});

  // Download the previous release. There is no need for us to
  // interpret the release feed here since vpk already knows how
  // to obtain everything it needs for making the next release
  // from it.
  //
  // One case we have to cater for is making the very first release
  // in a channel. There is no previous package in this case and
  // there is, in fact, no feed to download yet. This is what
  // --allowEmptyChannel is for. We can then proceed with making
  // the release and vpk will just produce the full package.
  //
  // Note that downloading over HTTP is sufficient for our purposes
  // here. Publishing the resulting release to the CDN is a separate
  // step and is outside the remit of this script.
  //
  if (previous)
    vpk (["download", "http",
          "--url",       `${feed_root}${p.channel}/`,
          "--channel",   p.channel,
          "--outputDir", out,
          "--allowEmptyChannel"]);

  // We now have everything we need to make the release.
  //
  // There are two names we give to Velopack here which serve
  // somewhat different purposes. The package id (xi) identifies
  // the application to Velopack and is something we expect to
  // remain the same for the lifetime of the application. The
  // package title (Xi) is the name that we would like the user
  // to see in the parts of the installation managed by Velopack.
  //
  // Changing the package id at some later point would have
  // implications for existing installations of Xi, so we keep
  // it independent of the names that Forge happens to use for
  // its output directories.
  //
  // On Windows the package produced by Forge is already in a
  // form suitable for passing to vpk. On Linux we need to do
  // a bit more work to get the AppImage that we want (see
  // make_appdir() above). From this point on it is up to vpk
  // to augment the application with what its updater needs
  // and produce the corresponding release files.
  //
  // Note that on Linux the icon is already part of the AppDir.
  // On Windows we pass the icon to vpk since it will be used
  // for the installer that vpk produces. The icon embedded in
  // xi.exe itself is taken care of by Forge.
  //
  vpk ([
    "pack",
    "--packId",      "xi",
    "--packTitle",   "Xi",
    "--packVersion", v,
    "--channel",     p.channel,
    "--mainExe",     p.executable,
    "--outputDir",   out,
    ...process.platform === "linux"
      ? ["--packDir", make_appdir (pkg)]
      : ["--packDir", pkg, "--icon", join ("assets", "xi.ico")],
  ]);
}

main ();
