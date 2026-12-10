// The IPC channels between the preload and the main process: presentations
// go to the renderer on view, messages come from it on intent, and ready
// asks for the last presentation once the page listens.
//
export const channels = {
  view:   "xi:view",
  intent: "xi:intent",
  ready:  "xi:ready",
} as const;
