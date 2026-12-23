import {
  useState,
} from "react";

import {
  SmallIcon,
} from "./icons";

import {
  Cards,
  Switches,
  channel_cards,
  channel_of,
  place_names,
} from "./onboarding";

import {
  Bar,
  Busy,
  Head,
  Note,
  Page,
  finishing_note,
  format_left,
  menu_name,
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
  channel,
} from "../shared/intent";

import type {
  ready_fields,
  release,
} from "../shared/view";

// The page we normally show once IW4x has been installed. Note that
// what we know about the installation comes from the presentation
// supplied by the main process.
//
// There are a few things the user can change about the installation.
// We keep the changes they are contemplating local to the dialog in
// which they are making them, so dismissing the dialog leaves the
// installation as it was. Once the user confirms the changes, we send
// the corresponding intent to the main process. From that point on
// we are back to presenting whatever the main process tells us.
//
// An update is a somewhat special case. There is still some value in
// showing the user what they have installed and what it is being
// updated to, so we accommodate the update's progress on this page.
// For the other operations we leave this page altogether and present
// a page appropriate for what is being done to the installation.
//
type ready_view = view_of<"ready" | "updating" | "changing_shortcuts" |
                         "removing">;

type dialog = "updates" | "shortcuts" | "remove" | null;

const channel_names: Readonly<Record<channel, string>> = {
  stable:  "Stable",
  nightly: "Nightly",
  devel:   "Devel",
};

// The approximate order in which a release makes its way through the
// channels. We use this to decide whether a change of channel is likely
// to result in an older version of the game being installed.
//
// Note that this says nothing about any two particular releases. For
// example, Stable may temporarily have a newer release than Nightly
// following a fix that was made directly to the stable branch.
//
const channel_order: readonly channel[] = ["stable", "nightly", "devel"];

// Format the publication date for use next to a version in the release
// history.
//
function
format_date (ms: number): string
{
  // We already show the version itself, so the date is primarily there
  // to give the user some idea of how far back in the release history
  // they are looking. For now the day and month seem sufficient for this.
  //
  // Note that we leave the locale unspecified so that the browser formats
  // the date according to its locale settings, including the order of
  // the day and month.
  //
  // @@ Perhaps include the year for releases published in a previous
  //    calendar year? This will become more relevant once there is a
  //    substantial release history to choose from.
  //
  return new Date (ms).toLocaleDateString (undefined,
                                           {day: "numeric", month: "short"});
}

// Suggest a way of starting the game based on the shortcuts the user
// has chosen for this installation.
//
function
start_text (v: ready_fields): string
{
  // There may be more than one way of starting the game. For the purposes
  // of the short instruction under the page's heading, though, we only
  // need to suggest one of them. The Shortcuts row below shows the user's
  // complete choice.
  //
  // Prefer the desktop since this is presumably the shortcut the user
  // will have the easiest time finding.
  //
  if (v.shortcuts.desktop)
    return "Start IW4x from the shortcut on your desktop.";

  // The name of the place where applications are listed differs between
  // Windows and Linux, so let menu_name() supply the appropriate wording.
  //
  if (v.shortcuts.menu)
    return `Start IW4x from your ${menu_name ()}.`;

  // Note that the user's choice of shortcuts may outlive the Steam
  // installation. For example, the user could have uninstalled Steam
  // since setting up IW4x. So check whether Steam is still installed
  // before suggesting that they start the game from there.
  //
  if (v.shortcuts.steam && v.steam_installed)
    return "Start IW4x from your Steam library.";

  // Starting the game through Xi is the fallback that does not depend
  // on the user's choice of shortcuts. In particular, it is perfectly
  // valid to have an installation with none of the shortcuts enabled.
  //
  // @@ What about missing shortcuts? At the moment we go by the user's
  //    recorded choice here and indicate separately that some of the
  //    shortcuts need to be put back. We don't have information about
  //    which particular shortcut is missing.
  //
  return "Start IW4x from Xi.";
}

// The common shell of a dialog shown over the ready page. The caller
// supplies the contents of the dialog and the action that is to be
// performed when the user confirms their choice.
//
// We expect the caller to take care of closing the dialog, including
// after confirming the action.
//
function
Dialog ({title,
         lead,
         alert,
         children,
         action,
         on_cancel}: {readonly title:     string;
                      readonly lead:      string;
                      readonly alert?:    boolean;
                      readonly children:  ReactNode;
                      readonly action:    {readonly label:    string;
                                           readonly danger?:  boolean;
                                           readonly disabled: boolean;
                                           readonly run:      () => void};
                      readonly on_cancel: () => void}): ReactNode
{
  // There is very little the shell needs to know about the dialog it is
  // presenting. In particular, whether the current choice amounts to
  // something we can apply is a question for the caller, which passes
  // the answer to us in action.disabled.
  //
  // We use the alert dialog role for a confirmation that warrants the
  // user's immediate attention (currently the removal of Xi). Note that
  // this is independent of whether the action should be styled as
  // destructive, even though the two happen to go together in that
  // particular dialog.
  //
  // @@ The scrim and aria-modal describe the intended modality of the
  //    dialog but we still need to arrange for keyboard focus to stay
  //    inside it and to return to the control that opened it afterwards.
  //    Perhaps this is something we should eventually do here for all
  //    the dialogs.
  //
  return (
    <div className="scrim">
      <div className="dialog"
        role={alert === true ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-label={title}>
        <h2>{title}</h2>
        <p className="lead">{lead}</p>

        {children}

        <div className="dialog-actions">
          <button type="button" className="pill" onClick={on_cancel}>
            Cancel
          </button>

          <button type="button"
            className={action.danger === true ? "pill danger" : "pill primary"}
            disabled={action.disabled}
            onClick={action.run}>
            {action.label}
          </button>
        </div>
      </div>
    </div>
  );
}

// What accepting the current choice in the Updates dialog would amount
// to. We calculate this in one place since both what we say on the
// confirmation button and what we do when it is pressed depend on the
// result.
//
// Note that following a channel again after holding a particular release
// is represented as a switch to that same channel.
//
type change =
  | {readonly kind: "none"}
  | {readonly kind: "switch"; readonly channel: channel; readonly label: string}
  | {readonly kind: "hold"; readonly release: release; readonly label: string};

function
change_of (v: ready_fields,
           picked: channel,
           version: release | "latest"): change
{
  // Deal with a change of channel first. The only release the dialog
  // lets the user select from another channel is its latest release
  // (see UpdatesDialog() below). The main process will resolve the
  // actual release to install when it gets the switch_channel intent.
  //
  if (picked !== v.channel)
    return {kind:    "switch",
            channel: picked,
            label:   `Switch to ${channel_names[picked]}`};

  // So the user has selected the channel the installation is already
  // on. There are two cases to consider here depending on whether the
  // installation follows this channel or is held at a particular
  // release.
  //
  // In the former case selecting Latest leaves the installation's update
  // policy as it is. The normal update machinery will take care of
  // installing a newer release when appropriate.
  //
  // In the latter case selecting Latest expresses a change in the
  // update policy even if the release we are currently holding happens
  // to still be the latest one in the channel. We represent this as a
  // switch to the current channel which, from the user's point of view,
  // amounts to following that channel again.
  //
  if (version === "latest")
    return v.held === null
      ? {kind: "none"}
      : {kind:    "switch",
         channel: picked,
         label:   `Follow ${channel_names[picked]}`};

  // The user has selected a particular release from the history of the
  // installed channel. Use the release id to establish whether this is
  // the release we already have. The version string is for presentation
  // purposes and need not be sufficient to identify a particular build.
  //
  // For a different release we ask the main process to install it and
  // hold the installation there until the user chooses to follow a
  // channel again.
  //
  // @@ There is a subtlety here in that the user may be following the
  //    channel and wish to hold the release that happens to be installed
  //    at the moment. Comparing just the installed release id makes
  //    this a no-op. Perhaps we should take the existing hold into
  //    account here as well?
  //
  return version.id === v.installed
    ? {kind: "none"}
    : {kind: "hold", release: version, label: `Go back to ${version.version}`};
}

function
UpdatesDialog ({v,
                send,
                on_close}: {readonly v:        ready_fields;
                            readonly send:     send;
                            readonly on_close: () => void}): ReactNode
{
  // Start with the update policy of the installed game. If the installation
  // is held at a release then this release is what the user should see
  // selected when opening the dialog. Otherwise the installation follows
  // the latest release of its channel.
  //
  // Note that "latest" represents the user's choice to follow a channel
  // and remains meaningful as new releases are published. We keep it as
  // a distinguished value even when we happen to know which release is
  // currently the latest.
  //
  // The state here belongs to this particular opening of the dialog.
  // Closing the dialog disposes of it, so cancelling a prospective
  // change and opening the dialog again starts with the installed
  // game's update policy.
  //
  const [picked, set_picked] = useState<channel> (v.channel);
  const [version, set_version] = useState<release | "latest"> (
    v.held ?? "latest");

  // The history in the ready presentation belongs to the installed
  // channel. So we can offer a choice of earlier releases as long as
  // the user has selected that channel and its history has been loaded.
  //
  // For another channel we know its name and can ask to follow it. We
  // have no release history for it in this presentation. In particular,
  // we must be careful not to show releases from the installed channel
  // under the name of the newly selected one.
  //
  // Note that the first entry in a loaded history is the latest release
  // of that channel. We use it to make the Latest entry a little more
  // informative and start the list of individually selectable releases
  // at the second entry.
  //
  // It is possible for us to have no latest release to show here, in
  // which case the plain "Latest" label will do.
  //
  const h       = v.history;
  const own     = picked === v.channel;
  const latest  = own && h.kind === "loaded" ? h.releases[0] ?? null : null;
  const earlier = own && h.kind === "loaded" ? h.releases.slice (1) : [];

  // We have no reliable way of establishing whether a switch to another
  // channel will actually install an older version of the game. The
  // release to install is resolved by the main process, potentially
  // some time after the user has made their choice here.
  //
  // For now we go by the usual progression of releases through the
  // channels. This should be sufficient to warn someone switching from
  // Devel to Stable that they may encounter a version that cannot read
  // some of the settings written by the currently installed game.
  //
  // Note that this is deliberately only used to decide whether to show
  // a warning. A change of channel in either direction is a valid
  // operation.
  //
  const older = channel_order.indexOf (picked) <
                channel_order.indexOf (v.channel);

  // Work out what accepting the dialog in its current state would do.
  // We use the result both to describe the operation on the confirmation
  // button and to decide whether there is an operation to perform at
  // all.
  //
  // Keeping the result here means the label and the action are derived
  // from the same choice.
  //
  const c = change_of (v, picked, version);

  // Reuse the channel cards from onboarding. Here we additionally mark
  // the channel of the installed game so that the user can still tell
  // where they started after selecting a different channel.
  //
  // Note that the Installed badge continues to follow v.channel for
  // the entire time the dialog is open. The selected card follows the
  // prospective choice in picked.
  //
  const cards = channel_cards.map ((k) => ({
    ...k,
    badge: k.id === v.channel ? "Installed" : null,
  }));

  return (
    <Dialog title="Updates"
      lead={"Switching only downloads the files that differ. You can " +
            "switch back at any time."}
      action={{label:    c.kind === "none" ? "Switch" : c.label,
               disabled: c.kind === "none",
               run:      () =>
               {
                 // The main process has all the information it needs
                 // to carry out the requested change once we have told
                 // it which channel to follow or which release to hold.
                 //
                 // Note that sending the intent does not mean the
                 // installation has changed yet. We close the dialog
                 // and expect the main process to present the state
                 // resulting from the request.
                 //
                 if (c.kind === "switch")
                   send ({kind: "switch_channel", channel: c.channel});
                 else if (c.kind === "hold")
                   send ({kind: "hold_release", release: c.release.id});

                 on_close ();
               }}}
      on_cancel={on_close}>

      <Cards label="Release channel"
        cards={cards}
        selected={picked}
        on_pick={(id) =>
        {
          // Reset the version choice whenever the user picks a channel.
          // A particular release is meaningful in the context of the
          // channel whose history we obtained it from.
          //
          // This means that picking another channel and then coming
          // back to the installed one leaves Latest selected. The
          // previous choice of a particular release is discarded.
          //
          // Note that this has no effect on an existing hold until the
          // user accepts the dialog.
          //
          set_picked (channel_of (id));
          set_version ("latest");
        }} />

      <label className="version">
        <span>Version</span>

        <select value={version === "latest" ? "latest" : version.id}
          disabled={!own}
          onChange={(e) =>
          {
            // The select gives us a string which is either the special
            // Latest value or the id of one of the earlier releases.
            //
            // Recover the release from the history we used to populate
            // the select. This way the state contains the publication
            // information belonging to the selected release and we can
            // use it directly in the rest of the dialog.
            //
            // If we don't find a corresponding entry then fall back to
            // Latest. This covers selecting the Latest entry itself as
            // well as a selection we can no longer resolve against the
            // history in the current presentation.
            //
            const r = earlier.find ((x) => x.id === e.target.value);
            set_version (r ?? "latest");
          }}>

          <option value="latest">
            {latest === null ? "Latest" : `Latest · ${latest.version}`}
          </option>

          {earlier.map ((r) =>
            <option key={r.id} value={r.id}>
              {r.version} · {format_date (r.published_ms)}
            </option>)}
        </select>
      </label>

      <div aria-live="polite">
        {/* A particular release expresses the user's intention to keep
            the installation at that release. Explain this here since
            otherwise going back to an earlier release could leave the
            user wondering why the game no longer updates itself.

            The other concern is that an earlier release may not know
            how to read settings written by the currently installed
            version of the game. We have no way of deciding this for
            individual releases here.
        */}
        {version !== "latest" &&
          <Note kind="warning">
            IW4x stays at {version.version} until you pick Latest again.
            Settings that newer versions saved might not carry over.
          </Note>}

        {/* Following another channel may have much the same effect on
            the installed version as selecting an earlier release.
            Here we only have the relative position of the channels
            to go by (see above), hence the qualified wording.

            Keep the two warnings mutually exclusive since the first
            one already covers the case of selecting a particular
            release.
        */}
        {version === "latest" && older &&
          <Note kind="warning">
            {channel_names[picked]} is usually behind {
              channel_names[v.channel]}, so this most likely installs an
            older IW4x. Settings that the newer version saved might not
            carry over.
          </Note>}
      </div>
    </Dialog>
  );
}

function
ShortcutsDialog ({v,
                  send,
                  on_close}: {readonly v:        ready_fields;
                              readonly send:     send;
                              readonly on_close: () => void}): ReactNode
{
  // Initialize the switches from the recorded choice for this
  // installation. This is what the user has asked us to maintain
  // regardless of whether all the corresponding shortcuts can still
  // be found on the computer.
  //
  // As with the Updates dialog, changing something here only changes
  // the dialog's state. We send the complete prospective choice once
  // the user presses Apply.
  //
  const [choice, set_choice] = useState (v.shortcuts);

  // There are two reasons for wanting to apply the choice in this
  // dialog. The user may have changed where they want the game to
  // appear, or they may simply want us to put back a shortcut that
  // was removed outside of Xi.
  //
  // In the latter case the recorded choice is already correct. We
  // still need to let the user apply it so that the main process can
  // reconcile the actual shortcuts with that choice.
  //
  const missing = v.missing_shortcuts === "some";

  // Compare the individual fields since what matters here is whether
  // the choice has changed semantically. For example, the user could
  // have turned a switch off and then back on, leaving us with a
  // different object representing exactly the same choice.
  //
  const changed = choice.desktop !== v.shortcuts.desktop ||
                  choice.menu    !== v.shortcuts.menu    ||
                  choice.steam   !== v.shortcuts.steam;

  return (
    <Dialog title="Shortcuts"
      lead={"Choose where you want to start IW4x. Apply also puts back the " +
            "ones that went missing."}
      action={{label:    "Apply",
               disabled: !changed && !missing,
               run:      () =>
               {
                 // Pass the entire choice to the main process. In
                 // particular, an unchanged choice is sufficient for
                 // requesting the repair of missing shortcuts. There
                 // is no need for a separate repair intent here.
                 //
                 // Note that the recorded choice may still have Steam
                 // enabled after Steam has been uninstalled from the
                 // computer. Suppress that part of the choice when
                 // applying it in this case.
                 //
                 // @@ Perhaps retain the user's preference for Steam
                 //    across a temporary absence of Steam? Currently
                 //    applying the dialog clears it in this situation.
                 //
                 send ({kind:    "change_shortcuts",
                        desktop: choice.desktop,
                        menu:    choice.menu,
                        steam:   choice.steam && v.steam_installed});

                 on_close ();
               }}}
      on_cancel={on_close}>

      {missing &&
        <Note kind="warning">Some of your shortcuts are missing.</Note>}

      <Switches choice={choice}
        set_choice={set_choice}
        steam_installed={v.steam_installed} />
    </Dialog>
  );
}

function
RemoveDialog ({v,
               send,
               on_close}: {readonly v:        ready_fields;
                           readonly send:     send;
                           readonly on_close: () => void}): ReactNode
{
  // Removing Xi entails removing the game installation it manages.
  // There is some information belonging to Xi itself which the user
  // may wish to retain, presumably with the intention of installing
  // Xi again at some point.
  //
  // Leave the removal of this information up to the user and default
  // to keeping it. In particular, opening and accepting this dialog
  // should not implicitly request the removal of the user's saved
  // Steam sign-in.
  //
  const [settings, set_settings] = useState (false);

  // We show the actual installation directory here since the scope of
  // the removal may be larger than the user expects from a button
  // labelled "Remove Xi". There may be files in this directory that
  // the user has put there themselves since installing the game.
  //
  // Note that settings in the checkbox below refers to Xi's settings.
  // Anything belonging to the game that resides in the installation
  // directory is covered by the removal described in the dialog's lead.
  //
  return (
    <Dialog title="Remove Xi?"
      lead={"Xi, Modern Warfare 2 and IW4x go away, with everything else in " +
            "the folder below."}
      alert
      action={{label:    "Remove Xi",
               danger:   true,
               disabled: false,
               run:      () =>
               {
                 // Accepting the dialog is sufficient confirmation
                 // for removing the installation. The checkbox only
                 // determines whether the information kept by Xi is
                 // to be removed as part of the operation.
                 //
                 // Leave the actual removal to the main process,
                 // including deciding when it is safe to remove the
                 // installation and how to deal with a failure partway
                 // through.
                 //
                 send ({kind: "remove_xi", settings});
                 on_close ();
               }}}
      on_cancel={on_close}>

      <p className="path selectable">{v.root}</p>

      <Note kind="warning">
        Your IW4x shortcuts go too, since they start IW4x through Xi.
      </Note>

      <label className="check">
        <input type="checkbox"
          checked={settings}
          onChange={(e) => {set_settings (e.target.checked);}} />

        <span className="text">
          <span className="name">Also remove Xi's settings</span>
          <span className="sub">
            Your updates channel and your Steam sign-in.
          </span>
        </span>
      </label>
    </Dialog>
  );
}

// A row on the ready page showing some aspect of the installation that
// the user can change by opening the corresponding dialog.
//
function
Row ({icon,
      name,
      value,
      missing,
      disabled,
      on_open}: {readonly icon:     "row_updates" | "row_shortcuts";
                 readonly name:     string;
                 readonly value:    string;
                 readonly missing?: boolean;
                 readonly disabled: boolean;
                 readonly on_open:  () => void}): ReactNode
{
  // Make the entire row a button since opening the dialog is what we
  // expect the user to do after reading the value shown here. This
  // gives us the usual keyboard behaviour of a button and saves us
  // from having to make some particular part of the row interactive.
  //
  // The optional Missing badge qualifies the value shown in the row.
  // For example, for shortcuts we continue to show the places the user
  // has selected even if some of the shortcuts in those places have
  // gone missing. The badge tells the user there is something to deal
  // with in the corresponding dialog.
  //
  // Note that a row itself has no notion of what it is changing. The
  // information to present and the means of opening its dialog are
  // supplied by the ready page.
  //
  return (
    <button type="button"
      className="row"
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={on_open}>

      <SmallIcon icon={icon} />
      <span className="name">{name}</span>

      {missing === true && <span className="badge amber">Missing</span>}

      <span className="value">{value}</span>
      <SmallIcon icon="chevron" />
    </button>
  );
}

export function
Ready ({v, send}: {readonly v: ready_view; readonly send: send}): ReactNode
{
  // The only piece of local state of the ready page itself is which
  // dialog, if any, the user has opened. The prospective changes live
  // in the corresponding dialog and cease to exist when it is closed.
  //
  // Note that the installation described by v is always the one the
  // main process has presented to us. Opening a dialog and making a
  // choice in it has no effect on that information.
  //
  const [open, set_open] = useState<dialog> (null);

  // The updating presentation is the only one for which we have progress
  // information from which to estimate the remaining time.
  //
  // Keep the call to useEstimate() here, ahead of the early returns
  // below, since Ready may be rendered with a different kind of
  // presentation on its next invocation. React expects the same hooks
  // to be called in the same order on each invocation of the component.
  //
  // Passing null for the other presentations lets the estimator deal
  // with the absence of an update without having to conditionally call
  // the hook.
  //
  const finishing = v.kind === "updating" &&
                    v.progress?.step === "finishing";
  const left      = useEstimate (
    v.kind === "updating" && !finishing ? v.progress : null,
    Date.now);

  // There is little of interest to show from the ready page during
  // these operations. For example, presenting the existing shortcuts
  // during changing_shortcuts would describe the installation as it
  // was before the change and give the user the impression that they
  // could still make changes to it.
  //
  // So bail out early with a busy page. Apart from describing what is
  // being done, this leaves no controls on the page that could initiate
  // another change to the installation.
  //
  if (v.kind === "changing_shortcuts")
    return <Busy send={send} title="Changing your shortcuts" />;

  // Much the same applies to removing Xi. In this case there is a
  // potential side effect of the operation that is worth mentioning.
  // The user could have Steam open at the time and wonder why it went
  // away during the removal.
  //
  if (v.kind === "removing")
    return <Busy send={send}
      title="Removing Xi"
      lead={"Taking IW4x out of your Steam library can close Steam for a " +
            "moment."} />;

  // We are left with either an idle installation or one undergoing an
  // update. The updating presentation carries the information we need
  // to reuse most of the ready page and show the progress of the update
  // in the space normally occupied by the installation's rows.
  //
  // Note that we use the presentation kind to establish whether an
  // update is in progress. The presence of a time estimate, for example,
  // would be insufficient for this since we may not have accumulated
  // enough progress information to produce one yet.
  //
  const updating = v.kind === "updating";

  // Make the hold visible in the value of the Updates row. Showing only
  // the channel and the installed version would leave no indication
  // that this installation has stopped following new releases of that
  // channel.
  //
  const version = v.held === null ? v.version : `held at ${v.held.version}`;

  // As in the Shortcuts dialog, show the recorded choice here. The fact
  // that a shortcut has gone missing does not remove it from the set of
  // shortcuts the user has asked us to maintain.
  //
  const places = place_names (v.shortcuts);

  // All three dialogs have the same notion of closing. In particular,
  // there is no need to distinguish between closing as a result of
  // cancelling the dialog and closing after sending an intent. Any
  // change to the installation will come back to us in a presentation
  // from the main process.
  //
  const close = (): void => {set_open (null);};

  return (
    <Page send={send}>
      <Head icon="wordmark"
        title={updating ? "Updating IW4x" : "IW4x is ready"}
        lead={updating
          ? finishing
            ? "Finishing up"
            : left === null ? "Getting the new version." : format_left (left)
          : start_text (v)} />

      {/* Reuse the space normally occupied by the installation's rows
          for the progress bar during an update.

          In particular, the rows cannot be used to open another dialog
          during this time. The main process determines when the
          installation is ready for further changes by presenting us
          with the ready view again.
      */}
      {updating
        ? <Bar p={v.progress} label="Updating IW4x" />
        : <div className="rows">

          <Row icon="row_updates"
            name="Updates"
            value={`${channel_names[v.channel]} · ${version}`}
            disabled={false}
            on_open={() => {set_open ("updates");}} />

          <Row icon="row_shortcuts"
            name="Shortcuts"
            value={places.length === 0 ? "None" : places.join (", ")}
            missing={v.missing_shortcuts === "some"}
            disabled={false}
            on_open={() => {set_open ("shortcuts");}} />
        </div>}

      {finishing && <Note kind="info">{finishing_note}</Note>}

      {/* Keep Play visible during an update, disabled until it has
          finished. Note that pressing it requests that the main process
          close Xi and start IW4x. The renderer itself
          makes no decision about what closing entails for the operation
          currently in progress.
      */}
      <div className="actions">
        <button type="button"
          className="pill primary"
          disabled={updating}
          onClick={() => {send ({kind: "play"});}}>
          Play
        </button>
      </div>

      {/* Removing Xi is another operation on the installation and is
          only offered from the idle ready page. There is no point in
          letting the user confirm removal at the same time we are
          showing an update in progress.
      */}
      {/* @@ For now we don't offer removal and keep the button hidden
             until we have revisited removing Xi. The dialog and the rest
             of the arrangement stay as they are, so showing the button
             again brings it back.
      */}
      {!updating &&
        <button type="button"
          className="quiet"
          aria-haspopup="dialog"
          hidden
          onClick={() => {set_open ("remove");}}>
          Remove Xi from this computer
        </button>}

      {/* Check the presentation kind here as well as at the controls
          that open the dialogs. It is possible for the presentation to
          change independently of the user pressing one of those
          controls.

          The local choice of a dialog is sufficient to show it only
          when the main process is presenting an idle installation.

          @@ If an update starts with a dialog open and Ready remains
             mounted throughout, the value of open will survive the
             update. Do we want the dialog to reappear once the update
             has finished? Its prospective changes will have been lost
             since the dialog itself was unmounted.
      */}
      {open === "updates" && !updating &&
        <UpdatesDialog v={v} send={send} on_close={close} />}

      {open === "shortcuts" && !updating &&
        <ShortcutsDialog v={v} send={send} on_close={close} />}

      {open === "remove" && !updating &&
        <RemoveDialog v={v} send={send} on_close={close} />}
    </Page>
  );
}
