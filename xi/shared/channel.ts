// The IPC channels used by the preload to communicate with the main process.
// Keep the names here so that both ends of the connection use the same
// strings (which would otherwise have to be kept in sync by hand).
//
// Note that there are two distinct reasons for the preload to contact the
// main process. Normally it is to convey an intent originating in the
// renderer, in response to which the main process may publish a new
// presentation. But when the page is first loaded, it needs to obtain the
// current presentation before the user has had a chance to do anything.
//
// This is what the ready channel is for. The main process may already have
// published a presentation by the time the renderer gets around to
// installing its listener. So we have the preload ask for the last
// presentation once the page is in a position to receive it. This way the
// main process need not concern itself with how far along the renderer is
// in its initialization.
//
export const channels = {
  view:   "xi:view",
  intent: "xi:intent",
  ready:  "xi:ready",
} as const;
