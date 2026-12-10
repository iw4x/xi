import {
  classify_error,
} from "./classify";

import type {
  failure,
  shortcut_choice,
} from "../../shared/view";

import type {
  desktop_shortcuts,
  find_missing_value,
  installation,
  library_result,
  operation,
  steam_library,
  store,
} from "../core/contract";

// Operations dealing with the installation's shortcuts. The choice of where
// to have shortcuts is part of the installation record, and we keep track
// of whether we have actually acted on this choice (see pending in the
// installation's shortcuts).
//
// Note that we don't support cancellation of the operations that change the
// shortcuts. In particular, changing Steam's library may involve stopping
// Steam, in which case we need to bring it back before returning from the
// operation. There is little point in making the search cancellable either
// since it is fairly short and has no side effects. So for now none of these
// operations take the signal.
//

export interface shortcuts_deps
{
  readonly shortcuts:       desktop_shortcuts;
  readonly library:         steam_library;
  readonly find_steam_root: () => Promise<string | null>;
  readonly store:           store;
}

type failed = {readonly kind: "failed"; readonly failure: failure};

function
fail (e: unknown): failed
{
  return {kind: "failed", failure: classify_error (e)};
}

// There is a separate failure for the case where we couldn't change Steam's
// library with Steam running. This comes from the library implementation as
// a result of the operation, so there is no exception for us to classify.
//
const steam_running: failed = {
  kind:    "failed",
  failure: {code: "XI-6001", class: "other"},
};

export function
make_find_missing (
  deps: shortcuts_deps
): operation<shortcut_choice, find_missing_value, never, failure>
{
  return async (choice) =>
  {
    try
    {
      // Find out if Steam is installed even if the user didn't ask for a
      // shortcut in its library. The caller needs this information in
      // order to present the choice to the user (who may have installed
      // Steam since the last time Xi was run).
      //
      // Note that the installation record only tells us what the user
      // wanted at the time. It says nothing about whether Steam is still
      // installed on this machine.
      //
      const steam_installed = (await deps.find_steam_root ()) !== null;

      // Here we are interested in whether there is anything missing from
      // the user's choice. For example, if the user didn't ask for a
      // desktop shortcut, its absence is of no interest to us.
      //
      // Similarly, there is little we can do about a missing Steam
      // shortcut if Steam itself is no longer installed. So only look in
      // the library if we have a reason to expect the shortcut to be there
      // and there is a library for us to look in.
      //
      // Since all the caller needs to know is whether there is something
      // to make, we can stop looking as soon as we find a missing shortcut.
      // Making the shortcuts again deals with the entire choice.
      //
      const missing =
        (await deps.shortcuts.missing (choice)) ||
        (choice.steam && steam_installed && await deps.library.missing ());

      return {
        kind:  "done",
        value: {missing: missing ? "some" : "none", steam_installed},
      };
    }
    catch (e)
    {
      // A failure to establish whether a shortcut exists leaves us with
      // an unknown state. Let the caller deal with the failure so that we
      // don't inadvertently report the shortcuts as being in place.
      //
      return fail (e);
    }
  };
}

const none: shortcut_choice = {desktop: false, menu: false, steam: false};

// Apply the user's choice to the installation at root. The off argument
// specifies the places where we are to remove a shortcut. Return a failure
// if we couldn't complete the operation and null otherwise.
//
// Note that a false in choice is insufficient grounds for removing a
// shortcut. Consider, for example, an installation that the user used to
// maintain with the launcher. There may already be a desktop shortcut that
// the user is quite happy with and has no reason to ask Xi to make again.
//
// So the caller has to tell us which shortcuts are being explicitly turned
// off. If a place is absent from both choice and off, we leave whatever
// happens to be there alone.
//
async function
apply (deps: shortcuts_deps,
       root: string,
       choice: shortcut_choice,
       off: shortcut_choice): Promise<failed | null>
{
  try
  {
    // Deal with the ordinary desktop shortcuts first. There is no need
    // to know whether a particular shortcut exists before trying to
    // remove it or make it. We leave these details to the implementation
    // of desktop_shortcuts.
    //
    // In particular, we rely on being able to repeat these operations
    // after an interruption. There may already be some of the requested
    // shortcuts in place by the time we get here again.
    //
    await deps.shortcuts.remove (off);
    await deps.shortcuts.make (root, choice);

    // Steam is a somewhat more involved case since the shortcut is part
    // of the library maintained by another process. We may have to stop
    // that process for the duration of the change, so leave this until we
    // are done with the ordinary shortcuts.
    //
    // Note that there may be nothing to do with Steam at all, in which
    // case we can treat the library part of the operation as having
    // succeeded.
    //
    let r: library_result = {kind: "done"};

    // If the user wants the shortcut in Steam, make sure it is there and
    // refers to this installation. This may be a request to make a
    // shortcut that used to be there but has since disappeared.
    //
    // Otherwise, only touch the library if the user is turning off a
    // shortcut they previously asked us to make. See the discussion of
    // choice and off above.
    //
    if (choice.steam)
      r = await deps.library.add (root);
    else if (off.steam)
      r = await deps.library.remove ();

    // At this point the ordinary shortcuts have already been dealt with.
    // A failure here may leave the user's choice partially applied, which
    // is fine as far as this function is concerned. It is the caller's
    // responsibility to keep the change pending until we manage to do
    // everything we were asked to do.
    //
    return r.kind === "done" ? null : steam_running;
  }
  catch (e)
  {
    // We don't attempt to undo anything here. In particular, undoing a
    // change would involve making some assumptions about what was on the
    // machine before we started (which may include shortcuts made outside
    // of Xi).
    //
    // The idea is to continue applying the intended change when we get
    // another opportunity to do so.
    //
    return fail (e);
  }
}

// Commit the installation record, returning a failure if we couldn't
// commit it and null otherwise.
//
// We use this both to record the intent to change the shortcuts and to
// record the fact that we have finished changing them. The distinction is
// in the pending flag of the supplied installation.
//
async function
commit (deps: shortcuts_deps, i: installation): Promise<failed | null>
{
  const r = await deps.store.commit ({version: 2, installation: i});

  return r.kind === "done" ? null : fail (r.error);
}

export function
make_finish (
  deps: shortcuts_deps
): operation<installation, installation, never, failure>
{
  return async (i) =>
  {
    // By the time we get here the installation record already contains
    // the user's choice. All that remains for us to do is act on it and
    // record the fact that we have done so.
    //
    // Note that we may be here for the second time. For example, we could
    // have made the shortcuts during the previous run of Xi but failed to
    // commit the resulting installation record. From our point of view
    // there is still work to do, and we rely on making the same shortcuts
    // again having the desired effect.
    //
    // There is no request to remove any shortcuts here. In particular, when
    // finishing a new installation we have no previous choice from which
    // to establish that something is being turned off.
    //
    const f = await apply (deps, i.root, i.shortcuts.wanted, none);

    // Bail out if we couldn't make all the requested shortcuts, leaving
    // the installation record as it was. This way, if the record indicated
    // that the shortcuts still needed to be made, it will continue to do
    // so on the next start.
    //
    if (f !== null)
      return f;

    // Now that the shortcuts are in place we can clear pending. There is
    // no other change to the installation here. In particular, the choice
    // remains what the user originally asked for.
    //
    const done: installation = {
      ...i,
      shortcuts: {wanted: i.shortcuts.wanted, pending: false},
    };

    // Note that as far as the operation is concerned, finishing includes
    // committing this fact to the installation record. If we fail to do
    // that, then the fact that the shortcuts happen to be in place is
    // insufficient for us to report success.
    //
    // The next attempt will make the shortcuts again, which should be
    // harmless.
    //
    return (await commit (deps, done)) ?? {kind: "done", value: done};
  };
}

export interface change_shortcuts_input
{
  readonly installation: installation;
  readonly choice:       shortcut_choice;
}

export function
make_change_shortcuts (
  deps: shortcuts_deps
): operation<change_shortcuts_input, installation, never, failure>
{
  return async (x) =>
  {
    // There are two parts to changing the choice. We need to remember the
    // new choice in the installation record and we need to make the state
    // of the shortcuts on the machine reflect this choice. We cannot do
    // both atomically.
    //
    // Consider what would happen if we changed the shortcuts first and Xi
    // was terminated before we got around to committing the record. On the
    // next start we would still have the old choice and no indication that
    // the user had asked us to change anything. We could even end up making
    // again a shortcut that the user had just asked us to remove.
    //
    // So commit the new choice first, with an indication that we still
    // need to act on it. Once this record is committed, the new choice is
    // what we are working with from then on, including in the event of a
    // failure partway through changing the shortcuts.
    //
    const changing: installation = {
      ...x.installation,
      shortcuts: {wanted: x.choice, pending: true},
    };

    const c = await commit (deps, changing);

    // Bail out before touching any shortcuts if we couldn't record the
    // intent to change them. Otherwise there would be no durable record
    // of what we were trying to do in the event of an interruption.
    //
    if (c !== null)
      return c;

    // Work out which shortcuts the user is turning off. Note that we
    // still have the previous choice in the installation passed to us by
    // the caller, even though the choice in the record on disk has already
    // changed.
    //
    // We only remove a shortcut if the user previously asked us to have
    // one in this place and is now asking us to take it away. For example,
    // if neither choice includes a desktop shortcut, then whatever is on
    // the desktop is of no concern to us.
    //
    // @@ There is a problem with recovering this part of the operation.
    //    Once we have committed changing, the previous choice is only
    //    available here, in memory. If Xi is terminated before we have
    //    removed the unwanted shortcuts, then on the next start we will
    //    know what shortcuts to make but will have forgotten which ones
    //    we were supposed to remove (see make_finish()).
    //
    //    Perhaps what we should keep in the record for a pending change
    //    is the choice together with the shortcuts that are to be removed.
    //    This would give us sufficient information to repeat the entire
    //    change without having to make any assumptions about the ownership
    //    of the shortcuts we find on the machine.
    //
    const was = x.installation.shortcuts.wanted;
    const off: shortcut_choice = {
      desktop: was.desktop && !x.choice.desktop,
      menu:    was.menu && !x.choice.menu,
      steam:   was.steam && !x.choice.steam,
    };

    // Apply the change. Note that we pass the entire new choice here,
    // including the places that were already selected. There is no reason
    // to assume the corresponding shortcuts are still there just on the
    // strength of the previous choice.
    //
    // As a result, changing one shortcut will repair another requested
    // shortcut that happens to be missing, which seems like a reasonable
    // thing to do here.
    //
    const f = await apply (deps, changing.root, x.choice, off);

    // If something went wrong, leave the new choice pending. Some of the
    // changes may already have taken effect by now and there is no point
    // in trying to restore the previous choice.
    //
    if (f !== null)
      return f;

    // We have now acted on the choice in the installation record and can
    // clear the pending flag. Note that we base the resulting installation
    // on changing, which is the installation we have already committed.
    //
    const done: installation = {
      ...changing,
      shortcuts: {wanted: x.choice, pending: false},
    };

    // If this last commit fails, the record may still say that the change
    // is pending even though we have finished applying it. This is an
    // acceptable state to leave things in provided we can repeat the
    // change on the next start.
    //
    // See also the discussion above regarding the information we currently
    // keep for a pending change.
    //
    return (await commit (deps, done)) ?? {kind: "done", value: done};
  };
}
