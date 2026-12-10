import {
  contextBridge,
  ipcRenderer,
} from "electron";

import {
  channels,
} from "./shared/channel";

// What the page gets from the main process, as window.xi: a way to send a
// message, and a way to receive presentations. The page is untrusted, so
// ipcRenderer itself never reaches it, and what it sends is passed on as
// it is, for the main process to decode.
//

contextBridge.exposeInMainWorld ("xi", {
  send: (m: unknown): void =>
  {
    ipcRenderer.send (channels.intent, m);
  },

  // Call f with each presentation, starting with the last one published,
  // and return a function that stops it.
  //
  subscribe: (f: (p: unknown) => void): (() => void) =>
  {
    const on = (_e: unknown, p: unknown): void => {f (p);};

    ipcRenderer.on (channels.view, on);
    ipcRenderer.send (channels.ready);

    return () => {ipcRenderer.off (channels.view, on);};
  },
});
