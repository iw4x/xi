import {
  SmallIcon,
  Spinner,
} from "./icons";

import {
  Bar,
  Code,
  Note,
  Wordmark,
  failure_text,
  finishing_note,
  format_left,
  useEstimate,
} from "./parts";

import type {
  ReactNode,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  view_of,
} from "./onboarding";

import type {
  client,
  failure,
} from "../shared/view";

// The pages we show when Xi is started to play a game. In this mode the
// user presumably wants to get into the game as soon as possible, so we
// use a small splash window with very little in the way of interaction.
//
// Normally the user will see this window for the duration of the update
// check (and possibly the update itself), after which the game starts.
// We only need to involve the user if something goes wrong and we cannot
// decide how to proceed without asking them.
//

// The names under which we present the clients to the user. Keep this
// mapping exhaustive so that if we add another client, we will have to
// decide what to call it here as well.
//
const names: {readonly [c in client]: string} = {
  iw4x:    "IW4x",
  iw4x_mm: "IW4x (mm)",
};

// The common part of the splash pages. The caller supplies everything
// that goes below the wordmark.
//
function
Shell ({send, children}: {readonly send:     send;
                          readonly children: ReactNode}): ReactNode
{
  // Note that we leave the close button available for the entire duration
  // of the play operation, including when we are updating the game.
  //
  // A click on this button is a request to close Xi. It is up to the main
  // process to decide how to go about closing in the current state. For
  // example, there may still be an update in progress that needs to be
  // brought to a point at which it is safe to exit.
  //
  // From the renderer's perspective we can carry on showing the current
  // page until we receive a presentation telling us otherwise.
  //
  return (
    <div className="splash">
      <button type="button"
        className="round close"
        aria-label="Close"
        onClick={() => {send ({kind: "request_close"});}}>
        <SmallIcon icon="close" />
      </button>
      <div className="column" data-content="">
        <Wordmark size="small" />
        {children}
      </div>
    </div>
  );
}

export function
Splash ({v, send}: {
  readonly v: view_of<"play_checking" | "play_updating" | "launching" |
                      "play_closing">;
  readonly send: send;
}): ReactNode
{
  const name = names[v.client];

  // Of the operations that we show here, updating is the only one for
  // which we currently have a meaningful notion of progress. In
  // particular, we don't know how long it will take to check for updates
  // and there is little point in trying to estimate this from the
  // renderer.
  //
  // Note that we call useEstimate() regardless of which page we are
  // about to render below. As far as React is concerned, these are all
  // invocations of the same component and the order in which we call
  // the hooks must remain the same.
  //
  // Passing null represents the absence of an operation for which we
  // can calculate an estimate. It also gives useEstimate() an
  // opportunity to discard the measurements from an earlier update
  // should we end up here again.
  //
  const finishing = v.kind === "play_updating" &&
                    v.progress?.step === "finishing";
  const left      = useEstimate (
    v.kind === "play_updating" && !finishing ? v.progress : null,
    Date.now);

  switch (v.kind)
  {
    case "play_checking":

      // At this point we don't yet know whether there is anything to
      // download. All we can tell the user is that we are looking for
      // an update.
      //
      // Note that we don't show the name of the client here. The update
      // check may concern content shared by the clients and we have yet
      // to find out what, if anything, needs updating.
      //
      return (
        <Shell send={send}>
          <p className="status" role="status">Checking for updates</p>
          <Spinner size="small" />
        </Shell>
      );

    case "play_updating":

      // Now that we have some progress to speak of, we can give the
      // user a better idea of how much longer they will have to wait
      // before the game starts.
      //
      // The progress itself comes from the main process and we pass it
      // straight through to Bar. The time remaining, on the other
      // hand, is something we estimate locally from the progress we
      // have been receiving.
      //
      // It may take a little time before we have enough information to
      // come up with a reasonable estimate. Until then we leave the
      // extra text out of the bar altogether.
      //
      // @@ We may want to revisit the usefulness of showing the time
      //    remaining here for particularly small updates. By the time
      //    the estimate becomes useful, the update may be nearly over.
      //
      return (
        <Shell send={send}>
          <p className="status" role="status">
            {finishing ? "Finishing up" : `Updating ${name}`}
          </p>
          <Bar p={v.progress}
            label={`Updating ${name}`}
            size="small"
            {...(left === null ? {} : {extra: format_left (left)})} />
          {finishing && <Note kind="info">{finishing_note}</Note>}
        </Shell>
      );

    case "launching":

      // We are done preparing the game and are now attempting to start
      // the requested client.
      //
      // Note that we still have a page for this state. The fact that
      // there is nothing left to download does not mean that we have
      // managed to start the game. Starting the process may take some
      // time and may itself fail, in which case we will get another
      // presentation.
      //
      return (
        <Shell send={send}>
          <p className="status" role="status">Starting {name}</p>
          <Spinner size="small" />
        </Shell>
      );

    case "play_closing":

      // The main process has started closing Xi. There may still be
      // some work outstanding that it needs to attend to before it can
      // actually exit.
      //
      // Keep the splash around in the meantime so that the user can
      // see that their request to close has been acted upon.
      //
      return (
        <Shell send={send}>
          <p className="status" role="status">Closing</p>
          <Spinner size="small" />
        </Shell>
      );
  }
}

// Return the text to show if we could not complete the play operation.
//
// The caller tells us whether it is possible to play with what is
// currently installed. This is something the main process has already
// established and we use it here to qualify what we say about the
// failure.
//
function
play_failure_text (f: failure, play_anyway: boolean): string
{
  // A network failure deserves some care in how we present it in play
  // mode. Consider the fairly common case of someone starting the game
  // on a machine that happens to have no internet connection at the
  // time. We won't be able to establish whether the game is up to date
  // but the installed version may still be perfectly usable.
  //
  // If this is the case, tell the user what we could not do and reassure
  // them that they can carry on playing. Otherwise, recovering the
  // connection may be necessary before they can get into the game.
  //
  if (f.class === "network")
    return play_anyway
      ? "Xi can't reach the internet to check for updates. You can still " +
        "play the version you have."
      : "Xi can't reach the internet. Check your connection and try again.";

  // For the rest of the failures the usual explanation should suffice.
  // We supplement it with the same assurance about the installed
  // version if we know that it can still be played.
  //
  // Note that there is no attempt here to infer this from the failure
  // class. For example, knowing why an update failed tells us very
  // little about the state in which the update has left the installation.
  // The main process is in a much better position to establish this.
  //
  return play_anyway
    ? `${failure_text (f)} You can still play the version you have.`
    : failure_text (f);
}

export function
PlayFailed ({v, send}: {readonly v: view_of<"play_failed">;
                        readonly send: send}): ReactNode
{
  // We have reached a point in the play operation where we need the
  // user to decide what to do next.
  //
  // Retrying is always offered here. There is no need for the renderer
  // to know at which point in the operation we failed since the main
  // process has retained enough context to work out what needs to be
  // retried.
  //
  // The more interesting case is when the failure still leaves us with
  // a playable installation. The presentation tells us this via
  // play_anyway, which we use both in the explanation of the failure
  // and in deciding whether to offer the corresponding action.
  //
  // Note that we make playing anyway the primary action if it is
  // available. Presumably the reason the user started Xi in this mode
  // was to play the game and they may be quite happy to leave dealing
  // with the failed update until the next time they start it.
  //
  // For failures that we cannot explain in more useful terms (class
  // "other"), we also show the failure code. This gives the user
  // something to refer to if they need help figuring out what went
  // wrong.
  //
  // As with the close button in Shell, the actions here merely send
  // intents. The page that we show after the user makes their choice
  // will come from the main process.
  //
  return (
    <Shell send={send}>
      <p className="message">{play_failure_text (v.failure, v.play_anyway)}</p>
      {v.failure.class === "other" && <Code f={v.failure} />}
      <div className="actions small">
        <button type="button"
          className="pill"
          onClick={() => {send ({kind: "retry"});}}>
          Try again
        </button>
        {v.play_anyway &&
          <button type="button"
            className="pill primary"
            onClick={() => {send ({kind: "play_anyway"});}}>
            Play anyway
          </button>}
      </div>
    </Shell>
  );
}
