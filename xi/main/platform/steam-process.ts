import {
  spawn,
} from "node:child_process";

import {
  constants,
} from "node:fs";

import {
  access,
  readFile,
} from "node:fs/promises";

import {
  homedir,
} from "node:os";

import {
  posix,
  win32,
} from "node:path";

import {
  node_steam_root_io,
} from "./steam-root";

// The Steam process management functionality.
//
// The reason we need to concern ourselves with the Steam process at all is
// that Steam keeps the contents of its shortcuts file in memory and writes
// them back to disk when it exits. So if we were to change the file with
// Steam running, chances are that our changes would be overwritten the
// next time Steam exits.
//
// What we can do instead is ask Steam to exit, wait for it to do so, make
// the necessary changes to the file, and then start Steam again (assuming
// it was running to begin with). The waiting and the decision as to
// whether to start Steam again are left to the caller.
//
export interface steam_process
{
  running (): Promise<boolean>;

  // Ask the Steam installation in root to exit or start, respectively.
  //
  // Note that the completion of either of these functions only means that
  // we managed to start the program that is supposed to do what we asked.
  // In particular, the caller must establish that Steam has actually
  // exited before proceeding with any changes to its files.
  //
  shutdown (root: string): Promise<void>;
  start (root: string, companion: string | null): Promise<void>;
}

// The system-specific part of the implementation. Keeping this separate
// allows us to exercise the process detection and command line selection
// code on a machine that doesn't have Steam installed (and potentially
// doesn't even run the operating system in question).
//
export interface steam_process_io
{
  readonly platform: NodeJS.Platform;
  readonly home:     string;
  readonly path:     string;

  readonly registry:   (key: string, name: string) => Promise<string | null>;
  readonly read_text:  (path: string) => Promise<string | null>;
  readonly alive:      (pid: number) => boolean;
  readonly executable: (path: string) => Promise<boolean>;
  readonly detach:     (file: string, args: readonly string[]) => Promise<void>;
}

const flatpak = "com.valvesoftware.Steam";

export function
make_steam_process (io: steam_process_io = node_steam_process_io)
  : steam_process
{
  const path = io.platform === "win32" ? win32 : posix;

  // Figure out how to invoke the Steam installation in root. The wrinkle
  // here is that on Linux the program we need to invoke isn't necessarily
  // in the directory where Steam keeps its files.
  //
  // We may need to go through another program (flatpak, for example) which
  // will have some arguments of its own. So what we return here is the
  // beginning of the command line, to which the caller can append whatever
  // arguments it needs to pass to Steam itself.
  //
  type program_line = {file: string; args: string[]};

  const program = async (root: string): Promise<program_line | null> =>
  {
    // On Windows we know where the executable is supposed to be relative
    // to the installation root. There doesn't seem to be much point in
    // checking that it exists here since we will get an error trying to
    // start it anyway.
    //
    if (io.platform === "win32")
      return {file: path.join (root, "steam.exe"), args: []};

    // If we found Steam under the Flatpak application's data directory,
    // then presumably this is the Flatpak installation of Steam and we
    // should start it in much the same way as the desktop would.
    //
    // Note that the user may have a system-wide Steam installation in
    // addition to the Flatpak one. This is why we need to make this
    // determination before looking for steam in PATH.
    //
    // @@ Should we establish this when discovering the Steam root and
    //    carry the kind of installation along with it? For now we infer
    //    it from the location of the root.
    //
    if (root.includes (`/${flatpak}/`))
      return {file: "flatpak", args: ["run", flatpak]};

    // For a regular Linux installation we would prefer to go through the
    // steam command supplied by the distribution. There may be some setup
    // performed by this command before it gets around to running Steam's
    // own script (think of environment variables that the distribution
    // needs to set for Steam to work on it).
    //
    // Search PATH in the usual order, stopping at the first executable
    // candidate.
    //
    // Note that an empty component in PATH normally refers to the current
    // working directory. We don't have any particular reason to look for
    // Steam in the directory we happen to be running from, so skip such
    // components.
    //
    // @@ We assume that the steam command we find here corresponds to the
    //    installation in root. What if the user has several non-Flatpak
    //    installations of Steam?
    //
    for (const d of io.path.split (path.delimiter))
    {
      const f = path.join (d, "steam");

      if (d !== "" && await io.executable (f))
        return {file: f, args: []};
    }

    // As a last resort, see if we can run the script that comes with Steam
    // itself. We may end up here if Steam was installed by hand and there
    // is no corresponding command in PATH.
    //
    // At this point we have pretty much exhausted what we know about
    // starting Steam. If the script isn't executable either, leave it to
    // the caller to deal with the fact that we couldn't come up with a
    // command line.
    //
    const sh = path.join (root, "steam.sh");
    return await io.executable (sh) ? {file: sh, args: []} : null;
  };

  const run = async (root: string, args: readonly string[]): Promise<void> =>
  {
    // Figure out how to run Steam anew for each invocation. In particular,
    // there is no requirement that the caller use the same installation
    // root for every invocation of this function.
    //
    const p = await program (root);

    // At this point we have been asked to do something that requires
    // invoking Steam. So the inability to find a suitable program is an
    // error (as opposed to, say, the absence of a running Steam process,
    // which is a perfectly valid answer to running()).
    //
    if (p === null)
      throw new Error (`no way to run the Steam in ${root}`);

    // The order here matters. The arguments supplied by program() get us
    // as far as invoking Steam itself, and the rest are for Steam. For
    // example, to shut down the Flatpak installation we end up running:
    //
    // flatpak run com.valvesoftware.Steam -shutdown
    //
    // Note that in the shutdown case we still start a process. We rely
    // on Steam's command line handling to get the request through to the
    // instance that is already running.
    //
    await io.detach (p.file, [...p.args, ...args]);
  };

  return {
    running: async (): Promise<boolean> =>
    {
      // On Windows Steam maintains an indication of whether it is running
      // in the current user's registry. The pid value is set to the id of
      // the Steam process and is normally reset to 0 when Steam exits.
      //
      // For now we rely on Steam maintaining this value and use it as the
      // indication that we are waiting for when shutting Steam down.
      //
      if (io.platform === "win32")
      {
        const v = await io.registry (
          "HKCU\\Software\\Valve\\Steam\\ActiveProcess", "pid");

        // If the value is absent, presumably Steam has never run under
        // this user (or has since been uninstalled).
        //
        // @@ What happens to this value if Steam crashes? We may need to
        //    check that the corresponding process is still there, as we
        //    do on Linux.
        //
        // @@ We assume registry() gives us a string that Number() can
        //    interpret. In particular, a malformed value would currently
        //    be interpreted as an indication that Steam is running.
        //
        return v !== null && Number (v) !== 0;
      }

      // On Linux Steam leaves the id of its process in a file under
      // ~/.steam. The Flatpak installation does much the same thing,
      // except that its notion of home for this purpose is the
      // application's data directory.
      //
      // We check both locations since either installation may be running.
      // Note that running() doesn't take an installation root and answers
      // the question of whether we have a running Steam process under this
      // user.
      //
      // @@ What should happen if the user has both installations running?
      //    Currently we cannot tell which one is running from the answer
      //    we return here. This could be a problem for a caller waiting
      //    for a particular installation to exit.
      //
      for (const f of [
        path.join (io.home, ".steam", "steam.pid"),
        path.join (io.home, ".var", "app", flatpak, ".steam", "steam.pid"),
      ])
      {
        // The presence of the file doesn't tell us much by itself since
        // Steam appears to leave it behind when it exits. What we need
        // from it is a process id that we can check with the operating
        // system.
        //
        // If there is no file, we arrange for Number() to give us 0,
        // which will fail the check below in the same way as an empty
        // file would.
        //
        const pid = Number ((await io.read_text (f))?.trim () ?? "");

        // Make sure we have something that can plausibly be a process id
        // before passing it to alive(). The check for a positive number
        // is particularly important here since on POSIX a non-positive
        // pid has a special meaning when used with kill().
        //
        // Note that what we establish with alive() is that there is still
        // a process with this id. This seems good enough for the common
        // case where we are waiting for Steam to exit and have only just
        // seen it running.
        //
        // @@ There is a possibility of the id in a stale steam.pid file
        //    having been reassigned to an unrelated process. Perhaps we
        //    should examine /proc/<pid>/exe to establish that the process
        //    in question is actually Steam. We would need to figure out
        //    how well this works with the Flatpak installation.
        //
        if (Number.isInteger (pid) && pid > 0 && io.alive (pid))
          return true;
      }

      // We couldn't establish that either installation is running.
      //
      return false;
    },

    // Steam has a command line option for asking an already running
    // instance to shut down. This gives Steam an opportunity to write
    // out the very file we are interested in before it exits.
    //
    shutdown: (root) => run (root, ["-shutdown"]),

    // Starting Steam normally amounts to invoking it without any further
    // arguments. In particular, we leave it to Steam to restore whatever
    // session it had before we asked it to exit.
    //
    start: async (root, companion): Promise<void> =>
    {
      // Normally there isn't much to starting Steam again. We invoke it
      // without any arguments and leave it to Steam to restore whatever
      // session it had before we asked it to exit.
      //
      // There is however some complication on Linux in that the Companion
      // module needs to be loaded into the Steam process at startup (on
      // Windows the game takes care of loading it into an already running
      // Steam process).
      //
      // Now, since we have gone to the trouble of shutting down Steam in
      // order to modify its library, we might as well arrange for Companion
      // to be loaded when starting it again. This saves the user from
      // having to restart Steam once more to have IW4x appear under its
      // own name in their friends' game activity.
      //
      // The companion executable that comes with the Linux installation
      // of IW4x already knows how to do this. It locates the Companion
      // module relative to itself, prepares LD_PRELOAD, and executes the
      // Steam command with the resulting environment.
      //
      // Note that it is quite possible for the companion executable to
      // have disappeared by the time we get here. If we are removing an
      // IW4x installation, for example, we may have shut down Steam back
      // when the executable was still there. By the time we get around
      // to starting Steam again, there may be no IW4x installation left.
      // We still owe the user a running Steam client in this case.
      //
      // There is the Flatpak case to account for as well. The companion
      // executable currently knows how to start the native Linux Steam
      // client. If the library we have been dealing with belongs to a
      // Flatpak installation, we leave it to run() below to start the
      // corresponding Steam client.
      //
      // @@ The companion executable finds the Steam command independently
      //    of us (see start_steam() in companion.cxx). What we are after
      //    here is the same Steam installation whose library we have just
      //    modified. For now we assume the two coincide. Perhaps we should
      //    have a way of passing the Steam command we have resolved to the
      //    companion executable?
      //
      if (companion !== null              &&
          io.platform !== "win32"         &&
          !root.includes (`/${flatpak}/`) &&
          await io.executable (companion))
      {
        // The --steam option gets the companion executable to do the
        // necessary preparatory work and then replace its process image
        // with that of the Steam command. From this point on, the process
        // is subject to the usual Steam startup procedure.
        //
        // Note that by the time detach() returns, Steam may still be some
        // way away from being usable. In fact, for all we know, the companion
        // executable may still be looking for the Steam command. This is
        // sufficient for our purposes here since we are done modifying
        // the Steam library and have no further business with the client.
        //
        await io.detach (companion, ["--steam"]);
        return;
      }

      // Start Steam the usual way. The absence of Companion at this point
      // has no bearing on whether Steam itself needs to be started again.
      //
      await run (root, []);
    },
  };
}

export const node_steam_process_io: steam_process_io = {
  platform: process.platform,
  home:     homedir (),
  path:     process.env["PATH"] ?? "",
  registry: node_steam_root_io.registry,

  read_text: async (path) =>
  {
    // We use this to read files that may legitimately be absent. For
    // example, there is no reason for a user who has never installed the
    // Flatpak version of Steam to have its steam.pid file.
    //
    // For now we treat any inability to read the file as its absence.
    //
    // @@ Perhaps we should only suppress ENOENT here? The caller may be
    //    about to modify Steam's files on the assumption that Steam is
    //    no longer running, and an unreadable steam.pid file doesn't give
    //    us much grounds for making this assumption.
    //
    try
    {
      return await readFile (path, "utf8");
    }
    catch
    {
      return null;
    }
  },

  alive: (pid) =>
  {
    // POSIX has a convenient way of checking whether a process exists:
    // we can ask the operating system to send it signal 0, in which case
    // it goes through the usual checks involved in delivering a signal
    // without actually delivering one.
    //
    // So if this succeeds, we know there is a process with this id at
    // the time of the call.
    //
    try
    {
      process.kill (pid, 0);
      return true;
    }
    catch (e)
    {
      // There is one failure that is of interest to us here. If the
      // operating system tells us that we don't have permission to
      // signal the process, then presumably the process does exist.
      //
      // Note that we are only interested in establishing its existence
      // and have no intention of signalling it ourselves.
      //
      return e instanceof Error && "code" in e && e.code === "EPERM";
    }
  },

  executable: async (path) =>
  {
    // This is used when searching for a program to invoke. At this stage
    // all we are trying to establish is whether the candidate is worth
    // attempting to execute.
    //
    // There isn't much we can do with an inaccessible candidate, so let
    // the caller continue looking. The actual invocation will still
    // have to deal with the possibility that the program cannot be run
    // (for example, it may have gone away in the meantime).
    //
    // @@ Note that X_OK may succeed for a directory. Perhaps we should
    //    check that the candidate is a file as part of this test.
    //
    try
    {
      await access (path, constants.X_OK);
      return true;
    }
    catch
    {
      return false;
    }
  },

  detach: (file, args) => new Promise ((resolve, reject) =>
  {
    // We want the process we start here to be independent of Xi. In
    // particular, if we are starting Steam again after changing its
    // shortcuts file, the user should be able to close Xi without this
    // having any effect on Steam.
    //
    // There is nothing we need from the program's standard streams.
    // Besides, keeping them connected to Xi could leave the child with
    // streams whose other ends disappear when Xi exits.
    //
    // Note that windowsHide is for the console window that Node may
    // otherwise create when starting the program. Steam should still
    // be able to show its normal user interface.
    //
    const c = spawn (file, args, {detached:    true,
                                  stdio:       "ignore",
                                  windowsHide: true});

    // There is a distinction between spawn() returning a ChildProcess
    // object and the operating system having actually started the
    // process. For example, if the executable doesn't exist, Node will
    // normally report this to us by emitting an error on the object it
    // has just returned.
    //
    // So wait for an indication of whether the process was started before
    // completing the operation.
    //
    c.once ("error", reject);
    c.once ("spawn", () =>
    {
      // Detaching the process is only part of what we need to do. Node
      // still has a reference to the child which can keep its event loop
      // running. Give up this reference now that we know the process
      // has been started.
      //
      c.unref ();

      // Note that we deliberately don't wait for the process to exit.
      // In the start case this could mean waiting for the entire Steam
      // session. In the shutdown case the lifetime of the process we
      // just started doesn't necessarily tell us anything about the
      // lifetime of the Steam instance we asked to exit.
      //
      // The caller can use running() if it needs to establish that the
      // requested change has actually taken place.
      //
      resolve ();
    });
  }),
};
