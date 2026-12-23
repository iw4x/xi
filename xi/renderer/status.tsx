import {
  Bar,
  Busy,
  Code,
  Head,
  Note,
  Page,
  failure_text,
  finishing_note,
  format_left,
  format_speed,
  format_size,
  useEstimate,
  useSpeed,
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
  failure,
  view,
} from "../shared/view";

// The pages that report on an operation Xi is performing (or was performing
// when something went wrong).
//
// By the time we get here the main process has already decided what state
// the installation is in and what the user can do about it. In particular,
// we should be careful about making any assumptions about the state of an
// installation based on what the user did on one of these pages. For example,
// clicking the pause button doesn't mean the download is now paused. We will
// get another presentation to this effect once the main process has dealt
// with the request.
//
interface props<k extends view["kind"]>
{
  readonly v:    view_of<k>;
  readonly send: send;
}

export function
Download ({v, send}: props<"downloading" | "pausing" | "paused">): ReactNode
{
  // We use the same page throughout the download, including the time it
  // takes to pause it. From the user's point of view this is still the same
  // operation and there is little reason for the page to change underneath
  // them just to acknowledge a click on the pause button.
  //
  // Note that we only have something from which to estimate the remaining
  // time when the download is actually running. In particular, feeding the
  // progress of a paused download to the estimate would make the time spent
  // paused appear to be time spent downloading at zero throughput. Pass
  // null in the other two states and let useEstimate() deal with this.
  //
  // We still call the hook in these states since a change in the kind of the
  // view can result in another render of this component.
  //
  const finishing = v.step === "finishing";
  const fetching  = v.kind === "downloading" && !finishing ? v : null;
  const left      = useEstimate (fetching, Date.now, v.phase);
  const speed     = useSpeed (fetching, Date.now, v.phase);

  // Normally we would like to tell the user how much longer they have to
  // wait. We may have to observe the download for some time before we have
  // a useful estimate, though (for example, just after resuming it). In this
  // case tell them which part of the installation we are working on.
  //
  // Once paused, the fact that we are waiting for the user to resume the
  // download is probably the most useful thing we can say here.
  //
  // @@ Perhaps we should say "Pausing..." in the lead as well? For now the
  //    button indicates this and we keep the rest of the page describing
  //    the download until it has actually stopped.
  //
  const lead = v.kind === "paused"
    ? "Paused"
    : finishing
      ? "Finishing up"
      : left !== null
        ? format_left (left)
        : v.phase === "depots"
          ? "Downloading Modern Warfare 2"
          : "Installing IW4x";

  // Note that the progress bar is common to the two parts of the
  // installation. We use whatever progress the main process supplies in
  // the view, leaving it to the latter to account for the transition from
  // the Steam depots to the IW4x files.
  //
  // The note about closing Xi is particularly useful here since installing
  // the game can take quite some time. The ability to carry on with the
  // installation on the next start is a property of the installation
  // machinery in the main process.
  //
  return (
    <Page send={send}>
      <Head icon="wordmark" title="Getting your game ready" lead={lead} />

      <Bar p={v}
        paused={v.kind === "paused"}
        label="Installing Modern Warfare 2 and IW4x"
        {...(speed === null ? {} : {extra: format_speed (speed)})} />

      <Note kind="info">
        {finishing
          ? finishing_note
          : "It's safe to close Xi. It will finish installing when you " +
            "open it again."}
      </Note>

      <div className="actions">
        {/*
          There is potentially some work to be done in the main process
          between receiving the pause intent and being in a position to
          resume the download again. We represent this interval with the
          pausing view.

          Keep the pause button around during this time but disable it.
          Once we get the paused view we can offer to resume the download.

          Note that we don't keep a separate paused flag here. Among other
          things, this allows us to show an installation that was already
          paused by the time this page was first displayed.
        */}
        {v.kind === "paused"
          ? <button type="button"
            className="pill primary"
            onClick={() => {send ({kind: "resume"});}}>
            Resume
          </button>
          : <button type="button"
            className="pill"
            disabled={v.kind === "pausing" || finishing}
            onClick={() => {send ({kind: "pause"});}}>
            {v.kind === "pausing" ? "Pausing…" : "Pause"}
          </button>}
      </div>
    </Page>
  );
}

// The page we show once checking the installation at startup has found
// something to download. Depending on what is missing, we may end up
// downloading pretty much the whole of IW4x again. So we give the user
// much the same facilities as during the initial download (see Download()).
//
// Note that we can end up here with a perfectly intact installation if
// the check found a newer release of the channel we are following. In
// this case we tell the user that we are updating the installation
// (see repair_fields).
//
export function
Repair ({v, send}: props<"repairing" | "repair_pausing" | "repair_paused">)
  : ReactNode
{
  // Only estimate how long the download is going to take for as long
  // as we are actually downloading. In particular, once the user has
  // asked to pause, the estimate is no longer of much use even though
  // we may still be receiving progress reports from the operation.
  //
  // Passing null to the hooks also makes sure we start estimating
  // afresh on resume (see Download()).
  //
  const finishing = v.step === "finishing";
  const fetching  = v.kind === "repairing" && !finishing ? v : null;
  const left      = useEstimate (fetching, Date.now);
  const speed     = useSpeed (fetching, Date.now);

  // Keep the title for the duration of the operation, including when
  // paused, so that it remains apparent what we are going to carry on
  // doing if the user resumes.
  //
  // There may be nothing to say about the time remaining for a little
  // while after we start (or resume) the download. In this case leave
  // the lead empty until we have a meaningful estimate.
  //
  const title = v.update ? "Updating IW4x" : "Restoring missing files";
  const lead  = v.kind === "repair_paused"
    ? "Paused"
    : finishing
      ? "Finishing up"
      : left !== null ? format_left (left) : "";

  return (
    <Page send={send}>
      <Head icon="wordmark" title={title} lead={lead} />

      <Bar p={v}
        paused={v.kind === "repair_paused"}
        label={title}
        {...(speed === null ? {} : {extra: format_speed (speed)})} />

      <Note kind="info">
        {finishing
          ? finishing_note
          : "It's safe to close Xi. It will finish when you open it again."}
      </Note>

      {/*
        Note that asking to pause the repair is asynchronous. We may
        have to wait a bit for the operation to get to a point where
        it can stop. Keep the Pause button in place during this time
        but disable it.

        Once we get to repair_paused we know that the previous verify
        operation is no longer running and can offer to resume.
      */}
      <div className="actions">
        {v.kind === "repair_paused"
          ? <button type="button"
            className="pill primary"
            onClick={() => {send ({kind: "resume"});}}>
            Resume
          </button>
          : <button type="button"
            className="pill"
            disabled={v.kind === "repair_pausing" || finishing}
            onClick={() => {send ({kind: "pause"});}}>
            {v.kind === "repair_pausing" ? "Pausing…" : "Pause"}
          </button>}
      </div>
    </Page>
  );
}

// A way out of a failure page.
//
// What constitutes recovery from a failure depends on what we were trying
// to do at the time. For some failures we can simply try the operation
// again. In other cases there is something else the user needs to do
// before we can carry on.
//
// Leave this decision to the page that knows the circumstances of the
// failure. From Failure()'s point of view all we need to know is what the
// button should say and what to do when it is clicked. We let the caller
// indicate which of these is the action we would normally expect the user
// to take.
//
interface way
{
  readonly label:   string;
  readonly primary: boolean;
  readonly send:    () => void;
}

// Most of the failure pages have an actual failure object from the main
// process. There is one somewhat special case, though: we can arrive at
// the conclusion that there isn't enough space on the drive without
// having failed to write anything to it.
//
// We would like to present this in much the same way as a failure due to
// the file system running out of space. Represent it here with just its
// class since there is no actual error code associated with it.
//
type cause = failure | "no_space";

function
class_of (c: cause): failure["class"]
{
  // From the point of view of the appearance of the page, the result of
  // checking the available space and a failure with the no_space class
  // amount to the same thing.
  //
  return c === "no_space" ? "no_space" : c.class;
}

function
Failure ({send,
          title,
          c,
          lead,
          ways}: {readonly send:  send;
                  readonly title: string;
                  readonly c:     cause;
                  readonly lead?: string;
                  readonly ways:  readonly way[]}): ReactNode
{
  // The class of the failure tells us how much we know about what went
  // wrong and, to some extent, what we can usefully tell the user about
  // it. For the common cases that the user can do something about we have
  // a more recognizable icon. For everything else we use the generic
  // error icon.
  //
  const k    = class_of (c);
  const icon = k === "network" ? "offline" : k === "no_space" ? "full"
    : "error";

  // In most cases the explanation of the failure can be derived from the
  // failure itself (see failure_text()). The caller may know a bit more
  // about the circumstances under which it occurred, though, in which case
  // it can supply a more useful explanation.
  //
  // In particular, for the no_space view we expect the caller to supply
  // the explanation since it knows how much space we are short of and
  // where (see NoSpace() below).
  //
  return (
    <Page send={send} width={480}>
      <Head icon={icon}
        title={title}
        lead={lead ?? (c === "no_space" ? "" : failure_text (c))} />

      {/*
        A temporary loss of connectivity can look fairly alarming to
        someone who has already spent an hour downloading the game. We
        know the installation is intended to survive such an interruption,
        so it is worth telling the user this explicitly.

        The same applies to running out of space. The user should know
        that they can go and make some room on the drive without having
        to start the installation from the beginning.
      */}
      {k === "network" &&
        <Note kind="info">
          Nothing is lost. Installing will continue once you're back online.
        </Note>}

      {k === "no_space" &&
        <Note kind="info">
          Nothing is lost. Installing will continue once there's enough
          space.
        </Note>}

      {/*
        Only show the error code in cases where it may tell us something
        beyond what is already explained on the page. For example, there
        is little the user can do with the underlying error code for a
        failure that we have already established to be a network problem.

        For an unclassified failure the code may be the only useful piece
        of information we have when the user comes to ask for help.

        We include it for in_use as well since knowing exactly how the
        operation failed may help establish what is keeping Xi from
        accessing the file.

        Naturally, we need an actual failure object to do any of this.
      */}
      {c !== "no_space" && (k === "other" || k === "in_use") &&
        <Code f={c} />}

      <div className="actions">
        {/*
          Offer to get help if we couldn't classify the failure into
          something for which we have a useful explanation.

          For now we take the user to the forum. Note that this is a
          regular external link whose handling is left to the window
          machinery.

          @@ Perhaps at some point we should have a more specific place
             to send the user, with some instructions on what information
             to include when reporting a problem with Xi.
        */}
        {k === "other" &&
          <a className="pill"
            href="https://forum.iw4x.io/"
            target="_blank"
            rel="noreferrer">
            Get help
          </a>}

        {/*
          The order of the remaining buttons is up to the caller. We
          expect their labels to be distinct within a page and use them
          as the React keys.

          Note that the callback is supplied by the caller as well. This
          keeps this component independent of the circumstances under
          which we ended up on the failure page.
        */}
        {ways.map ((w) =>
          <button key={w.label}
            type="button"
            className={w.primary ? "pill primary" : "pill"}
            onClick={w.send}>
            {w.label}
          </button>)}
      </div>
    </Page>
  );
}

export function
Failed ({v, send}: props<"failed">): ReactNode
{
  // This is the fairly general case of an operation having failed without
  // the main process having anything more to tell us about the state of
  // the installation (cf. unreadable, damaged, etc.).
  //
  // We can make the page a bit more useful for the common case of a
  // network failure. Most of the work involved in installing IW4x requires
  // a working internet connection and asking the user to check theirs is
  // a reasonable first thing to do.
  //
  const title = v.failure.class === "network"
    ? "No internet connection"
    : "Something went wrong";

  const lead = v.failure.class === "network"
    ? "Xi needs the internet to install IW4x. Please check your network " +
      "connection and try again."
    : undefined;

  // If we have no explanation of our own, leave the lead unspecified and
  // let Failure() derive one from the failure object. Note that with exact
  // optional property types we have to omit the property altogether in
  // this case.
  //
  // As for what we are going to retry, this is something the main process
  // knows from the state in which the operation failed. All we send here
  // is the user's intent to try again.
  //
  return (
    <Failure send={send}
      title={title}
      c={v.failure}
      {...(lead === undefined ? {} : {lead})}
      ways={[{label:   "Try again",
              primary: true,
              send:    (): void => {send ({kind: "retry"});}}]} />
  );
}

export function
Unreadable ({v, send}: props<"unreadable">): ReactNode
{
  // There appears to be a settings file but we couldn't read it. At this
  // point we may know very little about the installation it describes.
  //
  // Note that this is distinct from the damaged case below where we have
  // established that there is something wrong with the contents of the
  // file and have kept a copy of it.
  //
  // Here the failure could be something transient (for example, another
  // process temporarily preventing us from opening the file). Give the
  // user a chance to rectify the problem and try reading it again. In
  // particular, we don't offer to start over with a new installation
  // from this page.
  //
  return (
    <Failure send={send}
      title="Xi couldn't read its settings"
      c={v.failure}
      ways={[{label:   "Try again",
              primary: true,
              send:    (): void => {send ({kind: "retry"});}}]} />
  );
}

export function
HandoverFailed ({v, send}: props<"handover_failed">): ReactNode
{
  // We got here trying to hand over to the installed copy of Xi. There is
  // another copy running already (the one displaying this page) from
  // which we can presumably repair the installation of Xi itself.
  //
  // It is worth explaining what we mean by repair here since someone
  // familiar with game launchers may reasonably expect this to involve
  // verifying their game files. What we are offering to repair is the
  // installed copy of Xi.
  //
  // The main process knows which copy we are running from and where the
  // installed copy should be. The repair intent needs no further
  // information from us.
  //
  return (
    <Failure send={send}
      title="Xi couldn't start"
      lead={"The installed Xi didn't start. Repairing it installs this " +
            "copy in its place."}
      c={v.failure}
      ways={[{label:   "Repair Xi",
              primary: true,
              send:    (): void => {send ({kind: "repair_xi"});}}]} />
  );
}

// Return a rough indication of how long the user has to wait until the
// specified time.
//
// We expect both times to be expressed in milliseconds since the epoch.
// Take the current time as an argument so that we can test the formatting
// without having to arrange for a particular reading of the clock.
//
export function
format_wait (at_ms: number, now_ms: number): string
{
  // We round up to a whole minute since telling someone to wait five
  // minutes when they actually have to wait another six is probably less
  // useful than being a little conservative here.
  //
  const minutes = Math.ceil ((at_ms - now_ms) / 60_000);

  // Treat anything up to a minute the same way. Note that we can end up
  // here with a negative number of minutes as well, for example, if the
  // time has already passed by the time we render the view that describes
  // it.
  //
  // The caller is expected to know whether the user can actually retry
  // the operation. We are only concerned with putting the time in a
  // reasonably human-readable form.
  //
  if (minutes <= 1)
    return "about a minute";

  if (minutes < 60)
    return `about ${String (minutes)} minutes`;

  // For longer periods an approximation in hours should suffice. There
  // is probably little point in telling the user they need to come back
  // in 173 minutes when we can say about three hours.
  //
  // Note that at this point we round to the nearest hour. The resulting
  // text is meant to give the user an idea of when to come back and
  // doesn't establish the actual time at which retrying becomes possible.
  //
  const hours = Math.round (minutes / 60);

  return hours === 1 ? "about an hour" : `about ${String (hours)} hours`;
}

export function
RateLimited ({v, send}: props<"rate_limited">): ReactNode
{
  // Steam can temporarily prevent us from downloading the game. One way
  // for this to happen is for the user to have recently downloaded the
  // same game with the Steam client before coming to Xi.
  //
  // There is little we can do about this from the failure page. Trying
  // the download again immediately may accomplish nothing and, depending
  // on what Steam is limiting, could conceivably make matters worse.
  //
  // We may have some idea of how long we need to wait (retry_at_ms).
  // Whether we can retry at this point is conveyed separately by
  // retry_available. In particular, the presence of a time doesn't mean
  // the user must still wait until that time.
  //
  // Keep these two notions separate here. The time is for the user's
  // benefit and the flag determines what we allow them to do on the page.
  //
  return (
    <Page send={send} width={480}>
      <Head icon="error"
        title="Steam needs a break"
        lead={"Steam has limited downloads for a while. This can happen " +
              "when Steam recently installed or updated Modern Warfare 2."} />

      <Note kind="info">
        {/*
          Show the approximate remaining time if we have one and are
          still waiting to be able to retry. Otherwise there is little
          more we can usefully say beyond reassuring the user that the
          work done so far is still there.

          Note that Date.now() here is only used for formatting the time
          at which this page happens to be rendered. Passing that time
          doesn't by itself enable the button below.

          @@ We don't currently arrange for this text to be updated as
             time passes. This is probably fine if the user is expected
             to come back to Xi some hours later. We could make it update
             periodically if leaving this page open turns out to be a
             common thing to do.
        */}
        {v.retry_at_ms !== null && !v.retry_available
          ? "Nothing is lost. You can try again in " +
            `${format_wait (v.retry_at_ms, Date.now ())}.`
          : "Nothing is lost. Installing continues where it stopped."}
      </Note>

      <div className="actions">
        {/*
          Leave the decision as to when we can retry to the main process.
          Among other things, this means we don't have two independently
          maintained timers determining whether the download can resume.

          Once we receive a view in which retry_available is true, the
          same button becomes available to the user.
        */}
        <button type="button"
          className="pill primary"
          disabled={!v.retry_available}
          onClick={() => {send ({kind: "retry"});}}>
          Try again
        </button>
      </div>
    </Page>
  );
}

export function
NoSpace ({v, send}: props<"no_space">): ReactNode
{
  // What we want to tell the user here is how much more space they need
  // to make available on the drive. They may already have made quite a
  // bit of room for the installation and be short by a fairly small
  // amount.
  //
  // Clamp the difference to zero so that we don't end up formatting a
  // negative size should the reported figures suggest there is now
  // enough space.
  //
  // Note that this is based on the figures supplied with the view. The
  // amount of space on the drive may well have changed by the time the
  // user gets to read the message. We leave it to the main process to
  // check again when asked to retry.
  //
  const short = Math.max (0, v.required_size - v.free_size);

  // There are two ways out of this situation. The one we would normally
  // expect the user to take is to make some room on the current drive
  // and try again. They may have another drive with enough room, though,
  // in which case we can let them choose a different location.
  //
  // Note that choosing another location may involve doing something with
  // the part of the game we have already downloaded. All this is dealt
  // with by the installation machinery in response to change_location.
  // There is nothing we need to do to the old location here.
  //
  // We pass just the no_space class to Failure() since this view doesn't
  // necessarily describe an actual failure of a file system operation.
  //
  return (
    <Failure send={send}
      title="Not enough space"
      lead={`Your drive is full. Xi needs about ${format_size (short)} more ` +
            `to finish on ${v.location}. Please free up some space and try ` +
            "again."}
      c="no_space"
      ways={[{label:   "Choose another location",
              primary: false,
              send:    (): void => {send ({kind: "change_location"});}},
             {label:   "Try again",
              primary: true,
              send:    (): void => {send ({kind: "retry"});}}]} />
  );
}

export function
Unsupported ({send}: props<"unsupported">): ReactNode
{
  // We appear to be dealing with an installation set up by a newer
  // version of Xi. The settings may be perfectly valid as far as that
  // version is concerned but we cannot safely make use of them.
  //
  // In particular, there may be things about the installation that are
  // represented in a way this version of Xi doesn't know about. We
  // should leave the installation alone for a version of Xi that knows
  // what to do with it.
  //
  // There isn't much we can offer to do from this page besides explaining
  // the situation and letting the user close Xi.
  //
  // @@ Perhaps we should have a way to install a newer version of Xi
  //    directly from here. We would have to be careful about what we
  //    read from the unsupported installation in the process.
  //
  return (
    <Page send={send} width={480}>
      <Head icon="error"
        title="Xi needs an update"
        lead={"Your installation was set up by a newer version of Xi. " +
              "Install the latest Xi to carry on."} />
    </Page>
  );
}

export function
Damaged ({v, send}: props<"damaged">): ReactNode
{
  // In this case the main process has established that there is something
  // wrong with the settings and has put them aside. We have the location
  // of the copy it kept in the view.
  //
  // We don't necessarily know what caused the damage. In fact, the saved
  // copy may be useful in figuring this out later. Show its path to the
  // user so they know where to find it should they need to ask for help.
  //
  // The path can be fairly long (especially on Windows with the settings
  // somewhere under the user's profile), so give this page a bit more
  // room.
  //
  return (
    <Page send={send} width={560}>
      <Head icon="error"
        title="Xi's settings were damaged"
        lead={"Xi kept a copy of them, and can start over with a new " +
              "installation."} />

      <Note kind="info">
        {/*
          Make the path selectable since we can reasonably expect the
          user to want to copy it into their file manager or into a
          message when asking for help.
        */}
        <span className="selectable path">{v.kept}</span>
      </Note>

      <div className="actions">
        {/*
          Starting over is something we want the user to explicitly ask
          us to do. There may still be an installation of the game on
          disk that the user would like to keep and the damaged settings
          may no longer tell us enough about it.

          What constitutes starting over in this situation is decided
          by the main process. This page merely gives it permission to
          proceed with that operation.
        */}
        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "start_over"});}}>
          Start over
        </button>
      </div>
    </Page>
  );
}

export function
InstallXi ({send}: props<"install_xi">): ReactNode
{
  // There is a somewhat unusual step in getting started with Xi on Linux
  // in that the copy the user downloaded may itself need to be installed
  // before we can get on with installing the game.
  //
  // We want Xi to have a stable location from which it can be run and
  // where it can update itself. The user may have opened the downloaded
  // copy from somewhere under Downloads, for example, and may reasonably
  // expect to be able to clean that directory up later.
  //
  // Explain what is going to happen to Xi before asking the user to
  // proceed. Note that this operation concerns Xi itself. We haven't got
  // to the point of choosing where to install the game yet.
  //
  return (
    <Page send={send}>
      <Head icon="wordmark"
        title="Add Xi to your applications"
        lead={"Xi moves itself into your home folder and shows up in your " +
              "applications menu. It keeps itself up to date there."} />

      <div className="actions">
        <button type="button"
          className="pill primary"
          onClick={() => {send ({kind: "install_xi"});}}>
          Add to applications
        </button>
      </div>
    </Page>
  );
}

// The pages that have little more to do than tell the user what they are
// waiting for.
//
// These correspond to operations for which we don't currently have any
// useful notion of progress to show. Some of them may take a little longer
// than one would expect (a request to Steam, for example), so we would
// still like to give the user some idea of what is going on.
//
// Keep these together since for most of them the only thing that varies
// is what we say on the page.
//
export function
Waiting ({v, send}: props<
  | "installing_xi" | "handing_over" | "signing_in" | "checking_ownership"
  | "resolving" | "committing" | "restoring" | "finishing" | "recovering"
  | "verifying" | "closing">): ReactNode
{
  // Note that none of these pages starts the operation it describes.
  // By the time we receive the view the main process is already dealing
  // with it and at some point we should receive another presentation
  // telling us how it went.
  //
  // In particular, there is no need to arrange for an effect that runs
  // when one of these pages is mounted. The component can be rendered
  // any number of times without affecting the operation.
  //
  // Keep the switch exhaustive so that adding another kind to the above
  // union entails deciding what we are going to tell the user about it.
  //
  switch (v.kind)
  {
    case "installing_xi":
    {
      // We are installing Xi itself at this point. The wording should
      // make it apparent that the earlier request to add Xi to the
      // applications menu is being carried out.
      //
      return <Busy send={send} title="Adding Xi to your applications" />;
    }
    case "handing_over":
    {
      // There is already an installed copy of Xi and we are trying to
      // start it. If this goes well, the user should end up dealing
      // with that copy and the current one will go away.
      //
      // There is little reason to explain the mechanics of the handover
      // on this page. From the user's point of view Xi is still in the
      // process of starting.
      //
      return <Busy send={send} title="Starting Xi" />;
    }
    case "signing_in":
    {
      // We have submitted the sign-in request to Steam and are waiting
      // to hear back. This may result in a request for something else
      // from the user (a Steam Guard code, for example).
      //
      // Keep the account visible here since the sign-in form with the
      // account name on it is no longer being displayed.
      //
      return <Busy send={send}
        title="Signing in to Steam"
        lead={`As ${v.account}.`} />;
    }
    case "restoring":
    {
      // Here we are signing in again to carry on with an installation
      // that was interrupted earlier. For example, the user may have
      // closed Xi partway through downloading the Steam depots.
      //
      // We use much the same wording as for the initial sign-in but
      // explain why we are doing it. The user may have opened Xi
      // expecting the download to carry on immediately and seeing a
      // sign-in page again could suggest something has gone wrong.
      //
      return <Busy send={send}
        title="Signing in to Steam"
        lead={`As ${v.account}, to carry on with the download.`} />;
    }
    case "checking_ownership":
    {
      // Being signed in to Steam doesn't tell us whether this is an
      // account with which we can install Modern Warfare 2.
      //
      // There may be a bit of a delay between signing in and finding
      // out whether the game is available on the account. Make it
      // clear what we are doing during this time since the sign-in
      // itself has already succeeded.
      //
      return <Busy send={send}
        title="Checking your library"
        lead="Looking for Modern Warfare 2 in your Steam library." />;
    }
    case "resolving":
    {
      // We know which release channel the user wants to install from
      // and are in the process of finding the release we would
      // actually install.
      //
      // Keep the channel visible since we may have to wait for the
      // release information to arrive over the network.
      //
      // Note that we let the user go back from this page. At this
      // point they can still change their mind about the channel and
      // we leave it to the main process to deal with the outstanding
      // work if they do.
      //
      return <Busy send={send}
        title="Finding the latest release"
        lead={`On the ${v.channel} channel.`}
        back />;
    }
    case "committing":
    {
      // The user has asked us to go ahead with the installation and
      // we are getting things into a state from which we can start
      // downloading.
      //
      // There may be work involved here that has very little to do
      // with the download itself. We don't yet have any meaningful
      // progress to show on a download bar.
      //
      // Note that we don't offer to go back from here. The main process
      // may already have started making persistent changes based on
      // the choices the user made on the earlier pages.
      //
      return <Busy send={send} title="Getting ready to download" />;
    }
    case "finishing":
    {
      // Getting to the end of the download doesn't necessarily mean
      // we have a usable installation yet. There may still be work to
      // be done before we can offer to start the game.
      //
      // Give this part of the operation its own page so we don't
      // appear to be stuck at the end of the download. We will get
      // another view once the main process considers the installation
      // ready (or if something goes wrong getting it there).
      //
      return <Busy send={send} title="Finishing up" />;
    }
    case "recovering":
    {
      // We appear to have been in the middle of making a change to
      // the installation when Xi last stopped. The main process is
      // dealing with whatever was left of that operation on disk.
      //
      // From the user's point of view this is fairly unremarkable
      // since closing Xi in the middle of an operation is something
      // we explicitly tell them they can do. Describe it as carrying
      // on with some earlier work.
      //
      // Note that we leave it to the main process to decide at what
      // point it can accept another request to change the installation.
      //
      return <Busy send={send} title="Finishing an earlier change" />;
    }
    case "verifying":
    {
      // The main process needs to establish the state of the files
      // that make up the installation. This can potentially take some
      // time depending on how much of the installation it needs to
      // look at.
      //
      // Once the check finds something to download, we get one of the
      // repair views (see Repair()).
      //
      return <Busy send={send}
        title="Checking your files"
        lead="Making sure nothing is missing since last time." />;
    }
    case "closing":
    {
      // Closing Xi may involve more than just making the window go
      // away. For example, there may be a download in progress that
      // we need to bring to a suitable stopping point.
      //
      // By the time we receive this view the main process has already
      // accepted the request to close. Keep the user informed for as
      // long as the window is still around and leave its eventual
      // destruction to the main process.
      //
      return <Busy send={send} title="Closing" />;
    }
  }
}
