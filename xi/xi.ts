import {
  execFile,
  spawn,
} from "node:child_process";

import {
  access,
  mkdir,
  readdir,
  readFile,
  realpath,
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
  net,
  safeStorage,
  shell,
} from "electron";

import SteamUser from "steam-user";

import {
  channels,
} from "./shared/channel";

import {
  contract_error,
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
  is_steam_deck,
  run_to_end,
  start_detached,
  steam_process_running,
  which,
} from "./main/platform/process";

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
  client,
} from "./shared/view";

import type {
  boot_mode,
} from "./main/core/step";

import type {
  install_xi_deps,
} from "./main/operations/install-xi";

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

declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

type platform = "win32" | "linux";

const cdn_root = "https://cdn.iw4x.io/";

// IW4x's forum, where the error page's Get help goes, in the browser. It is
// the only page Xi opens.
//
const help_url = "https://forum.iw4x.io/";

function
harden_web_contents (wc: WebContents): void
{
  wc.setWindowOpenHandler ((d) =>
  {
    if (d.url === help_url)
      shell.openExternal (help_url).catch (() => {});

    return {action: "deny"};
  });
  wc.on ("will-frame-navigate", (e) => {e.preventDefault ();});
  wc.on ("will-redirect",       (e) => {e.preventDefault ();});
  wc.on ("will-attach-webview", (e) => {e.preventDefault ();});
}

function
harden_session (s: Session): void
{
  s.setPermissionRequestHandler ((_wc, _p, cb) => {cb (false);});
  s.setPermissionCheckHandler (() => false);
  s.setDevicePermissionHandler (() => false);
  s.setDisplayMediaRequestHandler ((_r, cb) => {cb (null);});
  s.on ("will-download", (e) => {e.preventDefault ();});
}

// Return the platform, one of the two that Xi supports.
//
function
current_platform (): platform
{
  const p = process.platform;

  if (p !== "win32" && p !== "linux")
    throw new Error (`unsupported platform ${p}`);

  return p;
}

// Return the platform's directory for an application's data, which on Linux
// is also where the applications menu lives.
//
function
data_home (p: platform): string
{
  const env = process.env;
  const d   = p === "win32" ? env["LOCALAPPDATA"] : env["XDG_DATA_HOME"];

  if (d !== undefined && d !== "")
    return d;

  return p === "win32"
    ? join (homedir (), "AppData", "Local")
    : join (homedir (), ".local", "share");
}

// Return the applications menu: the Start menu's programs, where the
// shortcuts service makes its own IW4x folder, and the XDG applications
// directory.
//
function
menu_directory (p: platform): string
{
  return p === "win32"
    ? join (app.getPath ("appData"),
            "Microsoft", "Windows", "Start Menu", "Programs")
    : join (data_home (p), "applications");
}

// Return the Xi that shortcuts start, which has to survive an update. On
// Windows Xi runs from Velopack's current\, which an update replaces, so
// it is the stub of the same name beside it. On Linux it is the AppImage,
// since the executable we run lives in the AppImage's mount.
//
// @@ Unpackaged, this is the Electron binary, which starts nothing useful
//    without the application's path.
//
function
xi_path (p: platform): string
{
  const e = process.execPath;

  if (!app.isPackaged)
    return e;

  if (p === "win32")
    return join (dirname (dirname (e)), basename (e));

  return process.env["APPIMAGE"] ?? e;
}

// Return the directory of the files that forge packages as extra resources
// (the clients' images, Xi's icon), which otherwise come from the
// repository's assets.
//
function
resources_directory (): string
{
  return app.isPackaged
    ? process.resourcesPath
    : join (app.getAppPath (), "assets");
}

// Load the clients' images, the IW4x launcher's.
//
async function
load_artwork (): Promise<ReadonlyMap<client_id, client_art>>
{
  const dir = join (resources_directory (), "artwork");

  const r = new Map<client_id, client_art> ();

  for (const c of ["iw4x", "iw4x-mm"] as const)
  {
    const read = (k: string): Promise<Uint8Array> =>
      readFile (join (dir, `${c}-${k}.png`));

    const [icon, wide, cover, hero, logo] = await Promise.all (
      [read ("icon"), read ("wide"), read ("cover"), read ("hero"),
       read ("logo")]);

    r.set (c, {icon, wide, cover, hero, logo});
  }

  return r;
}

// Return the client of a --play argument among the arguments, null if there
// is none, and none we know. The shortcuts name the clients their own way
// (iw4x-mm), which the protocol doesn't (iw4x_mm).
//
function
play_client_of (argv: readonly string[]): client | null
{
  const i = argv.indexOf ("--play");

  switch (i < 0 ? undefined : argv[i + 1])
  {
    case "iw4x":    return "iw4x";
    case "iw4x-mm": return "iw4x_mm";
    default:        return null;
  }
}

// Return the real path of a file, null if there is none.
//
async function
real_path (path: string): Promise<string | null>
{
  try
  {
    return await realpath (path);
  }
  catch
  {
    return null;
  }
}

// Return how Xi boots. Only a packaged Xi on Linux runs from an AppImage
// (APPIMAGE, which its runtime sets), and only one that isn't the installed
// Xi installs it, and hands over to it once there is one.
//
async function
boot_mode_of (p: platform, installed: string): Promise<boot_mode>
{
  const a = process.env["APPIMAGE"];

  if (p !== "linux" || !app.isPackaged || a === undefined)
    return {kind: "installed"};

  const i = await real_path (installed);

  if (i !== null && i === await real_path (a))
    return {kind: "installed"};

  return i !== null
    ? {kind: "hand_over"}
    : {kind: "install_xi", destination: installed};
}

// Start the installed Xi, detached, resolving once it has started. It needs
// our single-instance lock, which we give up first and ask for again when
// it doesn't start. It starts with none of our arguments and without what
// the AppImage's runtime set for us, which its own sets again.
//
function
start_installed (installed: string): Promise<void>
{
  const ours = new Set (["APPIMAGE", "APPDIR", "ARGV0", "OWD"]);
  const env  = Object.fromEntries (
    Object.entries (process.env).filter (([k]) => !ours.has (k)));

  return new Promise ((resolve, reject) =>
  {
    app.releaseSingleInstanceLock ();

    const c = spawn (installed, [], {detached: true, stdio: "ignore", env});

    c.once ("spawn", () =>
    {
      c.unref ();
      resolve ();
    });

    c.once ("error", (e) =>
    {
      app.requestSingleInstanceLock ();
      reject (e);
    });
  });
}

// Mark a desktop entry as trusted, which GNOME wants before it starts one
// from the desktop. Without GVfs there is no such mark, and gio fails, which
// the shortcuts service ignores.
//
async function
trust_desktop_entry (file: string): Promise<void>
{
  await promisify (execFile) ("gio",
                              ["set", file, "metadata::trusted", "true"],
                              {timeout: 10_000});
}

// The encryptor on safeStorage. Linux's basic_text backend encrypts with
// a key that is the same everywhere, which protects nothing, so we treat it
// as no secret store at all.
//
const safe_storage: encryptor = {
  available: async (): Promise<boolean> =>
    await safeStorage.isAsyncEncryptionAvailable () &&
    (process.platform !== "linux" ||
     safeStorage.getSelectedStorageBackend () !== "basic_text"),

  encrypt: (text): Promise<Uint8Array> =>
    safeStorage.encryptStringAsync (text),

  decrypt: async (data): Promise<string> =>
    (await safeStorage.decryptStringAsync (Buffer.from (data))).result,
};

// Make a Steam client on SteamUser, in the adapter's names.
//
function
make_steam_client (o: steam_client_options,
                   on: steam_client_events): steam_client
{
  const u = new SteamUser ({
    dataDirectory:      o.data_directory,
    enablePicsCache:    o.enable_pics_cache,
    autoRelogin:        o.auto_relogin,
    renewRefreshTokens: o.renew_refresh_tokens,
  });

  u.on ("loggedOn",        () => {on.logged_on ();});
  u.on ("ownershipCached", () => {on.ownership_cached ();});
  u.on ("error",           (e) => {on.error (e);});
  u.on ("refreshToken",    (t) => {on.refresh_token (t);});
  u.on ("steamGuard",      (d, cb, w) => {on.steam_guard (d, cb, w);});

  return {
    log_on: (d): void =>
    {
      u.logOn ("token" in d
        ? {refreshToken: d.token}
        : {accountName: d.account, password: d.password});
    },

    log_off:    (): void => {u.logOff ();},
    owns_app:   (id) => u.ownsApp (id),
    owns_depot: (id) => u.ownsDepot (id),

    app_info: async (apps): Promise<ReadonlyMap<number, unknown>> =>
    {
      const r = await u.getProductInfo (apps, [], true);

      return new Map (Object.entries (r.apps).map (
        ([k, v]) => [Number (k), v.appinfo]));
    },

    manifest: async (a, d, gid) =>
      (await u.getManifest (a, d, gid, "public")).manifest,

    chunk: async (a, d, sha) =>
      (await u.downloadChunk (a, d, sha)).chunk,
  };
}

// The window's sizes: the main one, the canvas's boards, which the user can
// make larger, and play mode's, its splash boards, fixed.
//
type window_size = "main" | "play";

// Give the window the size. The main one is centred again, since it grows
// out of play mode's when play mode hands over.
//
function
size_window (w: BrowserWindow, s: window_size): void
{
  if (s === "play")
  {
    w.setMinimumSize (480, 300);
    w.setSize (480, 300);
    w.setResizable (false);
    return;
  }

  w.setResizable (true);
  w.setMinimumSize (720, 520);
  w.setSize (960, 600);
  w.center ();
}

// Open the window, of the size, with the preload as the page's only way to
// the main process.
//
function
open_window (s: window_size): BrowserWindow
{
  // The page draws the canvas's shell, rounded corners included, so the
  // window has no frame of its own and is transparent outside the page.
  //
  const w = new BrowserWindow ({
    show:            false,
    width:           s === "play" ? 480 : 960,
    height:          s === "play" ? 300 : 600,
    minWidth:        s === "play" ? 480 : 720,
    minHeight:       s === "play" ? 300 : 520,
    resizable:       s === "main",
    frame:           false,
    transparent:     true,
    backgroundColor: "#00000000",
    webPreferences: {
      preload:          MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      sandbox:          true,
      contextIsolation: true,
      nodeIntegration:  false,
      webSecurity:      true,
      webviewTag:       false,
      devTools:         !app.isPackaged,
    },
  });

  w.once ("ready-to-show", () => {w.show ();});
  return w;
}

async function
main (): Promise<void>
{
  // Make sure we are the only Xi. A second start reaches this one as
  // second-instance, and quits.
  //
  if (!app.requestSingleInstanceLock ())
  {
    app.quit ();
    return;
  }

  app.enableSandbox ();

  // Xi has no menu, and none of Electron's default shortcuts (reload, the
  // developer tools) either.
  //
  Menu.setApplicationMenu (null);
  app.on ("web-contents-created", (_e, wc) => {harden_web_contents (wc);});
  app.on ("session-created",      (s) => {harden_session (s);});

  await app.whenReady ();

  const p = current_platform ();

  // Open the log, which also goes to standard error.
  //
  const lf = await open_log_file (app.getPath ("logs"));
  const log: logger = new json_logger ([lf, stderr_sink]);

  // The machine's events go to the runtime, which we can only make once
  // everything it needs is there. Nothing dispatches before then: Steam's
  // events need a sign-in, and the window's need the window.
  //
  let rt: {dispatch (e: event): void} | null = null;

  const dispatch = (e: event): void =>
  {
    if (rt === null)
      throw new contract_error (`${e.kind} before the runtime`);

    rt.dispatch (e);
  };

  // Make the services.
  //
  const user_data   = app.getPath ("userData");
  const icons       = join (data_home (p), "xi", "icons");
  const xi          = xi_path (p);
  const art         = await load_artwork ();
  const installed   = join (data_home (p), "xi", "Xi.AppImage");
  const mode        = await boot_mode_of (p, installed);
  const clock       = make_clock ();
  const store       = new file_store (join (user_data, "state.json"));
  const credentials = new file_credential_store (
    join (user_data, "credentials.json"), safe_storage, log);

  const art_of = (c: client_id): client_art =>
  {
    const a = art.get (c);

    if (a === undefined)
      throw new contract_error (`no artwork for ${c}`);

    return a;
  };

  const steam = new steam_sessions ({
    make_client: make_steam_client,
    clock,
    events:      {
      guard: (ss, c, wrong_code): void =>
      {
        dispatch ({kind: "guard", op: ss, challenge: c, wrong_code});
      },
      token: (ss, token): void => {dispatch ({kind: "token", op: ss, token});},
    },
  });

  const cdn = new http_cdn ({
    root:  cdn_root,
    // Name Xi to the CDN, whose Cloudflare turns some agents away.
    //
    fetch: (url, init): Promise<Response> =>
    {
      const h = new Headers (init.headers);

      h.set ("user-agent", `Xi/${app.getVersion ()}`);
      return net.fetch (url, {...init, headers: h});
    },

    // Return early on abort, which the client sees in the signal.
    //
    wait: async (ms, sig): Promise<void> =>
    {
      try
      {
        await sleep (ms, undefined, {signal: sig});
      }
      catch
      {
        // Aborted, which is all that can go wrong.
      }
    },
  });

  const shortcuts = new file_shortcuts ({
    platform:   p,
    xi,
    desktop:    app.getPath ("desktop"),
    menu:       menu_directory (p),
    icons,
    icon:       (c): Uint8Array => art_of (c).icon,
    trust:      trust_desktop_entry,
    write_link: (file, l): Promise<void> =>
      shell.writeShortcutLink (file, "replace", {target:      l.target,
                                                 args:        l.args,
                                                 cwd:         l.cwd,
                                                 description: l.description,
                                                 icon:        l.icon,
                                                 iconIndex:   l.icon_index})
        ? Promise.resolve ()
        : Promise.reject (new Error (`unable to write ${file}`)),
  });

  const library = new file_steam_library ({
    xi,
    icons,
    art:              art_of,
    find_steam_root:  (): Promise<string | null> => find_steam_root (),
    process:          make_steam_process (),
    started_by_steam: process.env["SteamGameId"] !== undefined,
    wait:             (ms): Promise<void> => sleep (ms),
  });

  // What installing Xi needs, when Xi runs from an AppImage that isn't the
  // installed one.
  //
  const source = process.env["APPIMAGE"];

  const installer: install_xi_deps | null =
    mode.kind === "installed" || source === undefined
      ? null
      : {
        source,
        destination: installed,
        icon:        await readFile (join (resources_directory (),
                                           "xi.png")),
        icon_file:   join (data_home (p), "xi", "xi.png"),
        entry_file:  join (data_home (p), "applications", "xi.desktop"),
        copy:        copy_synced,
        log,
        start:       (): Promise<void> => start_installed (installed),
      };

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
    make_tree:       (root) => new file_tree (root, homedir ()),
    free_space:      (path) => node_drives_io.free_size (path),
    find_steam_root: () => find_steam_root (),
    list_drives:     () => list_drives (),
    installer,
    launcher:        {
      platform:         p,
      env:              process.env,
      log,
      started_by_steam: process.env["SteamGameId"] !== undefined,
      find_steam_root:  (): Promise<string | null> => find_steam_root (),
      exists:           (path): Promise<boolean> =>
        access (path).then (() => true, () => false),
      list:             (dir): Promise<readonly string[]> =>
        readdir (dir).catch (() => []),
      make_dir:         async (dir): Promise<void> =>
      {
        await mkdir (dir, {recursive: true});
      },
      write_text:       (path, text): Promise<void> => writeFile (path, text),
      start:            start_detached,
      run:              (c): Promise<number> => run_to_end (c, 60_000),
      is_deck:          is_steam_deck,
      steam_running:    steam_process_running,
      which:            (name): Promise<string | null> =>
        which (name, process.env["PATH"]),
      wait:             (ms): Promise<void> => sleep (ms),
    },
  });

  // Open the window, and the channel to its page. A message counts only
  // from the window's own main frame, showing our page.
  //
  const play = mode.kind === "installed"
    ? play_client_of (process.argv)
    : null;

  const w = open_window (play === null ? "main" : "play");

  const ch = new channel ({
    dispatch,
    log,
    send: (m): void => {w.webContents.send (channels.view, m);},
  });

  const ours = (e: IpcMainEvent): boolean =>
    e.sender === w.webContents                &&
    e.senderFrame === w.webContents.mainFrame &&
    e.senderFrame.url === MAIN_WINDOW_WEBPACK_ENTRY;

  ipcMain.on (channels.intent, (e, m: unknown) =>
  {
    if (ours (e))
      ch.receive (m);
  });

  ipcMain.on (channels.ready, (e) =>
  {
    if (ours (e))
      ch.ready ();
  });

  // Start the machine. Its exit is the only way out: closing the window is
  // an event, after which the machine waits for what is running.
  //
  let exited = false;

  const quit = (): void =>
  {
    exited = true;
    lf.close ().finally (() => {app.quit ();}).catch (() => {});
  };

  const deps = {
    run,
    clock,
    log,
    steam,
    publish: (m: presentation): void => {ch.publish (m);},
    focus:   (): void =>
    {
      if (w.isMinimized ())
        w.restore ();

      w.show ();
      w.focus ();
    },

    // Save a renewed token under its session's account. A failure throws,
    // which the runtime logs.
    //
    tokens: {
      save: async (ss: session_id, token: secret): Promise<void> =>
      {
        const c = steam.current (ss);

        if (c === null)
          throw new Error ("no session for the token");

        const r = await credentials.save (c.account, token);

        if (r.kind === "failed")
          throw r.error;
      },
    },
  };

  const start_main = (): void =>
  {
    if (play !== null)
      size_window (w, "main");

    rt = new runtime ({...deps, machine: main_machine, exit: quit},
                      boot (mode));
  };

  // Play mode, for a --play argument, when Xi runs installed. Its runtime
  // exits once the client has started, and for an installation that isn't
  // ready to play (onboarding), after which the main machine takes the
  // window. That happens once the play runtime has unwound.
  //
  if (play === null)
    start_main ();
  else
  {
    const pr = new runtime ({
      ...deps,
      machine: play_machine,
      exit:    (): void =>
      {
        if (pr.state ().phase.kind === "onboarding")
          setImmediate (start_main);
        else
          quit ();
      },
    }, play_boot (play));

    rt = pr;
  }

  w.on ("close", (e) =>
  {
    if (exited)
      return;

    e.preventDefault ();
    dispatch ({kind: "close"});
  });

  app.on ("second-instance", (_e, argv) =>
  {
    dispatch ({kind: "second_instance", client: play_client_of (argv)});
  });

  await w.loadURL (MAIN_WINDOW_WEBPACK_ENTRY);
}

main ().catch ((e: unknown) =>
{
  console.error ("error: unable to start:", e);
  app.exit (1);
});
