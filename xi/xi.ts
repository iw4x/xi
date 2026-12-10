import {
  app,
  BrowserWindow,
} from "electron";

import type {
  Session,
  WebContents,
} from "electron";

declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

function
harden_web_contents (wc: WebContents): void
{
  wc.setWindowOpenHandler (() => ({action: "deny"}));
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

function
open_window (): BrowserWindow
{
  const w = new BrowserWindow ({
    show: false,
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
  app.enableSandbox ();
  app.on ("web-contents-created", (_e, wc) => {harden_web_contents (wc);});
  app.on ("session-created",      (s) => {harden_session (s);});

  await app.whenReady ();

  // @@ If we end up with state associated with the window, it may make
  //    sense to introduce a main_window class that owns the
  //    BrowserWindow instance and manages its lifetime.
  //
  const w = open_window ();
  await w.loadURL (MAIN_WINDOW_WEBPACK_ENTRY);
}

main ().catch ((e: unknown) =>
{
  console.error ("error: unable to start:", e);
  app.exit (1);
});
