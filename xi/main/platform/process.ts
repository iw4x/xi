import {
  execFile,
  spawn,
} from "node:child_process";

import {
  access,
  constants,
  readFile,
} from "node:fs/promises";

import {
  delimiter,
  join,
} from "node:path";

// The process-related functionality required by the client launching code.
// We keep the details of starting and waiting for processes here so that
// the launching code can deal with the command to run without having to
// know how Node manages the lifetime of the resulting process.
//
export interface process_command
{
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd:  string;
  readonly env:  Readonly<Record<string, string | undefined>>;
}

// Start the specified command and arrange for its process to outlive ours.
// Resolve once the process has been started, with a failure to start it
// communicated as an exception.
//
// Note that a successfully started process may well fail shortly afterwards.
// As far as this function is concerned, though, starting it is all we are
// responsible for.
//
export function
start_detached (c: process_command): Promise<void>
{
  return new Promise ((resolve, reject) =>
  {
    // There are a couple of things we need to do for the child process to
    // continue running independently of us.
    //
    // On POSIX, detached puts the child into a new session with its own
    // process group. On Windows it allows the child to continue running
    // after the parent exits.
    //
    // We must not leave the child's standard streams connected to ours.
    // In particular, there is nobody to read from the child's output once
    // Xi has exited. Since we have no use for the output to begin with,
    // arrange for it to be discarded.
    //
    // Note that detaching the process doesn't by itself make Node stop
    // waiting for it. We take care of that once we know the process has
    // actually been started (see below).
    //
    // On Windows we leave the question of whether to show a window up to
    // the program being started.
    //
    const p = spawn (c.file, c.args, {cwd:         c.cwd,
                                      env:         c.env,
                                      detached:    true,
                                      stdio:       "ignore",
                                      windowsHide: false});

    // The fact that spawn() returned a ChildProcess object doesn't mean
    // we managed to start the process. For example, the executable may
    // no longer be there by the time Node tries to run it.
    //
    // So wait for the spawn event before reporting success to the caller.
    // At this point we have no further interest in the process and can
    // remove its reference from the event loop. Otherwise Node would keep
    // running until the child exits, which in this case could mean waiting
    // for the user to finish playing the game.
    //
    p.once ("spawn", () =>
    {
      p.unref ();
      resolve ();
    });

    // If we couldn't start the process, then we get an error event instead
    // of the spawn event. Pass the error on to the caller who should have
    // enough context to decide what to do with it.
    //
    // Note that we leave the handler installed after a successful spawn.
    // A subsequent error cannot change the outcome of the already resolved
    // promise.
    //
    p.once ("error", reject);
  });
}

// Run the specified command to completion and return its exit code. Return
// -1 if we couldn't run the command or if it terminated without an exit
// code (for example, as a result of a signal).
//
// If the command is still running after timeout_ms milliseconds, ask Node
// to terminate it.
//
export function
run_to_end (c: process_command, timeout_ms: number): Promise<number>
{
  return new Promise ((resolve) =>
  {
    // Here we are running a command whose outcome we need before we can
    // proceed. The commands we currently run this way are expected to do
    // very little work and we are only interested in their exit status.
    //
    // Use execFile() which takes care of waiting for the process and
    // collecting its output. Note that we run the executable directly,
    // so none of the arguments are subject to interpretation by a shell.
    //
    // There is little sense in keeping Xi waiting indefinitely for one of
    // these commands. If something goes wrong and the command gets stuck,
    // have Node send it the termination signal after the specified timeout.
    //
    // @@ Note that this is not necessarily an upper bound on how long we
    //    will wait here. A process that ignores the termination signal
    //    may keep execFile() waiting. Do we need to do something about
    //    this for the kinds of commands we run?
    //
    execFile (c.file, c.args, {cwd:         c.cwd,
                               env:         c.env,
                               timeout:     timeout_ms,
                               windowsHide: true},
              (e) =>
              {
                // execFile() considers a non-zero exit status an error.
                // For us it can be a perfectly valid answer (think of
                // pgrep returning 1 to indicate that it didn't find a
                // matching process).
                //
                // So translate the result back into the exit code of the
                // command, with -1 reserved for cases where we have no
                // numeric exit code to return.
                //
                // For example, if the executable is missing, then e.code
                // will contain ENOENT. If the process was terminated by
                // a signal, then we may have no exit code at all.
                //
                if (e === null)
                  resolve (0);
                else
                  resolve (typeof e.code === "number" ? e.code : -1);
              });
  });
}

// Search the specified PATH for a program with the given name. Return the
// path of the first executable candidate we find and null if we find none.
//
// The search is intended for the Linux client launching code and implements
// the subset of executable lookup that we currently need.
//
export async function
which (name: string, path: string | undefined): Promise<string | null>
{
  // Search the directories in the order in which they appear in PATH.
  // If the user has several installations of the same program, then we
  // should normally pick the same one they would get by running it from
  // their shell (subject to the differences discussed below).
  //
  // Note that the PATH comes from the caller. In particular, there is no
  // implicit fallback to process.env.PATH if none was supplied.
  //
  for (const d of (path ?? "").split (delimiter))
  {
    // An empty component in PATH traditionally stands for the current
    // directory. We are looking for an installed program and have no
    // particular reason to search the directory Xi happens to be running
    // from, so skip such components.
    //
    // This takes care of an unset or empty PATH as well.
    //
    if (d === "")
      continue;

    const p = join (d, name);

    try
    {
      // Finding something with the right name is insufficient since we
      // intend to run it. Ask the OS whether we have execute access to
      // it before accepting this candidate.
      //
      // Note that this is only a preliminary check. By the time we get
      // around to running the program, the file may have disappeared
      // and we still have to deal with the resulting failure.
      //
      // @@ On POSIX a directory can satisfy X_OK (in which case it means
      //    we can search the directory). Perhaps we should make sure
      //    this is a regular file as well?
      //
      // @@ We currently preserve relative PATH components. This may be
      //    problematic if the caller subsequently runs the program with
      //    a working directory different from ours.
      //
      await access (p, constants.X_OK);
      return p;
    }
    catch
    {
      // We couldn't use this candidate for some reason. There may still
      // be a usable copy of the program further down PATH, so carry on
      // with the search.
      //
      // For our purposes an inaccessible candidate is of as little use
      // as one that doesn't exist.
    }
  }

  return null;
}

// Return true if the specified os-release contents identify the operating
// system as SteamOS.
//
// This is split out from reading the file itself so that we can exercise
// the recognition logic without having to run the tests on SteamOS.
//
export function
steamos (os_release: string): boolean
{
  // The distribution identifies itself in os-release by means of the ID
  // variable. This is intended to be used programmatically and should be
  // independent of how the distribution chooses to present its name to
  // the user (PRETTY_NAME, for example).
  //
  // The file contains one assignment per line and the value may be quoted.
  // For what we need here it is sufficient to recognize the two common
  // spellings of the assignment:
  //
  // ID=steamos
  // ID="steamos"
  //
  // Match the whole line so that we don't accidentally match ID_LIKE or
  // some other assignment containing a similar-looking string.
  //
  // @@ We don't implement the full os-release quoting rules here. In
  //    particular, we don't recognize a single-quoted ID and the two
  //    optional double quotes need not be paired. Probably not an issue
  //    for the file actually shipped by SteamOS.
  //
  return /^ID="?steamos"?$/m.test (os_release);
}

// Return true if we appear to be running on a Steam Deck.
//
// Note that what we actually detect here is SteamOS. For the purposes of
// launching the client we currently assume that an installation of SteamOS
// needs the same treatment as the one running on a Steam Deck.
//
export async function
is_steam_deck (): Promise<boolean>
{
  try
  {
    // os-release should describe the distribution under which Xi is
    // running. Use it to make the decision without having to know anything
    // about the version of the Steam client installed on the system.
    //
    // @@ The os-release specification provides for /usr/lib/os-release
    //    as a fallback if /etc/os-release is missing. Do we have any
    //    reason to expect this on SteamOS?
    //
    // @@ Now that SteamOS can run on hardware other than the Steam Deck,
    //    perhaps this function should be named is_steamos()? It is the
    //    operating environment that we are interested in here.
    //
    return steamos (await readFile ("/etc/os-release", "utf8"));
  }
  catch
  {
    // Presumably we are running on a system where this information is
    // unavailable. We have no grounds for assuming that it needs the
    // SteamOS-specific treatment, so fall back to the ordinary launching
    // machinery.
    //
    // Note that we treat a failure to determine the distribution the same
    // way as determining that it isn't SteamOS. This is a best-effort
    // guess and there is little sense in failing the launch over it.
    //
    return false;
  }
}

// Return true if we can find a running process named steam.
//
// This is a best-effort indication that the Steam client is running. It
// tells us nothing about how far along Steam is in its initialization.
//
export async function
steam_process_running (): Promise<boolean>
{
  // Use pgrep to look through the system's processes for one named steam.
  // We only need to know whether there is such a process, which pgrep
  // conveniently communicates by means of its exit status.
  //
  // Note the -x option which requires the entire process name to match.
  // Without it we could mistake one of Steam's helper processes for the
  // Steam client itself. We are matching the process name here, which
  // doesn't include the arguments with which Steam was started.
  //
  // There is no particular directory this command needs to be run from.
  // Use the root directory so that running it doesn't depend on the
  // continued existence of Xi's current working directory.
  //
  // Use the environment Xi was started with, which should have the PATH
  // necessary to find pgrep on the system.
  //
  // @@ Strictly speaking, finding a process named steam doesn't mean
  //    there is a Steam instance we can communicate with. For example,
  //    it could belong to another user on the same machine. Should we
  //    restrict the search to our effective user id?
  //
  // @@ There is a race here in that Steam may exit (or start) between
  //    this check and our acting on its result. The launching code must
  //    be able to cope with that.
  //
  // If pgrep couldn't run for some reason, then we have no evidence that
  // Steam is running and return false. Give it a generous amount of time
  // to do its work so that a particularly busy system doesn't cause us
  // to make this assumption unnecessarily.
  //
  return await run_to_end ({file: "pgrep",
                            args: ["-x", "steam"],
                            cwd:  "/",
                            env:  process.env},
                           10_000) === 0;
}
