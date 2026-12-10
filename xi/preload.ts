import {
  contextBridge,
  ipcRenderer,
} from "electron";

import {
  channels,
} from "./shared/channel";

// Expose the page's end of the protocol with the main process as window.xi.
// This is the extent of what the page gets to see of Electron.
//
// The assumption here is that we cannot trust the code running in the
// page, including the code calling these functions. So we keep the actual
// IPC machinery on this side of the context bridge and provide functions
// whose effect on the main process is fixed by this implementation.
//
// Note that the main process makes the same assumption about the messages
// it receives. Having a preload script of our choosing between the page
// and the main process does not make the values originating in the page
// trustworthy.
//
contextBridge.exposeInMainWorld ("xi", {
  send: (m: unknown): void =>
  {
    // Pass the message on to the main process, which is where we decide
    // whether it constitutes an intent and, if so, whether that intent
    // makes sense in the current state of the machine.
    //
    // There is little point in doing any of this here since the main
    // process has to make these checks anyway. In particular, we have
    // no knowledge of the state of the machine in the preload.
    //
    // Note that the channel on which the message is sent is fixed. The
    // page gets to supply the contents of the message and that is about
    // the extent of its involvement in sending it.
    //
    ipcRenderer.send (channels.intent, m);
  },

  // Arrange for f() to be called with the presentations published by
  // the main process, starting with a replay of the latest presentation
  // (if there is one). Return a function that undoes the subscription.
  //
  subscribe: (f: (p: unknown) => void): (() => void) =>
  {
    // Electron calls its listeners with an event object followed by the
    // arguments supplied by the sender. All the page needs from this
    // invocation is the presentation itself.
    //
    // Note that passing f directly to ipcRenderer.on() would expose
    // the event object to the page. In particular, the event gives
    // access to Electron functionality that we went to some trouble
    // to keep on this side of the bridge.
    //
    // We will need this exact function object again when removing the
    // listener below, so keep it around for the duration of the
    // subscription.
    //
    const on = (_e: unknown, p: unknown): void => {f (p);};

    // There is a bit of a bootstrapping problem here. By the time the
    // page has loaded and got around to subscribing, the machine may
    // have already produced a presentation. Publishing the initial
    // presentation unconditionally on window creation would leave us
    // depending on the relative timing of the two processes.
    //
    // The arrangement we have instead is that the main process keeps
    // its latest presentation around and we ask for it once there is
    // someone on this end to receive it.
    //
    // Note the order of the following two calls. We must have installed
    // the listener by the time the main process gets around to answering
    // the ready message. With the listener in place, receiving the
    // initial presentation is the same as receiving any subsequent one.
    //
    // It is possible for the machine to publish another presentation
    // between these two calls (from the point of view of the main
    // process). In this case we may receive the same presentation twice,
    // once as part of the normal publication and once in response to
    // ready. This is fine since the receiver is expected to deal with
    // repeated presentations.
    //
    // @@ If we ever make presentations incremental, we will need to
    //    revisit these semantics. For now each presentation describes
    //    the complete view of the machine at the time it was produced.
    //
    ipcRenderer.on (channels.view, on);
    ipcRenderer.send (channels.ready);

    // Remove the listener installed by this invocation of subscribe().
    // Note that there may be other subscriptions to the same channel
    // which we must leave alone.
    //
    // The lifetime of a subscription is up to its caller. In particular,
    // the page may unsubscribe and subscribe again without being
    // reloaded, in which case the new subscription will go through the
    // same procedure of asking for the latest presentation.
    //
    return () => {ipcRenderer.off (channels.view, on);};
  },
});
