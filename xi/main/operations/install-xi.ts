import {
  mkdir,
} from "node:fs/promises";

import {
  dirname,
} from "node:path";

import {
  classify_error,
} from "./classify";

import {
  node_atomic_ops,
  replace_file,
} from "../platform/atomic-file";

import {
  escape_value,
  quote_argument,
} from "../platform/desktop-entry";

import type {
  atomic_ops,
} from "../platform/atomic-file";

import type {
  failure,
} from "../../shared/view";

import type {
  logger,
  operation,
  outcome,
} from "../core/contract";

// On Linux the user initially runs Xi from an AppImage which presumably
// lives somewhere in their downloads directory. What we want is for the
// user to install Xi itself before proceeding with the installation of the
// game. This way Xi has a permanent home on the system and the user can
// get back to it without having to keep track of the AppImage they
// originally downloaded.
//
// Once there is an installed Xi, there is little point in continuing to
// run from the downloaded AppImage. So what we do in both cases (installing
// Xi and running a downloaded AppImage with Xi already installed) is start
// the installed copy and let it take things from there.
//
// There is a bit of a complication here in that we are already running an
// instance of Xi and presumably have the single-instance lock that the
// process we are about to start will need. The arrangements for transferring
// the lock are left to the implementation of start() below.
//
// Note that neither operation is cancellable. Once we get as far as
// modifying the installation of Xi, we want to see the operation through.
// If something goes wrong partway through, we can perform the installation
// again, which is what we do when repairing Xi.
//
export interface hand_over_deps
{
  // Start the installed Xi having made the single-instance lock available
  // to it. Note that if we fail to start the process, we expect to have
  // the lock back by the time the promise is rejected. The current
  // instance will continue running in this case and the user will be able
  // to retry the operation.
  //
  readonly start: () => Promise<void>;

  // Keep the underlying error in the log since the failure we communicate
  // to the user says little about why we couldn't start the process.
  //
  readonly log: logger;
}

export interface install_xi_deps extends hand_over_deps
{
  // The AppImage from which the current instance of Xi is running. Note
  // that this is the path to the AppImage file itself, which we can copy
  // and run again independently of its current mount.
  //
  readonly source: string;

  // The permanent location of the AppImage. This is where we expect to
  // find an installed Xi on subsequent invocations.
  //
  readonly destination: string;

  // The icon we install for use by the desktop environment. We have the
  // contents of the PNG here since the icon needs to be accessible when
  // Xi is not running (and thus when the AppImage is not mounted).
  //
  readonly icon:      Uint8Array;
  readonly icon_file: string;

  // The desktop entry through which the user will normally start Xi once
  // it is installed.
  //
  readonly entry_file: string;

  // Copy the file with the specified mode and sync its contents before
  // returning (see copy_synced()). We are going to rename the resulting
  // file into place and thus need to know that its contents have made it
  // to disk by the time we get to the rename.
  //
  readonly copy: (from: string, to: string, mode: number) => Promise<void>;

  // Normally we use the filesystem operations provided by Node. Being able
  // to substitute these is useful when testing what happens if we fail at
  // some point during the installation.
  //
  readonly ops?: atomic_ops;
}

// We use the same failure for starting the installed Xi regardless of how
// we got to this point (having just installed it, for example).
//
const not_started: failure = {code: "XI-7000", class: "other"};

async function
start_xi (deps: hand_over_deps): Promise<outcome<null, failure>>
{
  // At this point we expect the installed Xi to be in a state in which we
  // can run it. In particular, if we have just installed it ourselves,
  // then all the changes to its installation have been made before we
  // get here.
  //
  // Note that as far as this operation is concerned, getting the other
  // process started is sufficient. Whatever the installed instance has
  // to do on startup will be taken care of by that instance.
  //
  try
  {
    await deps.start ();

    return {kind: "done", value: null};
  }
  catch (e)
  {
    // Presumably we are still in a position to present the failure to the
    // user. In particular, start() should have reacquired the lock if it
    // got as far as releasing it before failing.
    //
    // There is little we can do with the underlying error at this level.
    // For now, report that we couldn't start Xi and leave the details in
    // the log.
    //
    // @@ Would it be useful to distinguish the case where the installed
    //    AppImage is no longer there? For example, the user could have
    //    removed it between us discovering the installation and getting
    //    here. In this case we presumably want to offer to install Xi
    //    again.
    //
    deps.log.error ("unable to start the installed xi", e);

    return {kind: "failed", failure: not_started};
  }
}

export function
make_hand_over (
  deps: hand_over_deps
): operation<null, null, never, failure>
{
  // If there is already an installed Xi, then there is nothing for us to
  // do to the installation itself. In particular, the AppImage from which
  // we happen to be running could be older than the installed one.
  //
  // The installed instance can arrange for an update if it needs one
  // through the usual mechanism.
  //
  return () => start_xi (deps);
}

export function
make_install_xi (
  deps: install_xi_deps
): operation<null, null, never, failure>
{
  const ops = deps.ops ?? node_atomic_ops;

  return async () =>
  {
    // A failed attempt to install Xi can leave us with some of the files
    // already installed. For example, we may have successfully installed
    // the AppImage and then failed to write the desktop entry.
    //
    // This is fine as long as we can come back here and perform the same
    // installation again. There is no need to try to undo what we have
    // managed to do so far (and in the case of a repair, doing so could
    // leave the user without the copy of Xi they had before).
    //
    // What we do need to take care of is how each individual file makes
    // its way into the installation. In particular, we don't want an
    // interrupted installation to leave half an AppImage at the path
    // where we expect to find a runnable Xi.
    //
    try
    {
      // Install the AppImage in much the same way as we replace the other
      // files in the installation. The difference here is that we already
      // have the contents in a file and can copy it directly to the
      // temporary file.
      //
      // Note that the temporary file is in the same directory as the
      // installed AppImage. Apart from keeping the temporary file with
      // the installation, this makes sure the rename can be performed on
      // the same filesystem.
      //
      // The user could have placed the downloaded AppImage on a different
      // filesystem altogether (say, on a USB drive).
      //
      const dir = dirname (deps.destination);
      const tmp = `${deps.destination}.tmp`;

      // The directory may already exist if we are repairing Xi. The same
      // is true if this is the second attempt at an installation which
      // failed somewhere below.
      //
      await mkdir (dir, {recursive: true});

      // Note that we specify the mode of the installed AppImage ourselves.
      // The user may have started the original AppImage by some means
      // which didn't require the file to have the permissions we expect
      // of an installed executable.
      //
      // At the time copy() returns, the temporary file should contain the
      // complete AppImage and have been synced.
      //
      await deps.copy (deps.source, tmp, 0o755);

      // We can now replace the installed AppImage, if any, with the one
      // we have just prepared. Up to this point the existing AppImage
      // would have been left intact if anything went wrong with the copy.
      //
      // Note that syncing the temporary file above takes care of the
      // contents of the AppImage. We still need to sync the directory
      // after the rename for the change to the directory entry to make
      // it to disk.
      //
      await ops.rename (tmp, deps.destination);
      await ops.sync_directory (dir);

      // At this point we have an installed AppImage which we could start
      // directly. There is still the matter of making it accessible to
      // the user through their desktop environment.
      //
      // We install a desktop entry which refers to the permanent location
      // of the AppImage. In particular, there should be nothing in the
      // entry that depends on where the original AppImage was downloaded
      // to or where it happens to be mounted at the moment.
      //
      // A somewhat less obvious aspect of generating the entry is that
      // the value of Exec goes through two levels of interpretation. We
      // need to quote the path as an argument to Exec and then escape the
      // resulting string as a desktop entry value (see desktop-entry).
      //
      // The value of Icon is just a path and only needs the latter.
      //
      const entry = [
        "[Desktop Entry]",
        "Type=Application",
        "Version=1.5",
        "Name=Xi",
        "Comment=Installs IW4x and keeps it up to date",
        `Exec=${escape_value (quote_argument (deps.destination))}`,
        `Icon=${escape_value (deps.icon_file)}`,
        "Terminal=false",
        "Categories=Game;",
        "",
      ].join ("\n");

      // Install the icon before installing the desktop entry that refers
      // to it. The idea here is to have everything the desktop entry
      // needs in place by the time it becomes visible to the desktop
      // environment.
      //
      // Note that the icon directory need not have anything to do with the
      // directory in which we have installed the AppImage.
      //
      await mkdir (dirname (deps.icon_file), {recursive: true});
      await replace_file (deps.icon_file, deps.icon, ops, 0o644);

      // Finally, install the desktop entry. We do this even if there is
      // already an entry at this location since we may be repairing an
      // installation whose entry no longer refers to the right files.
      //
      // We use replace_file() here for much the same reason we went to
      // the trouble of copying the AppImage to a temporary file above.
      // The desktop environment may be reading the entry at the time
      // we are replacing it and should see a complete entry.
      //
      await mkdir (dirname (deps.entry_file), {recursive: true});
      await replace_file (deps.entry_file, entry, ops, 0o644);

      // @@ If we fail between installing the AppImage and getting here,
      //    can the next invocation of the downloaded AppImage distinguish
      //    this state from a complete installation of Xi? We probably
      //    want to make sure the installation discovery accounts for
      //    this since otherwise we may never get to repair the desktop
      //    entry.
      //
    }
    catch (e)
    {
      // Bail out without attempting to start the installed copy. We may
      // already have a perfectly runnable AppImage at this point but we
      // haven't managed to establish everything we expect of an installed
      // Xi.
      //
      // Leave what we have managed to install in place. If the user
      // retries the operation, we will go through the above sequence
      // again and replace the files as necessary.
      //
      return {kind: "failed", failure: classify_error (e)};
    }

    // Now that the installation is complete we can hand over to the
    // installed Xi in the same way as if we had discovered an existing
    // installation on startup.
    //
    // Note that a failure to start Xi here does not invalidate what we
    // have just installed. The installation itself is complete and we
    // could conceivably start it successfully on another attempt.
    //
    // This is why we keep the hand-over outside the above try-block and
    // let start_xi() deal with its failure separately.
    //
    return start_xi (deps);
  };
}
