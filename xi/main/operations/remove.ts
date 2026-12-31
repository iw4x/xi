import {
  rm,
} from "node:fs/promises";

import {
  classify_error,
  classify_library,
  classify_tree,
} from "./classify";

import type {
  failure,
} from "../../shared/view";

import type {
  credential_store,
  desktop_shortcuts,
  installation,
  operation,
  steam_library,
  store,
  tree,
} from "../core/contract";

// Remove an installation of IW4x along with what Xi has set up on the
// machine for this installation.
//
// Note that there is no transaction to speak of here. Once we have removed
// something from the machine, there is little sense in trying to put it
// back if the removal of something else fails. What we can do is arrange
// things such that we can start from the beginning on the next attempt
// without having to know how far we got on the previous one.
//
// We don't support cancelling this operation. In particular, once we get
// to removing the installation directory, there is no useful state to
// which we could return the machine on cancellation.
//
export interface remove_deps
{
  readonly shortcuts:   desktop_shortcuts;
  readonly library:     steam_library;
  readonly store:       store;
  readonly credentials: credential_store;
  readonly make_tree:   (root: string) => tree;

  // The directory in Xi's data directory where we keep the client icons.
  // Note that these may still be needed by the shortcuts after the client
  // executable from which they were obtained has been replaced.
  //
  readonly icons: string;
}

export interface remove_input
{
  readonly installation: installation;

  // Whether we are forgetting the user's settings as part of removing
  // the game. If the user is going to install IW4x again, then there is
  // little reason to make them go through the Steam sign-in again.
  //
  readonly settings:     boolean;
}

type failed = {readonly kind: "failed"; readonly failure: failure};

function
fail (e: unknown): failed
{
  return {kind: "failed", failure: classify_error (e)};
}

export function
make_remove (
  deps: remove_deps
): operation<remove_input, null, never, failure>
{
  return async (x) =>
  {
    // Let's get rid of the means of starting the game before we get rid
    // of the game itself. If, for example, we cannot remove the entry
    // from the Steam library, then we still have a game that the entry
    // can start and can leave the installation alone until the user has
    // sorted out whatever prevented us from removing the entry.
    //
    // Note that we ask to remove both kinds of desktop shortcuts
    // regardless of what the user currently has configured. The settings
    // tell us what shortcuts the user wanted and there is no guarantee
    // that this is precisely what we will find on the machine. In
    // particular, we could be here after an unsuccessful attempt to
    // change the shortcuts.
    //
    try
    {
      await deps.shortcuts.remove ({desktop: true, menu: true});

      // We don't have much to go on if the library operation returns
      // something other than done. For now report this as a failure to
      // remove the Steam library entry and leave the rest alone.
      //
      // @@ Should we have the library return the underlying error here?
      //    Presumably some of the reasons why we cannot change the
      //    library are things the user could do something about.
      //
      const l = classify_library (
        await deps.library.remove (x.installation.root));

      if (l !== null)
        return {kind: "failed", failure: l};
    }
    catch (e)
    {
      return fail (e);
    }

    // Now we can remove the installation directory. Note that we go
    // through the installation tree for this. We have a directory name
    // that at some point referred to an installation of IW4x, but this
    // needn't be the case by the time we get here (the user could have
    // removed the installation by hand and put something else in its
    // place, for example).
    //
    // It is up to the tree to establish that this is still a directory
    // that we are entitled to remove in its entirety.
    //
    const r = await deps.make_tree (x.installation.root).remove_all ();

    // If we failed partway through removing the directory (say, one of
    // the files was still open in the game), then what remains on disk
    // may no longer amount to a usable installation. We still have the
    // installation record, though, and with it the directory from which
    // to resume the removal.
    //
    if (r.kind === "failed")
      return {kind: "failed", failure: classify_tree (r.error)};

    // We can now get rid of the icons we kept outside of the installation.
    // There should be nothing referring to them at this point since we
    // have successfully removed the shortcuts above.
    //
    // The directory could already be gone if this is a second attempt at
    // removing the installation. In fact, we may have never had occasion
    // to create it in the first place. So treat its absence as success
    // (which is what force buys us here).
    //
    try
    {
      await rm (deps.icons, {recursive: true, force: true});
    }
    catch (e)
    {
      return fail (e);
    }

    // At this point there is no longer an installation on the machine
    // as far as the removal operation is concerned. We can now forget
    // where it was installed.
    //
    // Note that up until this point the record was deliberately left
    // alone, including in the case where we succeeded in removing the
    // installation directory itself. If we were to clear the record
    // earlier and then fail to remove something, the next invocation of
    // Xi would have no indication from the record that there was an
    // installation whose removal still needed to be finished.
    //
    const c = await deps.store.commit ({version: 2, installation: null});

    if (c.kind === "failed")
      return fail (c.error);

    // What remains is the saved Steam token, which belongs to Xi and
    // whose lifetime need not coincide with that of the game. Normally
    // we leave it alone so that we can use it to authorize the next
    // installation. The user can ask us to forget it as part of the
    // removal, though.
    //
    if (x.settings)
    {
      // @@ Note that if this fails, we have already committed the record
      //    saying that there is no installation. Can we get back here
      //    on the next invocation of Xi to finish removing the settings?
      //    Perhaps we should remove the token before committing the
      //    record, provided nothing in the removal path needs it on a
      //    subsequent attempt.
      //
      const t = await deps.credentials.remove ();

      if (t.kind === "failed")
        return fail (t.error);
    }

    return {kind: "done", value: null};
  };
}
