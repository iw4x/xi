import {
  execFile,
  spawn,
} from "node:child_process";

import {
  realpathSync,
} from "node:fs";

import {
  access,
  chmod,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";

import {
  homedir,
} from "node:os";

import {
  basename,
  dirname,
  join,
} from "node:path";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import {
  promisify,
} from "node:util";

import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  safeStorage,
  screen,
  session,
  shell,
} from "electron";

import gsap from "gsap";

import SteamUser from "steam-user";

import {
  HttpSource,
  UpdateManager,
  VelopackApp,
} from "velopack";

import {
  channels,
} from "./shared/channel";

import {
  contract_error,
  unreachable,
} from "./shared/contract-error";

import {
  main_machine,
} from "./main/core/machine";

import {
  play_boot,
  play_machine,
} from "./main/core/play";

import {
  boot,
} from "./main/core/step";

import type {
  fetch_function,
} from "./main/services/cdn";

import {
  copy_synced,
} from "./main/platform/atomic-file";

import {
  channel,
} from "./main/ipc/channel";

import {
  make_run,
} from "./main/operations/run";

import {
  list_drives,
  node_drives_io,
} from "./main/platform/drives";

import {
  make_steam_process,
} from "./main/platform/steam-process";

import {
  find_steam_root,
} from "./main/platform/steam-root";

import {
  make_companion_active,
} from "./main/platform/companion";

import {
  is_steam_deck,
  run_to_end,
  start_detached,
  steam_process_running,
  which,
} from "./main/platform/process";

import {
  to_url,
  same_page,
} from "./main/platform/page-url";

import {
  runtime,
} from "./main/runtime/runtime";

import {
  http_cdn,
} from "./main/services/cdn";

import {
  make_clock,
} from "./main/services/clock";

import {
  file_credential_store,
} from "./main/services/credentials";

import {
  json_logger,
  open_log_file,
  stderr_sink,
} from "./main/services/log";

import {
  apply_pending,
  download_update,
  locate_appimage,
} from "./main/services/self-update";

import {
  file_shortcuts,
} from "./main/services/shortcuts";

import {
  steam_sessions,
} from "./main/services/steam";

import {
  file_steam_library,
} from "./main/services/steam-library";

import {
  file_store,
} from "./main/services/store";

import {
  file_tree,
} from "./main/services/tree";

import type {
  IpcMainEvent,
  Session,
  WebContents,
} from "electron";

import type {
  UpdateInfo,
  VelopackAsset,
  VelopackLocatorConfig,
} from "velopack";

import type {
  presentation,
} from "./shared/message";

import type {
  secret,
} from "./shared/secret";

import type {
  encryptor,
  logger,
  session_id,
} from "./main/core/contract";

import type {
  event,
} from "./main/core/event";

import type {
  close_after,
} from "./main/core/state";

import type {
  client,
} from "./shared/view";

import type {
  boot_mode,
} from "./main/core/step";

import type {
  install_xi_deps,
} from "./main/operations/install-xi";

import type {
  pending_update,
  update_manager,
  update_offer,
} from "./main/services/self-update";

import type {
  client_id,
} from "./main/services/shortcuts";

import type {
  steam_client,
  steam_client_events,
  steam_client_options,
} from "./main/services/steam";

import type {
  client_art,
} from "./main/services/steam-library";

// The composition root of the main process. This is where we put together
// the actual implementation of Xi using the interfaces that the rest of the
// main process works in terms of.
//
// The idea is to keep the particulars of running under Electron here. For
// example, the credential store needs a means of encrypting a string using
// the facilities provided by the system. It has no reason to know that we
// happen to be using Electron's safeStorage for this.
//
// The same arrangement allows us to exercise the machine and its operations
// without starting Electron (and, for that matter, without having an actual
// Steam session or an installation of the game).
//

// These are supplied by the forge webpack plugin. In particular, the URL
// of the page depends on how we are running Xi, so use the supplied value
// both when loading the page and when establishing where a message came from.
//
declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

// Whether this is the build that the end-to-end tests run (see
// forge.config.mts). It is a constant that webpack substitutes, so in the
// release build the branches it guards are gone, along with the fakes in
// testing/ that only those branches load.
//
declare const XI_TEST: boolean;

type platform = "win32" | "linux";

const cdn_root = "https://cdn.iw4x.io/";

// The page we send the user to from Get help on the error page. Note that
// we keep the URL here, on the main process side of things, since opening
// a URL involves asking the system to do something on behalf of the page.
//
// This is the only external URL that a request from the renderer is allowed
// to open.
//
const help_url = "https://forum.iw4x.io/";

function
harden_web_contents (wc: WebContents): void
{
  // The page has no business opening another Electron window. There is
  // one case where we use a request to open a window, namely the link to
  // the forum, which we handle by asking the system to open the known URL
  // in the user's browser.
  //
  // Note that we compare the entire URL here. There is no need for the
  // renderer to be able to supply a URL on the same host, for example.
  // And having handled the request ourselves, we still need to tell
  // Electron to deny the creation of the window.
  //
  wc.setWindowOpenHandler ((d) =>
  {
    if (d.url === help_url)
      shell.openExternal (help_url).catch (() => {});

    return {action: "deny"};
  });

  // Once we have loaded the page, we expect it to stay there for the
  // lifetime of the window. Moving from one view of Xi to another is
  // something the page does internally and does not involve navigating
  // the web contents.
  //
  // In particular, we don't want a page to which we have made the preload
  // interface available to be able to navigate itself to some other
  // document. The initial loadURL() below is initiated by the main
  // process and is unaffected by these handlers.
  //
  wc.on ("will-frame-navigate", (e) => {e.preventDefault ();});
  wc.on ("will-redirect",       (e) => {e.preventDefault ();});

  // We have no use for an embedded web contents either. Keep this here
  // in addition to disabling the webview tag when creating the window
  // (see open_window()).
  //
  wc.on ("will-attach-webview", (e) => {e.preventDefault ();});
}

function
harden_session (s: Session): void
{
  // There is nothing that the renderer needs from Chromium's permission
  // machinery. In particular, the fact that we are running a desktop
  // application should not translate into the page being able to obtain
  // access to some facility of the system through a browser API.
  //
  // Note that Electron can check a permission without going through the
  // request handler. We need to give the same answer in both cases.
  //
  s.setPermissionRequestHandler ((_wc, _p, cb) => {cb (false);});
  s.setPermissionCheckHandler (() => false);

  // Note that some of the permissions are handled separately by
  // Electron and won't go through the handlers installed above. We deny
  // these as well, using whatever constitutes a refusal for the
  // particular handler.
  //
  s.setDevicePermissionHandler (() => false);
  s.setDisplayMediaRequestHandler ((_r, cb) => {cb (null);});

  // All the downloading that Xi does is done by the main process as part
  // of an operation. There is no reason for the renderer to be able to
  // initiate a Chromium download and have it write something to disk.
  //
  s.on ("will-download", (e) => {e.preventDefault ();});
}

// Return the platform on which we are running.
//
// The rest of the implementation can assume that it is dealing with one
// of the two supported platforms once we have obtained this value.
//
function
current_platform (): platform
{
  const p = process.platform;

  // Bail out here if we somehow managed to start Xi on a platform for
  // which we have no implementation. Trying to carry on would, among
  // other things, result in our using the Linux filesystem conventions
  // on an arbitrary platform.
  //
  if (p !== "win32" && p !== "linux")
    throw new Error (`unsupported platform ${p}`);

  return p;
}

// Return the per-user directory in which the platform expects applications
// to keep their local data.
//
// Note that this is distinct from Electron's notion of userData. Some of
// what we install is meant to be found by the desktop independently of Xi
// (for example, the icons referred to by the desktop entries).
//
function
data_home (p: platform): string
{
  const env = process.env;
  const d   = p === "win32" ? env["LOCALAPPDATA"] : env["XDG_DATA_HOME"];

  // Respect the location configured for the user, if any. In particular,
  // an empty XDG_DATA_HOME has the same meaning as an unset one.
  //
  if (d !== undefined && d !== "")
    return d;

  // Fall back on the customary location relative to the user's home.
  //
  // @@ Should probably disregard a relative XDG_DATA_HOME as well (the
  //    XDG specification requires this to be an absolute path).
  //
  return p === "win32"
    ? join (homedir (), "AppData", "Local")
    : join (homedir (), ".local", "share");
}

// Return the directory in which we can install application menu entries
// for the current user.
//
function
menu_directory (p: platform): string
{
  // On Windows this is the Programs directory under the user's roaming
  // application data directory. The shortcuts service will make the IW4x
  // folder within it.
  //
  // On Linux the desktop looks for per-user desktop entries in the
  // applications subdirectory of the XDG data home.
  //
  return p === "win32"
    ? join (app.getPath ("appData"),
            "Microsoft", "Windows", "Start Menu", "Programs")
    : join (data_home (p), "applications");
}

// Return the path to Xi that we should put into a shortcut.
//
// The interesting bit here is that the path of the executable we are
// currently running is in general unsuitable for this purpose. The
// shortcut has to remain usable after Xi has been updated and after
// the current process has gone away.
//
function
xi_path (p: platform): string
{
  const e = process.execPath;

  // There is no installed executable to speak of when running the
  // application from the source tree.
  //
  // @@ What we return in this case is the Electron executable, which
  //    will need the application's path to be able to start Xi. For now
  //    this suffices for exercising the creation of the shortcuts.
  //
  if (!app.isPackaged)
    return e;

  // The executable of a Velopack-installed application lives in the
  // current/ subdirectory of the installation. Velopack replaces this
  // directory during an update and provides a stub of the same name
  // alongside it which starts the current version of the application.
  //
  // It is the latter that we want the shortcut to refer to.
  //
  if (p === "win32")
    return join (dirname (dirname (e)), basename (e));

  // The situation with the AppImage is similar in that the executable
  // we are running is inside a mount which will go away when the
  // application exits. The AppImage runtime tells us the path of the
  // file it mounted in APPIMAGE.
  //
  // Note that when installing Xi from an AppImage, the value we obtain
  // here may still refer to the downloaded AppImage. We won't proceed
  // with the installation of the game in that process (see
  // boot_mode_of()).
  //
  return process.env["APPIMAGE"] ?? e;
}

// Return the directory containing the resources that are shipped alongside
// the application by forge (see the packaging configuration).
//
function
resources_directory (): string
{
  // Keep the layout within the directory the same in both cases so that
  // the code consuming the resources need not know how Xi was started.
  //
  return app.isPackaged
    ? process.resourcesPath
    : join (app.getAppPath (), "assets");
}

// Load the artwork that we use when integrating the clients with the
// user's desktop and Steam library.
//
async function
load_artwork (): Promise<ReadonlyMap<client_id, client_art>>
{
  const dir = join (resources_directory (), "artwork");

  const r = new Map<client_id, client_art> ();

  // There is a complete set of artwork for each client, and the files
  // belonging to a client are distinguished by a common prefix. Keep
  // the knowledge of this naming scheme here where we deal with the
  // layout of the packaged resources.
  //
  for (const c of ["iw4x", "iw4x-mm"] as const)
  {
    const read = (k: string): Promise<Uint8Array> =>
      readFile (join (dir, `${c}-${k}.png`));

    // There is no dependency between these reads, so may as well start
    // them all at once.
    //
    // Note that a missing image here is a problem with the Xi package.
    // We let the error propagate out of main() since there is nothing the
    // user can do about it as part of installing the game.
    //
    const [icon, wide, cover, hero, logo] = await Promise.all (
      [read ("icon"), read ("wide"), read ("cover"), read ("hero"),
       read ("logo")]);

    r.set (c, {icon, wide, cover, hero, logo});
  }

  // We keep the images in memory for the lifetime of Xi. Apart from
  // being fairly small, they won't change underneath us as we are
  // performing an operation.
  //
  return r;
}

// Return the client specified with --play, if any. Return null if there
// is no such argument or we don't recognize the client specified with it.
//
// The arguments used by the shortcuts are part of the command line
// interface of Xi and are kept in the form in which we expose them there.
// Convert the client name to the corresponding machine value here.
//
function
play_client_of (argv: readonly string[]): client | null
{
  // We use the same function for the initial command line and for a
  // command line forwarded to us by Electron from another instance.
  // Looking for the option means that we don't need to know how many
  // arguments Electron has put in front of it.
  //
  const i = argv.indexOf ("--play");

  // A missing argument after --play gives us undefined here, which we
  // handle in the same way as an unrecognized client.
  //
  // @@ Perhaps we should diagnose an incorrect --play invocation at
  //    some point. For now we end up in the normal Xi window.
  //
  switch (i < 0 ? undefined : argv[i + 1])
  {
    case "iw4x":    return "iw4x";
    case "iw4x-mm": return "iw4x_mm";
    default:        return null;
  }
}

// Return the resolved path of a file, if we can obtain it.
//
// We use this to establish whether the AppImage we are running from is
// the one that we regard as installed. Note that this happens before we
// let Electron get ready (see main()), which is why it is synchronous.
//
function
real_path (path: string): string | null
{
  try
  {
    return realpathSync (path);
  }
  catch
  {
    // The usual reason for ending up here is that the file does not
    // exist. This is quite normal the first time the user runs Xi.
    //
    // @@ Note that we currently make no distinction between a missing
    //    file and an inaccessible one. Both will be treated as the
    //    absence of an installed Xi by boot_mode_of().
    //
    return null;
  }
}

// Establish in what capacity the current process is running.
//
// On Windows the installation of Xi itself is taken care of before we
// get to run. On Linux the user can start a downloaded AppImage directly,
// in which case installing Xi is something that Xi has to do itself.
//
// Once we have installed it, we want subsequent work to happen in the
// installed copy so that we have a predictable location from which Xi
// runs.
//
function
boot_mode_of (p: platform, installed: string): boot_mode
{
  const a = process.env["APPIMAGE"];

  // The distinction between an installed Xi and one that is about to
  // install itself only applies to the packaged Linux application when
  // started by the AppImage runtime.
  //
  // For the purposes of the machine, treat the other ways of starting
  // Xi as starting the installed application. This includes running
  // from the source tree.
  //
  if (p !== "linux" || !app.isPackaged || a === undefined)
    return {kind: "installed"};

  // Resolve the paths before comparing them. The user could have started
  // the installed AppImage through a symbolic link, for example, in
  // which case comparing the paths as supplied to us would result in
  // trying to hand over to the very AppImage we are running from.
  //
  const i = real_path (installed);

  if (i !== null && i === real_path (a))
    return {kind: "installed"};

  // So we are running from an AppImage somewhere else on the system,
  // presumably the one that the user has downloaded.
  //
  // If there is already an installed copy, let it take over. Among
  // other things, this means the user can inadvertently start an older
  // downloaded copy without replacing a newer installed one.
  //
  // We only need to go through the installation of Xi if we have no
  // installed copy to hand over to.
  //
  return i !== null
    ? {kind: "hand_over"}
    : {kind: "install_xi", destination: installed};
}

// The location of the update feed depends on the platform we are running
// on. The last component of the URL corresponds to the channel name
// that Velopack uses by default on that platform (see tools/release.mts
// for the other end of this arrangement).
//
// Note that we need the trailing slash here since Velopack resolves the
// names of the files making up the feed relative to this URL. Without
// the slash we would end up looking for them one directory up.
//
const feeds: Readonly<Record<platform, string>> = {
  linux: "https://cdn.iw4x.io/xi/linux/",
  win32: "https://cdn.iw4x.io/xi/win/",
};

// Note that the timeout in Velopack's HTTP source applies to the entire
// request, which in the case of downloading a full package (currently
// about 130 MB) can take a fair amount of time on a slow connection.
//
// Allow an hour, which should be sufficient on a connection that sustains
// about 300 kbit/s. There is little harm in being generous here since the
// download happens in the background. If we still run out of time, we
// will have another opportunity to download the update the next time Xi
// is started.
//
const velopack_timeout_ms = 60 * 60 * 1000;

type velopack_manager = update_manager<UpdateInfo, VelopackAsset>;

// Initialize Velopack for the running instance of Xi and, if this is an
// installation that Velopack can update, return the corresponding update
// manager.
//
// Note that on Windows we have to do this early enough for Velopack to
// handle the invocation of Xi by its installer (which is one of the ways
// we can end up here). On Linux we have a bit more work to do since we
// arrange for the installation of the AppImage ourselves.
//
function
start_velopack (p: platform,
                appimage: string | null,
                packages: string): velopack_manager | null
{
  // On Windows we can leave it to Velopack to figure out where things
  // are since it was Velopack that put them there in the first place.
  //
  // On Linux the arrangement is somewhat different. In particular, the
  // directory in which we keep the downloaded packages is specific to
  // the user running Xi. Velopack would otherwise use a location shared
  // by all the users of the machine. Seeing that each user has a separate
  // installation of Xi, it makes sense for the packages associated with
  // that installation to be kept separately as well.
  //
  let loc: VelopackLocatorConfig | undefined;

  if (p === "linux")
  {
    // The appimage argument is only supplied if the AppImage we are
    // running is the installed copy of Xi. In particular, the mere
    // fact that we are running out of an AppImage does not mean that
    // we have an installation that we should be looking after.
    //
    // Consider the case where the user already has Xi installed and
    // starts another copy of it from their Downloads directory. If
    // we were to initialize Velopack in this copy, we could end up
    // operating on the packages belonging to the installed copy.
    // It is up to the latter to look after its updates.
    //
    if (appimage === null)
      return null;

    // Work out the locations that Velopack needs to know about. Note
    // that process.execPath in this case refers to the executable
    // inside the mounted AppImage, whereas appimage refers to the
    // file on disk from which it was mounted.
    //
    // Velopack will eventually need to replace the latter. The former
    // is only available for as long as the current AppImage is mounted.
    //
    const l = locate_appimage (process.execPath, appimage, packages);

    // It is possible for us to be running out of an AppImage that was
    // produced by some other means. In this case there will be no
    // Velopack updater in the image and there is nothing we can do
    // here.
    //
    if (l === null)
      return null;

    // Supply the locator explicitly so that both VelopackApp and the
    // update manager below operate on the same installation.
    //
    // Note that from Velopack's point of view this is a portable
    // installation, which is what we want for an AppImage. The fact
    // that Xi requires the AppImage to be installed is something we
    // deal with separately.
    //
    loc = {
      RootAppDir:       l.appimage,
      UpdateExePath:    l.updater,
      PackagesDir:      l.packages,
      ManifestPath:     l.manifest,
      CurrentBinaryDir: l.binaries,
      IsPortable:       true,
    };
  }

  // By default Velopack will try to apply an update left over from a
  // previous run as part of its startup processing.
  //
  // The problem with letting it do this is that at this point we don't
  // yet know whether we are going to be the instance of Xi that stays
  // running. There could already be another instance running to which
  // we are about to hand over.
  //
  // So leave the downloaded update where it is for now. Once we have
  // established that we are the instance responsible for the
  // installation, we can see about applying it (see apply_pending()).
  //
  const a = VelopackApp.build ().setAutoApplyOnStartup (false);

  // We have to run this part of Velopack before constructing the update
  // manager. In particular, on Windows the invocation of Xi could be
  // part of the installation itself, in which case Velopack needs an
  // opportunity to handle it before we proceed with the normal startup
  // of the application.
  //
  // Note that Velopack writes its diagnostics to velopack_xi.log in the
  // temporary directory. There is a provision for supplying a logger
  // via setLogger() which would have been a convenient way to get these
  // diagnostics into Xi's log.
  //
  // In 1.2.161, as far as we can tell, the native side never supplies
  // the logger with the channel on which it is supposed to call back
  // into JavaScript. So for now we let Velopack do its logging.
  //
  // @@ Revisit this when updating Velopack.
  //
  (loc === undefined ? a : a.setLocator (loc)).run ();

  // At this point it is still possible that we are running a copy of
  // Xi that Velopack cannot update. The most common case during
  // development would be running Xi out of the package produced by
  // Electron Forge, before it has gone through vpk.
  //
  // We would like such a copy to behave in much the same way as the
  // installed one, except that there is no provision for updating it.
  // Unfortunately, we only find out whether Velopack considers the
  // current installation suitable for updating by trying to construct
  // its update manager, which can throw.
  //
  let m: UpdateManager;

  try
  {
    // Use the version of Xi that is making the request in the user
    // agent. This should be useful when looking at requests to the CDN,
    // especially if we ever need to figure out what an older version
    // of Xi is doing with a feed produced by a newer version of vpk.
    //
    // Note that we pass the locator here as well. Supplying it to
    // VelopackApp above does not arrange for a subsequently constructed
    // update manager to use it.
    //
    m = new UpdateManager (
      new HttpSource (feeds[p],
                      {Headers: [{Name:  "User-Agent",
                                  Value: `Xi/${app.getVersion ()}`}],
                       TimeoutMilliseconds: velopack_timeout_ms}),
      undefined,
      loc);
  }
  catch
  {
    // Assume this is a copy of Xi which Velopack cannot update and
    // proceed without the update manager. There should be an indication
    // of what went wrong in Velopack's log.
    //
    // @@ Note that we can end up here for reasons other than the copy
    //    of Xi not being installed. Perhaps we should distinguish
    //    these cases if Velopack gives us a reasonable way to do so.
    //
    return null;
  }

  // Adapt the manager to the interface used by the rest of the update
  // implementation. The idea is to keep the knowledge of how Velopack
  // goes about updating an application here and let the code dealing
  // with the lifetime of Xi work in terms of an update that is available
  // and, eventually, one that is ready to be applied.
  //
  return {
    check: (): Promise<update_offer<UpdateInfo> | null> =>
      // Velopack has already worked out how to get from the currently
      // installed version to the version advertised by the feed. It
      // gives us the full release of the latter, together with any
      // delta packages it can use to get there.
      //
      // Note that the version we are interested in is that of the
      // target full release. There could be several deltas involved
      // in getting there, some of which may correspond to intermediate
      // versions of Xi.
      //
      // Include the name of the full package in the offer since
      // Velopack may have to fall back to downloading it. We leave the
      // actual choice of what to download to Velopack and retain its
      // UpdateInfo so that it can act on the result of this particular
      // check when we get around to downloading the update.
      //
      m.checkForUpdatesAsync ().then ((i) => i === null ? null : {
        version: i.TargetFullRelease.Version,
        files:   [i.TargetFullRelease.FileName,
                  ...i.DeltasToTarget.map ((d) => d.FileName)],
        update:  i,
      }),

    // Note that this leaves the running installation alone. Once
    // Velopack has finished downloading and preparing the update, we
    // can apply it at a point in the lifetime of Xi that is convenient
    // for us.
    //
    download: (u): Promise<void> => m.downloadUpdateAsync (u),

    pending: (): pending_update<VelopackAsset> | null =>
    {
      // Ask Velopack whether there is already a package ready to be
      // applied. In particular, we may have downloaded it in a previous
      // run of Xi and have since lost the UpdateInfo that we got when
      // checking for updates.
      //
      // We should be able to apply such an update without having to
      // contact the server again. It is the package that Velopack has
      // prepared locally that we are interested in at this point.
      //
      const x = m.getUpdatePendingRestart ();

      // Keep the asset returned by Velopack since this is what we will
      // have to pass back to it when applying the update. The version
      // and file name are sufficient for the code outside of this
      // implementation to identify the pending update.
      //
      return x === null
        ? null
        : {version: x.Version, file: x.FileName, asset: x};
    },

    apply: (x, args): void =>
    {
      // Note that Velopack starts a separate process to do the actual
      // replacement of the application. We are still running out of
      // the installation that is about to be replaced and the updater
      // will wait for us to exit before proceeding.
      //
      // Ask it to do the update silently. By the time it gets around
      // to replacing the installation, there will no longer be an
      // instance of Xi running that could present the operation to
      // the user.
      //
      // We arrange for Velopack to start the updated Xi once it is
      // done, with the arguments supplied by the caller. From the
      // point of view of the user this should amount to restarting
      // Xi and carrying on from where they were before the update.
      //
      m.waitExitThenApplyUpdate (x, true, true, [...args]);
    },
  };
}

// Start the installed Xi and return once the system has started its
// process. The caller can then arrange for the current Xi to exit.
//
function
start_installed (installed: string): Promise<void>
{
  // We are ourselves running from an AppImage and some of the environment
  // has been prepared for us by its runtime. The AppImage that we are
  // about to start needs to establish this environment for itself.
  //
  // In particular, we don't want it to see the path of the AppImage that
  // started us and conclude that it needs to hand over to the installed
  // Xi again.
  //
  const ours = new Set (["APPIMAGE", "APPDIR", "ARGV0", "OWD"]);
  const env  = Object.fromEntries (
    Object.entries (process.env).filter (([k]) => !ours.has (k)));

  return new Promise ((resolve, reject) =>
  {
    // There is a bit of a complication here in that Xi is a single
    // instance application. If we simply start the installed one, it
    // will find that we are already running, forward its command line
    // to us, and quit. So we have to relinquish the lock before starting
    // it.
    //
    // Note that until the current machine exits there will be a short
    // period during which both copies of Xi are alive.
    //
    app.releaseSingleInstanceLock ();

    // Start without any of our arguments since what we want is a normal
    // start of the installed application. Give the process a lifetime
    // independent of ours so that exiting this copy does not interfere
    // with the newly started one.
    //
    const c = spawn (installed, [], {detached: true, stdio: "ignore", env});

    c.once ("spawn", () =>
    {
      // The system has accepted the request to start the process. We
      // can now let the caller proceed with exiting the current Xi.
      //
      // Note that this tells us nothing about how far the installed
      // application got in its initialization.
      //
      // @@ Do we need some form of acknowledgement from the installed
      //    instance? For now any failure after spawning it is dealt
      //    with by that instance.
      //
      c.unref ();
      resolve ();
    });

    c.once ("error", (e) =>
    {
      // We couldn't start the installed Xi, so we are going to remain
      // the running copy and report the failure. Try to get our lock
      // back before letting the operation continue.
      //
      // @@ There is a possibility that another instance has acquired
      //    the lock in the meantime. We currently disregard the result
      //    of requesting it again.
      //
      app.requestSingleInstanceLock ();
      reject (e);
    });
  });
}

// Mark a desktop entry as trusted on desktops that understand the GVfs
// metadata convention.
//
async function
trust_desktop_entry (file: string, log: logger): Promise<void>
{
  // In particular, GNOME may require the user to explicitly trust a
  // launcher placed on the desktop before treating it as something
  // that can be started. Mark the launcher that we have just created
  // accordingly.
  //
  // This facility may be unavailable on a perfectly usable Linux
  // desktop (for example, on one without GVfs, and on one without gio
  // altogether, which is what we get outside of GNOME). The shortcuts
  // service leaves it to us to make the most of it, so a failure to
  // apply the mark only makes it into the log: the shortcut is there,
  // and the user can still trust it by hand.
  //
  // Put a limit on how long we are prepared to wait for gio. It may
  // need to talk to a service in the user's desktop session and there
  // is little point in holding up the operation indefinitely for this.
  //
  try
  {
    await promisify (execFile) ("gio",
                                ["set", file, "metadata::trusted", "true"],
                                {timeout: 10_000});
  }
  catch (e)
  {
    log.error ("unable to mark the desktop shortcut trusted", e);
  }
}

// The implementation of the credential store's encryptor in terms of
// Electron's safeStorage.
//
// We only keep a Steam refresh token across invocations of Xi if we
// have a means of protecting it using the facilities provided by the
// user's system.
//
const safe_storage: encryptor = {
  available: async (): Promise<boolean> =>

    // On Linux it is possible for safeStorage to report that encryption
    // is available without there being an actual secret store in the
    // user's session. In this case Chromium may use its basic_text
    // backend, whose encryption key can be obtained independently of
    // the user.
    //
    // Treat this as having no encryption facility at all. The
    // credential store can then proceed without persisting the token.
    //
    // @@ Check whether the asynchronous safeStorage implementation
    //    reports its selected backend through the same mechanism on
    //    all the Electron versions we intend to support.
    //
    await safeStorage.isAsyncEncryptionAvailable () &&
    (process.platform !== "linux" ||
     safeStorage.getSelectedStorageBackend () !== "basic_text"),

  // Buffer, which safeStorage returns, implements Uint8Array and so
  // there is nothing to convert on the way out.
  //
  encrypt: (text): Promise<Uint8Array> =>
    safeStorage.encryptStringAsync (text),

  // The credential store works in terms of bytes. Make the Buffer
  // expected by Electron at the point where we hand the encrypted
  // value back to safeStorage.
  //
  decrypt: async (data): Promise<string> =>
    (await safeStorage.decryptStringAsync (Buffer.from (data))).result,
};

// Make the implementation of a Steam client that the Steam service
// works with.
//
// There is intentionally very little Steam-specific policy here. In
// particular, the service decides how to use a Steam client and how
// long to keep it around. Here we translate between its interface and
// the interface provided by steam-user.
//
function
make_steam_client (o: steam_client_options,
                   on: steam_client_events): steam_client
{
  // Note that the service specifies the options with which to construct
  // each client. It is tempting to supply some of these values directly
  // here since we know how Xi uses Steam, but we want the configuration
  // of a session to be apparent from the code that establishes it.
  //
  const u = new SteamUser ({
    dataDirectory:      o.data_directory,
    enablePicsCache:    o.enable_pics_cache,
    autoRelogin:        o.auto_relogin,
    renewRefreshTokens: o.renew_refresh_tokens,
  });

  // Arrange to forward the events before returning the client to the
  // service, which can then proceed with logging on.
  //
  // Note in particular the distinction that steam-user makes between
  // having logged on and having obtained the account's ownership
  // information. We preserve it here since the service needs to know
  // when it can start making ownership queries.
  //
  // The callback supplied with a Steam Guard challenge is similarly
  // something we pass on to the service. The answer to the challenge
  // will become available in a subsequent turn of the machine, long
  // after the event handler below has returned.
  //
  u.on ("loggedOn",        () => {on.logged_on ();});
  u.on ("ownershipCached", () => {on.ownership_cached ();});
  u.on ("error",           (e) => {on.error (e);});
  u.on ("refreshToken",    (t) => {on.refresh_token (t);});
  u.on ("steamGuard",      (d, cb, w) => {on.steam_guard (d, cb, w);});

  // The object returned here keeps the SteamUser instance alive through
  // the closures implementing its interface. There is no need for the
  // service to have access to the instance itself.
  //
  return {
    log_on: (d): void =>
    {
      // There are two ways in which we establish a Steam session.
      // Initially we may have the credentials supplied by the user,
      // in which case steam-user will take us through the Steam
      // authentication procedure. Once we have obtained a refresh
      // token, we can use it to establish another session.
      //
      // The service has already decided which of the two it wants to
      // do. All we have to do here is construct the corresponding
      // argument to logOn().
      //
      // Note that the completion of logOn() itself says nothing about
      // the outcome of authentication. That will come to us by way of
      // the event handlers above.
      //
      u.logOn ("token" in d
        ? {refreshToken: d.token}
        : {accountName: d.account, password: d.password});
    },

    // These have essentially the semantics of the corresponding
    // steam-user functions. In particular, it is up to the service to
    // establish that the ownership information is available before
    // asking about a particular app or depot.
    //
    log_off:    (): void => {u.logOff ();},
    owns_app:   (id) => u.ownsApp (id),
    owns_depot: (id) => u.ownsDepot (id),

    licenses: () => u.licenses.map ((l) =>
    {
      const p = u.picsCache.packages[String (l.package_id)]?.packageinfo;

      return {
        package:   l.package_id,
        flags:     l.flags,
        territory: l.territory_code,
        country:   l.purchase_country_code,
        apps:      p ? p.appids ?? [] : null,
        depots:    p ? p.depotids ?? [] : null,
      };
    }),

    // We install the game from the public branch. By the time we get
    // here, the service has established which manifest it wants from
    // the depot.
    //
    // The branch argument here is Steam's branch and has nothing to
    // do with the Xi channel that the user chooses for IW4x.
    //
    manifest: async (a, d, gid) =>
      (await u.getManifest (a, d, gid, "public")).manifest,

    // There is no additional information in the downloadChunk()
    // result that the service needs. Give it the chunk itself and
    // let the operation consuming it deal with the contents.
    //
    chunk: async (a, d, sha) =>
      (await u.downloadChunk (a, d, sha)).chunk,
  };
}

// The two sizes in which we present Xi.
//
// The main window is what the user gets when starting Xi normally.
// Starting one of the clients through Xi only requires enough room to
// show what is happening before the game starts, so we use a smaller
// window of a fixed size for this purpose.
//
type window_size = "main" | "play";

// The size of the window depends on which of the two machines we
// are presenting. For the main machine it is the size of the
// onboarding canvas and for the play machine it is the size of
// the boards that we present in that mode.
//
// Note that the pages in either case are laid out with the
// assumption that the available space is exactly what we specify
// here. There is currently no provision for laying them out in a
// window of arbitrary size. For this reason we disable resizing
// of the window, including the means of doing so via the window
// manager (maximizing the window and going full screen).
//
const window_sizes: Readonly<Record<window_size, readonly [number, number]>> = {
  main: [960, 600],
  play: [480, 300],
};

// Change the size of the window when handing it over to another
// machine.
//
// In particular, when handing over from the play machine to the
// main machine, we already have a renderer that is capable of
// presenting the main machine's views. So we can reuse the window
// provided we arrange for its dimensions to agree with those
// assumed by the views (see window_sizes above).
//
const moves = new WeakMap<BrowserWindow, gsap.core.Tween> ();

function
size_window (w: BrowserWindow, s: window_size): void
{
  const [x, y] = window_sizes[s];
  const from   = w.getBounds ();

  moves.get (w)?.kill ();

  // We normally keep the window non-resizable, so we need to
  // temporarily lift this restriction to change its size.
  //
  // Note that we need to adjust the minimum size before changing
  // the actual size of the window. Otherwise, when going from the
  // main machine to the play machine, the minimum size that we
  // established for the former would prevent us from shrinking
  // the window to the size required by the latter.
  //
  // Once we have the window of the desired size, we can reinstate
  // the restriction.
  //
  w.setResizable (true);
  w.setMinimumSize (Math.min (from.width, x), Math.min (from.height, y));

  // There is also the question of where the window ends up on the
  // screen after the resize.
  //
  // In the case of the play machine, the user may have moved the
  // window somewhere out of the way (say, to the bottom right
  // corner of the screen). Such a position may make little sense
  // for the considerably larger window of the main machine.
  // So for now we centre the window as we would have done had we
  // created it for the main machine in the first place.
  //
  // @@ Would it make more sense to keep track of where the user
  //    had the main window before switching to the play machine
  //    and restore that position here?
  //
  const area = screen.getDisplayMatching (from).workArea;
  const to   = s === "main"
    ? {x:      Math.round (area.x + (area.width - x) / 2),
       y:      Math.round (area.y + (area.height - y) / 2),
       width:  x,
       height: y}
    : {x:      Math.round (from.x + (from.width - x) / 2),
       y:      Math.round (from.y + (from.height - y) / 2),
       width:  x,
       height: y};

  const b = {...from};

  moves.set (w, gsap.to (b, {
    ...to,
    duration: 0.3,
    ease:     "power2.inOut",

    onUpdate: (): void =>
    {
      if (!w.isDestroyed ())
        w.setBounds ({x:      Math.round (b.x),
                      y:      Math.round (b.y),
                      width:  Math.round (b.width),
                      height: Math.round (b.height)});
    },

    onComplete: (): void =>
    {
      moves.delete (w);

      if (!w.isDestroyed ())
      {
        w.setBounds (to);
        w.setMinimumSize (x, y);
        w.setResizable (false);
      }
    },
  }));
}

function
ground (): string
{
  return nativeTheme.shouldUseDarkColors ? "#0a0b0d" : "#f7f7f5";
}

// Create the window in which Xi presents itself. The preload is the
// page's interface to the main process.
//
function
open_window (s: window_size): BrowserWindow
{
  // We draw the application window in its entirety on the page,
  // down to the window controls. So what we need from Electron
  // is essentially an undecorated surface on which to draw it.
  // We make this surface opaque, with the theme's ground as its
  // background colour.
  //
  // Note that we create the window hidden and only show it once
  // the renderer has had a chance to paint (see below). Otherwise
  // the user would see the window come into existence before we
  // have anything to present in it. This would be particularly
  // noticeable in play mode where, under normal circumstances,
  // the window doesn't stay around for very long.
  //
  // We know the dimensions that the page expects (see window_sizes
  // above) and want the window to retain these dimensions for as
  // long as we are presenting the views of the corresponding
  // machine. The only place where we change them ourselves is
  // size_window().
  //
  // Note that making the window non-resizable is not necessarily
  // sufficient to prevent the window manager from maximizing it.
  // Electron's maximizable setting has no effect on Linux, so
  // there we rely on the window manager respecting the fact that
  // the window is not resizable.
  //
  const [x, y] = window_sizes[s];
  const w = new BrowserWindow ({
    show:            false,
    width:           x,
    height:          y,
    minWidth:        x,
    minHeight:       y,
    resizable:       false,
    maximizable:     false,
    fullscreenable:  false,
    frame:           false,
    backgroundColor: ground (),

    // From the point of view of the main process, we should have
    // no reason to trust the code executing on the page. The fact
    // that we supply the page ourselves doesn't change much here:
    // a mistake in the way we present some data on the page could
    // result in the execution of code that we did not supply.
    //
    // The arrangement here is that the page gets everything it
    // needs to interact with the rest of the application through
    // the interface that we expose in preload.ts. The preload
    // executes in a separate JavaScript context and the page has
    // no direct access to the Electron facilities that we use
    // there to implement this interface.
    //
    // Note that this still leaves the page free to invoke the
    // functions we expose with whatever arguments it sees fit.
    // So from the receiving end in the main process we have to
    // treat a message coming through the preload in much the same
    // way as one coming from outside the application. In particular,
    // we cannot assume that it conforms to the TypeScript type
    // with which we describe it on the renderer side.
    //
    webPreferences: {
      preload:          MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      sandbox:          true,
      contextIsolation: true,
      nodeIntegration:  false,
      webSecurity:      true,
      webviewTag:       false,

      // We normally need access to the developer tools when working
      // on the renderer. Once the application has been packaged,
      // there is little reason for the user to be able to open them.
      //
      // Note that this is independent of the restrictions above.
      // We have to assume that arbitrary code can execute on the
      // page regardless of whether the developer tools are available.
      //
      devTools:         !app.isPackaged,
    },
  });

  // There are two rather independent things going on during the
  // startup of the renderer. Electron needs to get to the point
  // where it has something to show in the window, and the code
  // on the page needs to get to the point where it is ready to
  // receive a presentation from the main process.
  //
  // We are only concerned with the former here. The page arranges
  // for the latter itself by requesting the current presentation
  // once it has set up everything necessary to receive it.
  //
  // In particular, we should not take ready-to-show to mean that
  // the page has received the initial presentation of the machine.
  //
  w.once ("ready-to-show", () => {w.show ();});

  const follow = (): void => {w.setBackgroundColor (ground ());};

  nativeTheme.on ("updated", follow);
  w.once ("closed", () => {nativeTheme.off ("updated", follow);});

  return w;
}

async function
main (): Promise<void>
{
  if (XI_TEST)
  {
    const h = process.env["XI_TEST_HOME"];

    if (h !== undefined)
    {
      app.setPath ("appData", join (h, ".config"));
      app.setPath ("userData", join (h, ".config", app.getName ()));
      app.setAppLogsPath (join (h, ".config", app.getName (), "logs"));
      app.setPath ("desktop", join (h, "Desktop"));
    }
  }

  const p         = current_platform ();
  const installed = join (data_home (p), "xi", "Xi.AppImage");

  // Before we get much further we need to establish in what capacity
  // we are running. In particular, on Linux the same executable ends
  // up being used both to install Xi and to run the resulting
  // installation.
  //
  // Consider what happens when the user downloads an AppImage and
  // runs it for the first time. At this point what we are about to
  // set up is the application that will let the user install Xi,
  // including Xi itself. Once the installation is in place, it is
  // the installed copy that we expect the user to run from then on.
  //
  // We need to know which of these cases we are dealing with before
  // constructing the objects that implement the application's
  // operations since some of what they are allowed to do depends on
  // this distinction.
  //
  const mode      = boot_mode_of (p, installed);

  // Give Velopack a chance to handle this invocation before proceeding
  // with the rest of the startup. In particular, on Windows we may
  // have been started by Velopack itself as part of installing Xi
  // (or applying an update), with the expectation that we will do
  // whatever is required for the corresponding hook and exit. In
  // this case there is no point in going through the normal startup
  // of the application (see start_velopack()).
  //
  // On Linux we need to be a bit more careful about the circumstances
  // under which we let Velopack get involved. The fact that we are
  // running from an AppImage (as indicated by APPIMAGE being set)
  // is insufficient for this purpose. The user could, for example,
  // have downloaded a newer AppImage with an installation of Xi
  // already in place. We want the packages associated with that
  // installation to remain under the control of the installed copy.
  //
  // Note that we need the installed AppImage's actual path here since
  // this is the file that Velopack will eventually arrange to replace
  // when applying an update.
  //
  // In all other cases we pass null for the AppImage path, which on
  // Linux has the effect of leaving Velopack alone. On Windows we
  // leave it to Velopack to figure out the location of the installation
  // since it was Velopack that installed Xi in the first place.
  //
  const updates = start_velopack (
    p,
    p === "linux" &&
    mode.kind === "installed" &&
    process.env["APPIMAGE"] !== undefined
      ? real_path (installed)
      : null,
    join (data_home (p), "xi", "packages"));

  // Establish that we are the instance of Xi that is going to run
  // before doing anything with the user's installation.
  //
  // Consider what would happen if the user started IW4x using a
  // shortcut at the same time as starting Xi to change its channel.
  // Both processes would be operating on what they believe to be the
  // current state of the installation and could end up interfering
  // with each other.
  //
  // We arrange for there to be one running instance of Xi, with a
  // corresponding single owner of the state of the installation.
  // Electron forwards the command line of a subsequent instance to
  // this one by way of the second-instance event (see below).
  //
  if (!app.requestSingleInstanceLock ())
  {
    app.quit ();
    return;
  }

  // Enable sandboxing for the entire application before Electron
  // initializes. We specify it for the window as well, but there is
  // no reason for us to be able to accidentally create an unsandboxed
  // renderer somewhere else in the application.
  //
  app.enableSandbox ();

  // Xi has no application menu since everything the user can do with
  // it is represented in the page. Removing the menu also removes the
  // actions that Electron's default menu would otherwise make
  // available through keyboard shortcuts.
  //
  Menu.setApplicationMenu (null);

  // Install these handlers before waiting for Electron to become ready
  // so that any web contents or session created as part of subsequent
  // initialization gets the restrictions described above.
  //
  // In particular, we don't want the correct operation of these
  // restrictions to depend on each place that creates a window
  // remembering to apply them.
  //
  app.on ("web-contents-created", (_e, wc) => {harden_web_contents (wc);});
  app.on ("session-created",      (s) => {harden_session (s);});

  // From this point on we can use the parts of Electron's interface
  // which require the application to have finished initializing.
  //
  await app.whenReady ();

  // Open the log before constructing the services since some of them
  // need to be able to report what happened independently of whether
  // the user gets to see a window.
  //
  // We keep writing to standard error in addition to the log file.
  // This is particularly useful when running Xi from the source tree
  // and following what it does in a terminal.
  //
  const lf = await open_log_file (app.getPath ("logs"));
  const log: logger = new json_logger ([lf, stderr_sink]);

  // Note that on Linux we may have been started with --no-sandbox by
  // the AppImage's AppRun script. This is how we get Xi to run on
  // systems where the use of unprivileged user namespaces is
  // restricted (see AppRun for details).
  //
  // Record whether this was necessary since otherwise there would
  // be no indication in the log that we are running in this rather
  // unfortunate configuration.
  //
  const sandboxed = !app.commandLine.hasSwitch ("no-sandbox");

  log.info ("starting xi", {version: app.getVersion (), sandbox: sandboxed});

  // Now that we know we are the instance of Xi that will be looking
  // after the installation, see if there is an update left over from
  // a previous run that we can apply.
  //
  // The idea here is to do this before getting much further into
  // the startup of Xi. In particular, there is little point in
  // setting up the application and letting the user start doing
  // something if we are about to exit and have Velopack replace it.
  //
  if (updates !== null)
  {
    // There is one complication here. We may have been started by
    // the user opening one of the shortcuts that Xi has created for
    // launching the game. From the user's point of view they are
    // starting the game and the fact that this involves updating Xi
    // along the way should make little difference.
    //
    // So see if this is such an invocation and arrange for the
    // updated Xi to be started with the corresponding --play
    // argument. This way the updated copy will carry on with what
    // the user originally asked us to do.
    //
    const c = play_client_of (process.argv);

    if (apply_pending (updates, c === null ? [] : ["--play", c], log))
    {
      // At this point Velopack has started the updater which is
      // waiting for us to exit before it can replace the running
      // installation.
      //
      // Close the log before asking Electron to quit so that we
      // have a record of how far we got should something go wrong
      // with the update and we never make it to the next invocation
      // of Xi.
      //
      await lf.close ();
      app.quit ();
      return;
    }
  }

  // There is a somewhat circular dependency in what we are about to
  // construct. Some of the services need a means of delivering events
  // to the runtime, but we can only construct the runtime once we
  // have made those services available to it.
  //
  // Deal with this by having the services retain a function that
  // dispatches an event to whichever runtime is currently in charge
  // of Xi. We supply the runtime itself once everything it needs is
  // available.
  //
  // This indirection is useful for another reason. We may initially
  // be running the play machine and later hand over to the main
  // machine. The services live across this transition, so the event
  // handler that they retain needs to refer to the current runtime.
  //
  let rt: {dispatch (e: event): void} | null = null;

  let main_rt: {report_update (version: string): void} | null = null;
  let xi_update: string | null = null;

  const dispatch = (e: event): void =>
  {
    // We rely on the fact that the services don't start doing anything
    // that results in a machine event merely by being constructed.
    // For example, the Steam service cannot get a Steam Guard challenge
    // until we have asked it to establish a session.
    //
    // Receiving an event before the runtime is available would mean
    // we got this arrangement wrong somewhere. There is no sensible
    // machine to deliver the event to at this point.
    //
    if (rt === null)
      throw new contract_error (`${e.kind} before the runtime`);

    rt.dispatch (e);
  };

  // Establish the locations used by the services.
  //
  // Note the distinction between the data that belongs to Xi as an
  // application and the files that comprise the user's installation
  // of the game. We know where the former lives without having to
  // know anything about the latter. This is how we can find the
  // record of an existing installation in the first place.
  //
  const user_data   = app.getPath ("userData");
  const icons       = join (data_home (p), "xi", "icons");
  const xi          = xi_path (p);
  const art         = await load_artwork ();

  const clock       = make_clock ();

  // Keep the installation record in Electron's per-user application
  // directory. Its lifetime is independent of the directory in which
  // we happen to have installed the game.
  //
  const store       = new file_store (join (user_data, "state.json"));

  // Credentials have a separate persistent representation. Among
  // other things, this allows the credential store to decide whether
  // it can persist a refresh token without involving the store that
  // maintains the record of the installation.
  //
  const credentials = new file_credential_store (
    join (user_data, "credentials.json"), safe_storage, log);

  // A small accessor for the artwork that we loaded above. The
  // consumers of the artwork should be able to ask for the images
  // belonging to a client without having to deal with the possibility
  // of us having forgotten to supply them.
  //
  const art_of = (c: client_id): client_art =>
  {
    const a = art.get (c);

    // Note that load_artwork() has already succeeded by the time we
    // get here. So a missing entry means there is a discrepancy
    // between the set of clients the application knows about and the
    // set for which we loaded the artwork.
    //
    if (a === undefined)
      throw new contract_error (`no artwork for ${c}`);

    return a;
  };

  // For the purposes of the end-to-end tests we can substitute a Steam
  // client that serves generated depots and use a different CDN root.
  //
  // Note that we start with the same values as in the release build
  // and only change them if the test explicitly asks us to. This way
  // we can run a test against Steam and the actual CDN using the same
  // code paths as in the release build. The code that arranges for
  // the substitutions is itself only included in the test build.
  //
  let make_client = make_steam_client;
  let root        = cdn_root;

  if (XI_TEST)
  {
    const t = process.env["XI_TEST_STEAM"];
    const c = process.env["XI_TEST_CDN"];

    if (t !== undefined)
    {
      const m = await import ("./testing/steam");
      make_client = m.make_test_steam (m.parse_test_steam (t));
    }

    if (c !== undefined)
      root = c;
  }

  // Make the Steam service with the implementation of a client that
  // we defined above.
  //
  // A Steam session belongs to an operation of the machine, but some
  // of the things that happen to the session have to be brought to
  // the machine's attention before the operation can complete. For
  // example, logging on may require the user to answer a Steam Guard
  // challenge.
  //
  // We deliver these occurrences as events through the same interface
  // as the other events that the runtime receives.
  //
  const steam = new steam_sessions ({
    make_client,
    directory:   join (user_data, "steam"),
    clock,
    log,
    events:      {
      guard: (ss, c, wrong_code): void =>
      {
        // Preserve the identity of the session to which the challenge
        // belongs. By the time the runtime processes the event, the
        // user may already have abandoned that particular attempt to
        // sign in.
        //
        // The machine can use the identity of the outstanding
        // operation to establish whether the event still concerns it.
        //
        dispatch ({kind: "guard", op: ss, challenge: c, wrong_code});
      },

      // A refresh token is similarly associated with the session
      // that produced it. In particular, we must retain this
      // association until we establish which account to save it
      // under (see tokens.save() below).
      //
      token: (ss, token): void => {dispatch ({kind: "token", op: ss, token});},
    },
  });

  // The CDN service is concerned with the repository exposed by the
  // CDN. Supply it with the implementation of the network interface
  // that we want to use in the running application.
  //
  let connections = 0;

  const cdn = new http_cdn ({
    root,

    // Identify ourselves to the CDN. Its Cloudflare configuration may
    // reject requests that appear to have originated from certain
    // generic HTTP clients.
    //
    // We have the application version available here, so include it
    // in the user agent. This is useful on the CDN side when trying
    // to establish which version of Xi is making a particular request.
    //
    connect: (): fetch_function =>
    {
      const ss = session.fromPartition (`cdn-${String (connections++)}`);

      return (url: string, init: RequestInit): Promise<Response> =>
      {
        // Note that the service may already have supplied headers of
        // its own. Start with those and set the one header that is
        // our concern here.
        //
        // Construct a new Headers object so that we don't modify the
        // request initialization supplied by the caller.
        //
        const h = new Headers (init.headers);

        h.set ("user-agent", `Xi/${app.getVersion ()}`);

        // Use Electron's network implementation, which uses Chromium's
        // network stack. The CDN service itself need not have any
        // knowledge of Electron.
        //
        return ss.fetch (url, {...init, headers: h});
      };
    },

    part_size: 32 * 1024 * 1024,

    // The CDN service needs to be able to wait between attempts to
    // perform a request. Such a wait is part of the operation that
    // is making the request and has to respect its cancellation.
    //
    wait: async (ms, sig): Promise<void> =>
    {
      try
      {
        // If the operation is cancelled during the wait, have the
        // timer finish immediately by passing it the same signal.
        // This way we don't keep an operation around for the
        // remainder of a retry delay after the user has cancelled it.
        //
        await sleep (ms, undefined, {signal: sig});
      }
      catch
      {
        // We expect to end up here when the signal is aborted. The
        // service retains the signal and can establish that it
        // should stop what it was doing once this function returns.
        //
        // Note that the interface of the wait function is such that
        // cancellation is observed through the signal.
        //
        // @@ We currently assume that abortion is the only reason
        //    for sleep() to reject here. Perhaps check the exception
        //    in case we ever supply it with an invalid argument.
      }
    },
  });

  // Make the service responsible for the shortcuts that Xi installs
  // for the game outside of Steam.
  //
  // In particular, the target that we give it is Xi itself (see
  // xi_path() above). The shortcut is a request for Xi to start a
  // particular client. This gives Xi an opportunity to do whatever
  // needs to be done with the installation before the game is started.
  //
  const shortcuts = new file_shortcuts ({
    platform:   p,
    xi,

    // Use the desktop location known to Electron since the user may
    // have configured it to be somewhere other than the conventional
    // directory relative to their home.
    //
    desktop:    app.getPath ("desktop"),
    menu:       menu_directory (p),
    icons,

    // The shortcut needs an icon that remains available independently
    // of the currently running Xi, so the service takes care of
    // installing it in the supplied icons directory.
    //
    icon:       (c): Uint8Array => art_of (c).icon,
    trust:      (f): Promise<void> => trust_desktop_entry (f, log),

    // On Windows we leave the creation of the actual shell link to
    // Electron. The service supplies its contents and can deal with
    // the filesystem representation of the shortcut without having
    // to know how Electron's interface works.
    //
    // One peculiarity of writeShortcutLink() is that failure to
    // perform the requested operation is reported through its return
    // value. The service expects a failing filesystem operation to
    // reject its promise, so adapt the result accordingly.
    //
    // Note that we use Electron's create operation here.
    //
    write_link: (file, l): Promise<void> =>
      shell.writeShortcutLink (file, "create", {target:      l.target,
                                                args:        l.args,
                                                cwd:         l.cwd,
                                                description: l.description,
                                                icon:        l.icon,
                                                iconIndex:   l.icon_index})
        ? Promise.resolve ()
        : Promise.reject (new Error (`unable to write ${file}`)),
  });

  // Make the service responsible for the entries that we install
  // into the user's Steam library.
  //
  // These have the same general arrangement as the desktop shortcuts
  // in that Steam starts Xi with the appropriate argument for the
  // client. The particulars of maintaining Steam's representation of
  // these entries are dealt with by the service.
  //
  const library = new file_steam_library ({
    xi,
    icons,
    art:              art_of,

    // Supply a function for finding Steam since we may be asked to
    // do something with the library considerably later in the
    // lifetime of Xi. The state of the Steam installation when we
    // started Xi is of little interest by then.
    //
    find_steam_root:  (): Promise<string | null> => find_steam_root (),
    process:          make_steam_process (),

    // There is a complication when Xi itself was started by Steam.
    // In particular, the Steam process may regard Xi as the running
    // game, and what we can safely do with that process from within
    // Xi is affected by this arrangement.
    //
    // Let the service know about this using the environment that
    // Steam supplied when starting us.
    //
    // @@ This is an indication of how we were started, based on
    //    Steam's environment convention.
    //
    started_by_steam: process.env["SteamGameId"] !== undefined,
    wait:             (ms): Promise<void> => sleep (ms),
  });

  // Supply the implementation of installing Xi itself, if applicable
  // to the way in which the current Xi was started.
  //
  // Note that the machine goes through this procedure before allowing
  // the user to proceed with the installation of the game. There is
  // little sense in creating shortcuts, for example, if the Xi that
  // they would refer to still lives in the user's Downloads directory.
  //
  const source = process.env["APPIMAGE"];

  // An installed Xi has no need for these dependencies. For the other
  // boot modes we may need to install the AppImage and hand over to
  // the installed copy, or just perform the handover if we found
  // that copy already installed.
  //
  // Both cases know the destination of the installed Xi.
  //
  const installer: install_xi_deps | null =
    mode.kind === "installed" || source === undefined
      ? null
      : {
        source,
        destination: installed,

        // The icon needs to be installed outside of the AppImage so
        // that the desktop can display it without having to mount the
        // AppImage first.
        //
        icon:        await readFile (join (resources_directory (),
                                           "xi.png")),

        icon_file:   join (data_home (p), "xi", "xi.png"),

        // Register Xi itself as an application that the user can
        // subsequently start from the applications menu. This entry
        // is distinct from the entries that the shortcuts service
        // makes for the clients.
        //
        entry_file:  join (data_home (p), "applications", "xi.desktop"),

        // Use the file installation primitive that takes care of
        // synchronizing the copied contents. The operation may start
        // executing the installed AppImage shortly after this copy
        // completes.
        //
        copy:        copy_synced,
        log,

        // Starting the installed Xi requires cooperation from the
        // current Electron application on account of the single
        // instance lock. This is why we supply the implementation
        // from here (see start_installed()).
        //
        start:       (): Promise<void> => start_installed (installed),
      };

  // We now have what we need to make the implementation of running an
  // operation of the machine.
  //
  // The runtime will be given a run function which knows how to execute
  // the operation specified by the machine. All the actual services
  // that this involves are captured by the implementation that we
  // construct here.
  //
  // Note that the services are shared by the main and play runtimes.
  // We don't want to reconstruct our idea of the installation, for
  // example, merely on account of having to present the main window
  // after an attempt to start the game.
  //
  const run = make_run ({
    steam,
    cdn,
    store,
    credentials,
    log,
    shortcuts,
    library,
    icons,
    platform:        p,

    // The filesystem tree is peculiar to a particular installation
    // of the game. We may not know where that installation is going
    // to be when starting Xi, so supply a means of constructing the
    // tree once the location is known.
    //
    // Give the implementation the user's home directory here since
    // this is part of the environment in which it is going to
    // perform its filesystem operations.
    //
    make_tree:       (root) => new file_tree (root, homedir ()),

    // These are queries that we need to be able to make against the
    // current state of the system. In particular, the amount of
    // space on a drive when we start Xi need not be the amount
    // available when the user gets around to starting a download.
    //
    free_space:      (path) => node_drives_io.free_size (path),
    find_steam_root: () => find_steam_root (),
    list_drives:     () => list_drives (),

    installer,

    // The environment in which we start the game.
    //
    // Much of what the launcher does involves deciding how a client
    // can be started on the current system. The implementation of
    // these decisions can be exercised with an artificial system by
    // supplying an appropriate implementation of the dependencies.
    //
    // Here we supply the ones that operate on the actual system on
    // which Xi is running.
    //
    launcher:        {
      platform:         p,
      env:              process.env,
      log,

      // The way we go about starting the game may depend on whether
      // Steam started Xi. Use the same convention as that used by
      // the Steam library service above.
      //
      started_by_steam: process.env["SteamGameId"] !== undefined,
      find_steam_root:  (): Promise<string | null> => find_steam_root (),

      // Some of the filesystem queries made by the launcher are
      // probes for a potentially usable facility on the system.
      // An unsuccessful probe means that the launcher can't use
      // what it was looking for.
      //
      // Note that access() can fail for reasons other than the file
      // being absent. For the purposes of these probes we treat
      // such a file as unavailable.
      //
      exists:           (path): Promise<boolean> =>
        access (path).then (() => true, () => false),

      // Similarly, regard a directory that we cannot enumerate as
      // yielding no candidates.
      //
      // @@ We might want to retain the reason for an unsuccessful
      //    probe in the log at some point. It could be useful when
      //    trying to figure out why the launcher couldn't find a
      //    usable Steam installation on someone's system.
      //
      list:             (dir): Promise<readonly string[]> =>
        readdir (dir).catch (() => []),

      // The directory in which the launcher needs to put a file may
      // already exist from a previous start of the game. Creating
      // it recursively gives us the desired state in either case.
      //
      // Note that an actual failure to create it is allowed to
      // propagate to the launcher.
      //
      make_dir:         async (dir): Promise<void> =>
      {
        await mkdir (dir, {recursive: true});
      },

      write_text:       (path, text): Promise<void> => writeFile (path, text),

      // Distinguish starting a process whose lifetime is independent
      // of Xi from running a command whose result we need before we
      // can proceed.
      //
      // In the former case Xi may exit as soon as the game has been
      // started. In the latter we expect the command to finish in a
      // reasonable amount of time and place a limit on how long we
      // are prepared to wait for it.
      //
      // @@ The timeout here is common to all the commands that the
      //    launcher runs to completion. See if it makes sense for
      //    the launcher to specify it once we have a better idea
      //    of what the individual commands can take.
      //
      start:            start_detached,
      run:              (c): Promise<number> => run_to_end (c, 60_000),

      is_deck:          is_steam_deck,
      steam_running:    steam_process_running,

      is_file:          (path): Promise<boolean> =>
        stat (path).then ((s) => s.isFile (), () => false),
      make_executable:  (path): Promise<void> => chmod (path, 0o755),
      companion_active: make_companion_active (),

      // Find an executable using the PATH inherited by Xi. This is
      // the environment in which we will subsequently try to use
      // the executable.
      //
      which:            (name): Promise<string | null> =>
        which (name, process.env["PATH"]),

      wait:             (ms): Promise<void> => sleep (ms),
    },
  });

  // Establish which machine we are going to start with before
  // creating the window.
  //
  // Note that we only consider a request to play the game if we are
  // already running the installed Xi. A downloaded AppImage has
  // some work of its own to do before it can be used in the capacity
  // of the launcher of the game.
  //
  const play = mode.kind === "installed"
    ? play_client_of (process.argv)
    : null;

  let shown: window_size = play === null ? "main" : "play";

  const w = open_window (shown);

  // Make the channel through which the runtime presents itself to
  // the user.
  //
  // Note that the runtime can produce a presentation before the
  // renderer is ready to receive one. In fact, this is quite likely
  // during startup since we will start the machine before loading
  // the page.
  //
  // The channel takes care of retaining the current presentation
  // and supplying it to the renderer once it asks for it.
  //
  const ch = new channel ({
    dispatch,
    log,
    send: (m): void => {w.webContents.send (channels.view, m);},
  });

  // We use this URL both to load the page and to recognize messages
  // coming from it later on.
  //
  // Note that in a packaged application the entry we get from Forge
  // is a filesystem path with "file://" prepended to it (see
  // page-url.ts). If we were to use it as is, Chromium could load
  // the page but report its URL in a different form, which would
  // result in us ignoring messages from our own page. This is what
  // used to happen on Windows.
  //
  const page = to_url (MAIN_WINDOW_WEBPACK_ENTRY, p === "win32");

  // Establish whether an incoming IPC message came from the page
  // that we are using to present Xi.
  //
  // Electron's IPC handlers are registered with ipcMain, meaning
  // that the mere fact that a message arrived on one of our
  // channels says nothing about which web contents sent it.
  //
  // Furthermore, we expect the interface exposed by the preload to
  // be used by the main frame of the page we loaded into that
  // window. Check this as well so that our acceptance of the
  // message does not depend solely on its having originated
  // somewhere within the window.
  //
  // Note that the URL is the same one that we supply to loadURL()
  // below, compared as a URL. The message is only accepted from the
  // document that we intended to make the interface available to.
  //
  const ours = (e: IpcMainEvent): boolean =>
    e.sender === w.webContents                &&
    e.senderFrame === w.webContents.mainFrame &&
    same_page (e.senderFrame.url, page);

  // The origin check above establishes which page sent the message.
  // We still have to establish whether the contents of the message
  // make sense, including whether the intent concerns the current
  // presentation of the machine.
  //
  // This is dealt with by the channel. Pass the value supplied by
  // Electron to it as an unknown value.
  //
  ipcMain.on (channels.intent, (e, m: unknown) =>
  {
    if (ours (e))
      ch.receive (m);
  });

  // The ready message tells the channel that the page is now in a
  // position to receive the current presentation.
  //
  // Apply the same origin check here since handling the message
  // may result in the channel sending the presentation to the
  // window.
  //
  ipcMain.on (channels.ready, (e) =>
  {
    if (ours (e))
      ch.ready ();
  });

  // The rest of main() deals with the lifetime of the machine and,
  // by extension, the lifetime of the running Xi.
  //
  // In particular, closing the window is a request that we give to
  // the machine. It may have an operation in progress which has to
  // finish dealing with the request before the process can go away.
  //
  // Once the machine has decided that it can exit, we need to let
  // Electron close the window without turning the resulting close
  // event into another request to the machine.
  //
  // Keep track of this distinction here.
  //
  let exited = false;

  const quit = (): void =>
  {
    // We have been told by the runtime that we can exit. Set this
    // before asking Electron to quit since doing so will result
    // in another close event on the window.
    //
    exited = true;

    // Give the log a chance to finish writing before we let the
    // process go away. In particular, the last few records may
    // describe what happened to an operation that was cancelled
    // as part of closing Xi.
    //
    // There is little we can do about a failure to close the log
    // at this point. Proceed with quitting the application in
    // either case.
    //
    lf.close ().finally (() => {app.quit ();}).catch (() => {});
  };

  // The dependencies common to the two runtimes that we can end up
  // running.
  //
  // The decision to use the main machine or the play machine does
  // not change the application in which the machine runs. Both
  // have the same means of performing operations and presenting
  // themselves to the user.
  //
  const deps = {
    run,
    clock,
    log,
    steam,

    // Keep the channel across the lifetime of both machines. It
    // continues to present whichever machine currently occupies
    // the window.
    //
    publish: (m: presentation): void => {ch.publish (m);},

    focus:   (): void =>
    {
      // A typical reason for the machine to ask us to do this is
      // that the user has attempted to start another Xi. The
      // running Xi may have been minimized and the user may have
      // forgotten that it is still running.
      //
      // Restore it to a state in which it can be presented and
      // then ask the window manager to give it focus.
      //
      if (w.isMinimized ())
        w.restore ();

      w.show ();
      w.focus ();
    },

    // Arrange for the runtime to persist a refresh token that
    // becomes available from Steam.
    //
    // Note that the event identifying the token is expressed in
    // terms of the Steam session that produced it. The persistent
    // credential store, on the other hand, identifies the
    // credentials by the account to which they belong.
    //
    // We can establish the correspondence here using the Steam
    // service that owns the session.
    //
    tokens: {
      save: async (ss: session_id, token: secret): Promise<void> =>
      {
        const c = steam.current (ss);

        // Note that obtaining a refresh token and getting around
        // to saving it can happen at different points in the
        // lifetime of the session.
        //
        // We need to establish that we still have the session
        // associated with this particular token before obtaining
        // its account. We cannot simply use the account belonging
        // to whatever Steam session happens to be current now.
        //
        if (c === null)
          throw new Error ("no session for the token");

        // We now know which account the token belongs to. Leave
        // the decision as to whether we can persist the token to
        // the credential store since it knows what facilities for
        // protecting the token are available on the system.
        //
        const r = await credentials.save (c.account, token);

        // The runtime deals with a failure to perform this
        // particular side effect by way of an exception. Adapt
        // the outcome returned by the credential store to that
        // convention so that the failure gets reported by the
        // runtime.
        //
        if (r.kind === "failed")
          throw r.error;
      },
    },
  };

  // Start the main machine in the window that we have already
  // created.
  //
  // There are two ways we can get here. We may have started Xi
  // normally, in which case this is the first machine that we
  // run. We may instead have started with the play machine and
  // found that we need the user to do something with the
  // installation before the game can be started.
  //
  const start_main = (): void =>
  {
    if (shown === "play")
    {
      shown = "main";
      size_window (w, shown);
    }

    // Create the runtime for the main machine with an initial state
    // appropriate for the capacity in which Xi itself is running.
    //
    // Recall that there are certain things we need to attend to if Xi
    // was started from a downloaded AppImage before we can proceed
    // with the installation of the game. An installed Xi can dispense
    // with some of this. We leave it to boot() to establish where in
    // the procedure we should start in each case.
    //
    const mr = new runtime ({
      ...deps,
      machine: main_machine,

      exit:    (): void =>
      {
        // By the time the runtime calls us here, the machine has
        // normally made a transition to the closing phase. In the
        // course of making this transition it will have recorded
        // what we are supposed to do once it has finished closing.
        //
        // Note that we consult the state of the machine at the time
        // of the call. There could have been a fair amount of work
        // going on between the user's request to close Xi and the
        // point at which the runtime is in a position to exit.
        //
        // If for some reason we get here without the machine having
        // made this transition, proceed with an ordinary exit.
        //
        const p = mr.state ().phase;
        const a: close_after = p.kind === "closing"
          ? p.after
          : {kind: "quit"};

        switch (a.kind)
        {
          case "play":
            // The machine has finished dealing with the installation
            // and has asked us to start the game using the client it
            // has selected.
            //
            // Defer this until the next turn of the event loop so
            // that the runtime has an opportunity to return from its
            // exit procedure before we get into the business of
            // starting the game.
            //
            setImmediate (() => {start_play (a.client);});
            break;

          case "restart":
            // A restart of Xi is currently associated with applying
            // an update to Xi itself.
            //
            // By this point the machine has gone through the same
            // closing procedure as it would have gone through had
            // the user simply asked to quit. We can now arrange for
            // the updater to apply the pending update and terminate
            // this instance of Xi.
            //
            // @@ Under what circumstances could we get a restart
            //    request without having an updater? Currently we
            //    would simply exit in this case.
            //
            if (updates !== null)
              apply_pending (updates, [], log);

            quit ();
            break;

          case "quit":
            quit ();
            break;

          default:
            unreachable (a);
        }
      },

    }, boot (mode));

    // We now have a runtime to which we can direct subsequent events
    // arriving from the services and the page.
    //
    // Retain a reference to it in main_rt, too, so that the code
    // concerned with the main machine can refer to this particular
    // runtime independently of which runtime is currently published
    // through rt.
    //
    rt = mr;
    main_rt = mr;

    // We may have learned of an update to Xi before we got around to
    // creating the main machine. In this case there was no main runtime
    // to which we could report the update at the time.
    //
    // Report it now that the runtime is in place so that the machine
    // can account for it in its current state.
    //
    if (xi_update !== null)
      mr.report_update (xi_update);
  };

  // Decide which machine to start.
  //
  // Starting Xi without a request to play the game is simple
  // enough. Start the main machine and let it establish what
  // there is to do given the current state of the installation.
  //
  // A request to play the game has a somewhat different lifetime.
  // We expect Xi to get the requested client into a state in
  // which it can be started, start it, and go away. In particular,
  // the normal outcome of starting Xi in this capacity is that
  // the user never sees the main window.
  //
  const start_play = (c: client): void =>
  {
    if (shown === "main")
    {
      shown = "play";
      size_window (w, shown);
    }

    const pr = new runtime ({
      ...deps,
      machine: play_machine,

      exit:    (): void =>
      {
        // The play machine can discover that there is no
        // installation that it can use to start the game.
        // In this case it exits in the onboarding phase, which
        // is its way of telling us that the main machine should
        // take over.
        //
        // Note that we want to keep the window and the services
        // that we have already constructed. The main machine
        // can start using them once the play runtime is done.
        //
        if (pr.state ().phase.kind === "onboarding")

          // Defer the construction of the main runtime until
          // we have returned from the play runtime.
          //
          // In particular, constructing the main runtime may
          // result in a presentation of its initial state. We
          // want this to happen after the play runtime has
          // finished processing the event which resulted in
          // its exit.
          //
          // The dispatch indirection above will then refer to
          // the main runtime from that point onwards.
          //
          setImmediate (start_main);
        else
          quit ();
      },

    }, play_boot (c));

    // The play runtime is now the recipient of the events
    // originating outside the machine.
    //
    // Note the assumption here and in start_main() that the
    // construction of a runtime cannot synchronously result in
    // an event being dispatched through rt before we have had a
    // chance to assign it.
    //
    // @@ Similarly, the exit handler above refers to pr, which
    //    will only have been initialized once construction of
    //    the runtime completes. Keep this in mind if we change
    //    how the runtime starts processing its initial state.
    //
    rt = pr;
  };

  if (play === null)
    start_main ();
  else
    start_play (play);

  // At this point we have taken care of any update downloaded during
  // a previous run of Xi. See if there is a newer version available
  // and, if so, download it so that we have it ready to apply the
  // next time Xi is started.
  //
  // There is no need to involve the user in this or hold up the
  // startup of Xi until we have heard back from the server. For all
  // we know the user may be starting Xi without a working Internet
  // connection to play a game they already have installed.
  //
  // Note that Velopack does not provide a way for us to cancel the
  // download. Seeing that it is safe to exit Xi partway through it,
  // we don't need to account for it when arranging for Xi to quit
  // either. If we didn't get as far as preparing the update, we will
  // have another go at it the next time Xi is started.
  //
  if (updates !== null)
  {
    void download_update (updates, log).then ((v) =>
    {
      if (v === null)
        return;

      xi_update = v;
      main_rt?.report_update (v);
    });
  }

  // Intercept an attempt to close the window.
  //
  // For example, the user could ask the window manager to close
  // Xi during the installation of the game. At this point the
  // machine may have an operation running and needs to be able
  // to arrange for its cancellation, potentially waiting for it
  // to finish before permitting the process to exit.
  //
  // Consequently the window manager's request has the same
  // meaning to the machine as a request to close Xi originating
  // from the page.
  //
  w.on ("close", (e) =>
  {
    // If the machine has already arranged for us to exit, then
    // this is the close event we have been expecting. Let
    // Electron proceed with closing the window.
    //
    if (exited)
      return;

    // Keep the window alive for as long as it takes the machine
    // to deal with the request. The eventual call to quit()
    // above will arrange for it to be closed.
    //
    e.preventDefault ();
    dispatch ({kind: "close"});
  });

  // A subsequent invocation of Xi ends up here on account of the
  // single instance lock that we acquired at the beginning of
  // main().
  //
  // In particular, double-clicking a game shortcut need not
  // result in a new instance of Xi. The running instance may
  // already be doing something with the installation and the
  // machine has to decide what the request means in its current
  // state.
  //
  // Pass the client specified in the command line, if any, to
  // the machine. It can then deal with an ordinary request to
  // open Xi independently of a request to start a game.
  //
  app.on ("second-instance", (_e, argv) =>
  {
    dispatch ({kind: "second_instance", client: play_client_of (argv)});
  });

  // Finally load the page.
  //
  // By doing this last we know that by the time the page gets
  // around to sending its ready message, there is a channel
  // available to receive it and a machine from which we can
  // obtain a presentation.
  //
  // Note that the window will make itself visible once Electron
  // tells us that the renderer is ready to be shown (see
  // open_window()).
  //
  await w.loadURL (page.href);
}

// Failures that make it out of main() are failures for which we
// haven't managed to provide the normal machinery that Xi uses to
// report a failure to the user, or failures in putting that
// machinery together.
//
// There may be no window available at this point and we may not
// even have managed to open the log. Report the failure to
// standard error, which is the means of reporting it that we can
// reasonably expect to have available.
//
// Exit with a failure status. There is little point in trying to
// go through the machine's closing procedure here since we don't
// know how far we got in constructing it.
//
// @@ If we failed after opening the log, we currently make no
//    attempt to close it explicitly. Perhaps arrange for startup
//    failures to be reported through the log once it becomes
//    available.
//
main ().catch ((e: unknown) =>
{
  console.error ("error: unable to start:", e);
  app.exit (1);
});
