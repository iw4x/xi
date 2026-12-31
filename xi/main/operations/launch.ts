import {
  posix,
  win32,
} from "node:path";

import {
  classify_error,
} from "./classify";

import type {
  steam_root,
} from "../platform/steam-root";

import type {
  client,
  failure,
} from "../../shared/view";

import type {
  installation,
  logger,
  operation,
} from "../core/contract";

// Start the specified client in the installation's root.
//
// The lifetime of the client process is independent of that of Xi. In
// particular, the user should be able to close Xi as soon as the launch
// operation completes and continue playing.
//
// On Windows there is very little to do here. On Linux, on the other hand,
// we have to arrange for the Windows executable to run in much the same
// environment it would have had if started by Steam. This is necessary
// for the Steam API to work with the native Steam client.
//
// Most of what we know about starting the client through Proton comes
// from the IW4x launcher, including some peculiarities of doing so on
// the Steam Deck. Some of this is empirical and may need revisiting as
// Steam and Proton evolve.
//
// Note that the operation completes once we have started the process.
// At that point there is nothing left for the operation to cancel.
//
export interface launch_input
{
  readonly installation: installation;
  readonly client:       client;
}

// A command in the form expected by the process implementation. Note
// that the environment is supplied by the caller in its entirety. This
// allows us to construct the environment for Proton without changing
// that of Xi itself.
//
export interface command
{
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd:  string;
  readonly env:  Readonly<Record<string, string | undefined>>;
}

export interface launch_deps
{
  readonly platform: "win32" | "linux";
  readonly env:      Readonly<Record<string, string | undefined>>;
  readonly log:      logger;

  // Whether we were started by Steam, which we infer from the presence
  // of SteamGameId in the original environment. In this case we assume
  // that Steam is already running and dispense with the somewhat involved
  // business of trying to establish this ourselves.
  //
  readonly started_by_steam: boolean;

  // Return the root of the native Steam installation, if found. For now
  // we expect to find Proton under this root as well.
  //
  readonly find_steam_root: () => Promise<steam_root | null>;
  readonly exists:          (path: string) => Promise<boolean>;

  // Return the names of the entries in the directory. A non-existent
  // directory is treated as an empty one, which is convenient when
  // looking for Proton in a Steam installation that the user has yet
  // to download any compatibility tools into.
  //
  readonly list:       (dir: string) => Promise<readonly string[]>;
  readonly make_dir:   (dir: string) => Promise<void>;
  readonly write_text: (path: string, text: string) => Promise<void>;

  // Start the process detached and resolve once it has been started.
  // The process implementation takes care of releasing any references
  // to the child that would otherwise keep Xi running.
  //
  // Note that a process which starts successfully and then exits with
  // an error will still have satisfied this contract.
  //
  readonly start: (c: command) => Promise<void>;

  // Run the process to completion and return its exit code. For the
  // purposes of the probe below we are only interested in whether it
  // succeeded, so an inability to start the process (or get it to
  // terminate in a reasonable amount of time) is represented by a
  // non-zero exit code.
  //
  readonly run: (c: command) => Promise<number>;

  readonly is_deck:       () => Promise<boolean>;
  readonly steam_running: () => Promise<boolean>;

  readonly is_file:          (path: string) => Promise<boolean>;
  readonly make_executable:  (path: string) => Promise<void>;
  readonly companion_active: () => Promise<boolean>;

  // Search PATH for the specified program and return its path, if found.
  // We use this to establish whether there is a Wine installation to
  // fall back on before attempting to start anything through it.
  //
  readonly which: (name: string) => Promise<string | null>;

  readonly wait:  (ms: number) => Promise<void>;
}

// The names under which the respective clients are installed by the
// CDN components. The client selected by the caller determines which
// of these we start.
//
const executables: {readonly [c in client]: string} = {
  iw4x:    "iw4x.exe",
  iw4x_mm: "iw4x (mm).exe",
};

// The Steam app id of MW2 multiplayer. Among other things, this gives
// us the identity under which the Steam API is initialized and the
// location of the Proton compatibility data that Steam would normally
// use for MW2.
//
const app_id = "10190";

// The Steam API probe installed by the steam-helper component.
//
// Note that this is called iw4x-steam.exe since steam.exe has a special
// meaning to Proton (it has a steam.exe of its own).
//
const probe = "iw4x-steam.exe";

// Give Steam some time to initialize after starting it. We don't have
// any means of being notified when it is ready to service Steam API
// requests, so for now we sleep and, where possible, check again.
//
// @@ Perhaps this should be a bounded wait on the probe succeeding
//    with a smaller interval between attempts.
//
const steam_wait_ms = 5000;

const companion_poll_ms = 500;
const companion_polls   = 360;

const flatpak = "com.valvesoftware.Steam";

// The operation has no value to return on success. Once the process
// has been started, the caller is free to do whatever it normally
// does after completing a launch.
//
type failed = {readonly kind: "failed"; readonly failure: failure};
type done   = {readonly kind: "done"; readonly value: null};

const done: done = {kind: "done", value: null};

// Keep the failures specific enough for us to tell at which point
// the launch failed from the error code. In particular, being unable
// to find a means of running the client on Linux is quite different
// from having found one and being unable to start it.
//
const not_there:   failed = {kind:    "failed",
                             failure: {code: "XI-5001", class: "other"}};

const not_started: failed = {kind:    "failed",
                             failure: {code: "XI-5002", class: "other"}};

const no_runner:   failed = {kind:    "failed",
                             failure: {code: "XI-5003", class: "other"}};

// Extract something resembling a version from a Proton directory name,
// for example, {9, 0} from Proton 9.0 or {8, 0, 5} from Proton 8.0-5.
// Return null if there is nothing that looks like a version.
//
function
version_of (name: string): readonly number[] | null
{
  // We are interested in the first sequence of numbers in the name,
  // treating both the dot and the dash as separators. In particular,
  // the dash in Proton 8.0-5 introduces another numeric component of
  // the version for the purposes of ordering these directories.
  //
  // There is little point in trying to make sense of the rest of the
  // name since all we need here is a reasonable guess as to which of
  // two Proton installations is newer.
  //
  // @@ This will need revisiting if Valve starts putting unrelated
  //    numbers before the version in the directory name.
  //
  const m = /\d+(?:[.-]\d+)*/.exec (name);

  return m === null ? null : m[0].split (/[.-]/).map (Number);
}

// Order the Proton directory names in the order in which we would
// prefer to use them.
//
export function
rank_protons (names: readonly string[]): string[]
{
  // Prefer Experimental if installed. Historically this has been the
  // version with the most recent fixes relevant to running IW4x and
  // is what the launcher preferred.
  //
  // Failing that, prefer the latest numbered release. Leave things
  // like Proton Hotfix until last since these are presumably installed
  // by Steam to address an issue with a particular game and may be
  // rather old compared to the regular releases.
  //
  // Note that Experimental is recognized by its exact directory name.
  // We have no useful version information for it with which to compare
  // it to the numbered releases.
  //
  const rank = (n: string): number =>
    n === "Proton - Experimental" ? 0 : version_of (n) !== null ? 1 : 2;

  const newer = (a: string, b: string): number =>
  {
    const x = version_of (a) ?? [];
    const y = version_of (b) ?? [];

    // Compare the individual components numerically starting with the
    // first one. A string comparison of the directory names would, for
    // example, put Proton 9.0 ahead of Proton 10.0 when sorting in
    // descending order.
    //
    // Treat a missing component as zero. This way 9.0-1 is newer than
    // 9.0 and 9 is equivalent to 9.0 for the purposes of the version
    // comparison.
    //
    for (let i = 0; i < Math.max (x.length, y.length); i++)
    {
      const d = (y[i] ?? 0) - (x[i] ?? 0);

      if (d !== 0)
        return d;
    }

    // Either the versions are equivalent or we couldn't extract a
    // version from either name. There is little more we can say about
    // their relative merits, but at least pick an order which doesn't
    // depend on the order in which the filesystem enumerated them.
    //
    return a.localeCompare (b);
  };

  // Establish the preference for the kind of Proton first and only
  // compare the versions of two installations with the same rank.
  //
  // Note that we sort a copy since the caller may have other uses for
  // the original list of directory entries.
  //
  return [...names].sort ((a, b) => rank (a) - rank (b) || newer (a, b));
}

export function
make_launch (
  deps: launch_deps
): operation<launch_input, null, never, failure>
{
  const path = deps.platform === "win32" ? win32 : posix;

  // There are several places below where an inability to start a
  // process is something we can recover from. In particular, we can
  // still try Wine if starting Proton fails and we can still try to
  // start the client if starting Steam fails.
  //
  // Deal with the exception here so that these cases can be expressed
  // in terms of whether the process was started. We do, of course,
  // want the underlying error in the log since it may be the only
  // indication of what went wrong with the first attempt.
  //
  const started = async (c: command): Promise<boolean> =>
  {
    try
    {
      await deps.start (c);

      return true;
    }
    catch (e)
    {
      deps.log.error ("unable to start a process", e, {file: c.file});

      return false;
    }
  };

  // Start the native Steam client with Companion loaded and wait for an
  // indication from Companion that it has become active.
  //
  const start_companion = async (root: string,
                                 companion: string): Promise<boolean> =>
  {
    try
    {
      await deps.make_executable (companion);
    }
    catch (e)
    {
      deps.log.error ("unable to make companion executable", e,
                      {file: companion});
    }

    // Recall that on Linux we need to arrange for the Companion module
    // to be loaded at the time the Steam client starts. The Companion
    // executable knows how to go about this given the --steam option.
    // In particular, it takes care of preparing LD_PRELOAD with the
    // appropriate path to the Companion module before executing Steam.
    //
    // Note that having successfully started this executable tells us
    // very little about how far Steam has got with its initialization.
    // It is quite possible that by the time started() returns, the
    // Companion module hasn't even been loaded yet.
    //
    if (!await started ({file: companion,
                         args: ["--steam"],
                         cwd:  root,
                         env:  deps.env}))
      return false;

    // Once loaded into the Steam client, Companion acquires a file lock
    // that it holds for the duration of its lifetime in the process.
    // This gives us something fairly inexpensive to check periodically
    // from here without having to know much about the initialization
    // sequence of the Steam client itself.
    //
    // Give Companion a reasonable amount of time to appear. How long
    // this actually takes may depend quite considerably on what Steam
    // needs to do on startup. For example, it may have an update to
    // apply before it gets around to starting the actual client.
    //
    // Note that we perform the first check without any delay since
    // there is little point in waiting an additional interval if
    // Companion has already become active.
    //
    for (let i = 0; i < companion_polls; i++)
    {
      if (await deps.companion_active ())
      {
        deps.log.info ("companion is active in steam");
        return true;
      }

      await deps.wait (companion_poll_ms);
    }

    // At this point we have run out of time waiting for Companion to
    // acquire its lock. Steam may well still be in the process of
    // starting up and Companion could become active shortly after
    // returning from here.
    //
    // For now, report this as a warning since we haven't established
    // that starting Steam itself has failed.
    //
    deps.log.warn ("companion did not become active in steam");
    return false;
  };

  const start_steam = async (root: string,
                             kind: steam_root["kind"],
                             companion: string | null): Promise<void> =>
  {
    if (companion !== null)
    {
      // There is still some initialization that Steam may have to go
      // through after Companion has become active in its process.
      // Give Steam some additional time to get going before returning
      // to the caller.
      //
      // Note that we do this regardless of whether we managed to
      // establish the presence of Companion in the running client.
      // The boolean returned by start_companion() is currently of
      // no consequence to this operation.
      //
      // @@ Should we distinguish the case where we couldn't start
      //    the Companion executable from the one where we merely
      //    ran out of time waiting for its module to become active?
      //    In the former case we may have made no progress whatsoever
      //    in starting Steam.
      //
      await start_companion (root, companion);
      await deps.wait (steam_wait_ms);
      return;
    }

    // We expect the native Steam installation to provide the steam
    // command on PATH. Starting it in this way should work both for
    // a Steam that is yet to be started and for one that is already
    // running but is still initializing.
    //
    // Note that we deliberately disregard the result of started().
    // For all we know there is already a Steam process coming up
    // and the next check will succeed anyway.
    //
    await started (kind === "flatpak"
      ? {file: "flatpak", args: ["run", flatpak], cwd: root, env: deps.env}
      : {file: "steam", args: [], cwd: root, env: deps.env});

    // The fact that we managed to start the steam command tells us
    // very little about whether Steam is ready to service requests
    // from a game. Give it a chance to get to that point before the
    // caller tries to check again.
    //
    // @@ Five seconds may be somewhat optimistic if Steam happens
    //    to be updating itself on startup.
    //
    await deps.wait (steam_wait_ms);
  };

  // Wine is the last resort on Linux. There is a reasonable chance
  // the client will run through it, though we don't expect the Steam
  // API to work with the native Steam client in this configuration.
  //
  const through_wine = async (root: string,
                              exe: string): Promise<done | failed> =>
  {
    // See if there is a Wine installation available to us. If there
    // isn't, then we have exhausted the means by which we know how
    // to run a Windows executable on this system.
    //
    const wine = await deps.which ("wine");

    if (wine === null)
      return no_runner;

    // Use the original environment here so that Wine runs with whatever
    // configuration the user normally runs it with. In particular, the
    // compatibility data path we may have prepared for Proton has no
    // business determining which prefix Wine uses.
    //
    // Note that at this point all we can say is whether the Wine
    // process itself started. Any failure in Wine after that point
    // is outside the scope of the launch operation.
    //
    return await started ({file: wine, args: [exe], cwd: root, env: deps.env})
      ? done
      : not_started;
  };

  // Try to run the client using the Proton installation that accompanies
  // the game. Distinguish between the absence of this installation and
  // a failure to start the client using it.
  //
  const through_own = async (
    root: string,
    exe: string): Promise<"started" | "missing" | "failed"> =>
  {
    // There are two parts to the environment we are going to run the
    // client in. We have Proton itself under linux/proton and the Steam
    // Linux Runtime under linux/runtime. The latter provides the entry
    // point through which we arrange for Proton to be run.
    //
    // Note that both are part of the installation we are dealing with
    // here. There is no assumption that the user has Steam installed
    // somewhere on the system or has already used it to download Proton.
    //
    const tools   = path.join (root, "linux", "proton");
    const runtime = path.join (root, "linux", "runtime");
    const proton  = path.join (tools, "proton");
    const entry   = path.join (runtime, "_v2-entry-point");

    // For now we establish the presence of this environment by looking
    // for the two entry points. This is sufficient for deciding whether
    // we have something to attempt to run the client with.
    //
    // @@ This doesn't tell us much about the state of the rest of the
    //    installation. For example, the runtime entry point could exist
    //    with some of the libraries it expects to find missing. We leave
    //    this sort of thing to fail during startup for now.
    //
    if (!await deps.exists (proton) || !await deps.exists (entry))
      return "missing";

    // Keep the compatibility data somewhere separate from Proton itself.
    // In particular, replacing the contents of linux/proton as part of
    // an update should have no bearing on the Wine environment that was
    // created for the client during an earlier run.
    //
    // Note that prefix here is the compatibility data directory we pass
    // to Proton. The actual Wine prefix will be maintained by Proton
    // underneath this directory.
    //
    const prefix = path.join (root, ".xi", "prefix");

    // Since the runtime and Proton live underneath the game installation,
    // we need to make their locations known to the compatibility
    // environment explicitly. The paths are passed as a colon-separated
    // list, which we use for both the tool paths and the mounts below.
    //
    const mounts = [tools, runtime].join (":");

    // The compatibility data directory may not exist yet, particularly
    // if this is the first time the client is being run after installing
    // the game. Create it before handing things over to Proton.
    //
    // We arrange for the application ID to be available in the game's
    // working directory as well. Normally some of this preparation would
    // have been done as part of launching the game through Steam, but
    // there is no Steam client involved in putting together this launch.
    //
    await deps.make_dir (prefix);
    await deps.write_text (path.join (root, "steam_appid.txt"), app_id);

    // Run Proton through the runtime entry point. Note the two occurrences
    // of waitforexitandrun here. The first is the verb passed to the
    // runtime entry point itself, with everything following -- describing
    // the command to be run inside that environment. The second is the
    // corresponding verb passed to Proton along with the executable we
    // actually want to run.
    //
    // There is quite a bit of information that would ordinarily be
    // supplied by the Steam client when constructing such a command. We
    // supply the relevant bits ourselves, using the application ID and
    // the installation paths established above.
    //
    // In particular, we have no Steam client installation path to pass
    // here. Set it to an empty string explicitly so that we don't end up
    // inheriting one from the environment in which Xi happens to have
    // been started.
    //
    // Note that we run with the game installation as the working
    // directory. From the point of view of the client, the executable
    // should have been started from this directory much as it would
    // have been if the user had run it directly on Windows.
    //
    return await started ({
      file: entry,
      args: ["--verb=waitforexitandrun", "--",
             proton, "waitforexitandrun", exe],
      cwd:  root,
      env:  {...deps.env,
             SteamAppId:                       app_id,
             SteamGameId:                      app_id,
             STEAM_COMPAT_DATA_PATH:           prefix,
             STEAM_COMPAT_CLIENT_INSTALL_PATH: "",
             STEAM_COMPAT_INSTALL_PATH:        root,
             STEAM_COMPAT_TOOL_PATHS:          mounts,
             STEAM_COMPAT_MOUNTS:              mounts,
             UMU_ID:                           `umu-${app_id}`,
             PROTON_FORCE_LARGE_ADDRESS_AWARE: "1"},
    })
      ? "started"
      : "failed";
  };

  const find_proton = async (steam: string): Promise<string | null> =>
  {
    // For now we only look in the library under the Steam installation
    // root, which is where we expect Steam to install its compatibility
    // tools by default.
    //
    // @@ We probably ought to look in the other Steam libraries and
    //    compatibilitytools.d at some point. In particular, a user
    //    running Proton GE may have no Valve-provided Proton installed
    //    at all.
    //
    const common = path.join (steam, "steamapps", "common");
    const names  = (await deps.list (common))
      .filter ((n) => n.startsWith ("Proton"));

    // The directory name alone is a fairly weak indication that there
    // is a Proton installation there. For example, the user may have
    // interrupted the download of Experimental and there may still
    // be a perfectly usable numbered release installed.
    //
    // So look for the proton script in each of these directories in
    // preference order and pick the first one that has it.
    //
    for (const n of rank_protons (names))
    {
      const p = path.join (common, n, "proton");

      if (await deps.exists (p))
        return p;
    }

    // Note that the existence of the script is as far as we go in
    // establishing whether a Proton installation is usable.
    //
    // @@ It may make sense to return all the candidates and try the
    //    next one if starting the first fails. For now a failure to
    //    start the selected Proton sends us straight to Wine.
    //
    return null;
  };

  return async (x) =>
  {
    // The client's working directory is the root of the installation.
    // This matters since quite a bit of what the game does is relative
    // to its working directory. On Linux this applies to the commands
    // we use to get the client running as well.
    //
    const root = x.installation.root;
    const exe  = path.join (root, executables[x.client]);

    try
    {
      // Before doing anything that could take a while (starting Steam,
      // initializing a Proton prefix, etc.), establish that there is
      // actually a client to start.
      //
      // A missing executable at this point normally means something
      // has happened to the installation since we last established
      // that it was ready to play. Leave dealing with that to the
      // caller.
      //
      if (!await deps.exists (exe))
        return not_there;

      // There is nothing special we have to arrange on Windows. The
      // client is a native executable as far as the OS is concerned
      // and can initialize the Steam API in the usual manner.
      //
      // Note that we don't go through the business of finding and
      // starting Steam here. That is part of arranging the environment
      // in which the Windows Steam API talks to the Linux Steam client
      // when run through Proton.
      //
      if (deps.platform === "win32")
      {
        return await started ({file: exe, args: [], cwd: root, env: deps.env})
          ? done
          : not_started;
      }

      // On Linux we would prefer to run the client through Proton.
      // For this we need to know where the native Steam installation
      // is, since the environment we construct below refers to it.
      //
      // There is a fairly common case where Steam is installed but
      // has no Proton installed yet (for example, the user has never
      // played a Windows game through it). Treat this in the same
      // manner as not having found Steam.
      //
      const found  = await deps.find_steam_root ();
      const steam  = found?.path ?? null;
      const proton = steam === null ? null : await find_proton (steam);

      if (found === null || steam === null || proton === null)
      {
        // At this point we are missing some of the information necessary
        // to construct an environment for running the client with Steam's
        // Proton. For example, the user may have Steam installed without
        // ever having had a reason to download a version of Proton.
        //
        // We may still be able to run the client using the copy of Proton
        // that accompanies the game, which is one of the reasons for
        // distributing it in the first place. In particular, everything
        // we need to construct that environment can be located relative
        // to the game installation without involving Steam.
        //
        const own = await through_own (root, exe);

        if (own === "started")
          return done;

        // Failing that, the remaining possibility is to run the client
        // under an ordinary Wine installation. The distinction between
        // not having our own Proton installation and having one that we
        // couldn't start is of little consequence as far as deciding what
        // to try next is concerned. It is useful, though, to retain this
        // information in the log since it may explain why the client
        // ended up running under Wine on a particular system.
        //
        // @@ An exception during the preparation of the bundled Proton
        //    environment will still propagate from through_own(). It is
        //    unclear whether attempting to run the client under Wine in
        //    this case would accomplish much, especially if the underlying
        //    problem has to do with the game installation itself.
        //
        deps.log.info (own === "missing"
          ? "no proton, so wine runs the client"
          : "proton wouldn't start, so wine runs the client");

        return await through_wine (root, exe);
      }

      // There are some peculiarities to running the client on the Steam
      // Deck which affect both the environment and the actual command
      // we end up starting. Establish which case we are dealing with
      // here so that the two agree.
      //
      const deck = await deps.is_deck ();

      // Normally Steam arranges for each Windows game to have a Wine
      // prefix under steamapps/compatdata, keyed by the game's app id.
      // We want the client to run with the compatibility data associated
      // with MW2 multiplayer.
      //
      // Note that STEAM_COMPAT_DATA_PATH refers to the directory under
      // compatdata and Proton itself takes care of the pfx subdirectory
      // under it. There may already be a prefix here from running MW2
      // through Steam, which Proton can reuse.
      //
      const prefix = path.join (steam, "steamapps", "compatdata", app_id);

      await deps.make_dir (prefix);

      // A game started outside of Steam needs some way of telling the
      // Steam API which application it is. The customary way of doing
      // this is to have a steam_appid.txt file in its working directory.
      //
      // Write it on every launch since we know what the app id should
      // be and have no reason to preserve whatever may have been left
      // there by a previous installation.
      //
      await deps.write_text (path.join (root, "steam_appid.txt"), app_id);

      // Construct what is in effect the subset of the environment that
      // Steam would have supplied had it started the game itself.
      //
      // Note that Xi may have been started through Steam in which case
      // some of these variables could already be present but refer to
      // Xi (as a non-Steam game, for example). This is why we set them
      // unconditionally after copying the original environment.
      //
      const env = {
        ...deps.env,

        SteamAppId:                       app_id,
        SteamGameId:                      app_id,
        STEAM_COMPAT_DATA_PATH:           prefix,
        STEAM_COMPAT_CLIENT_INSTALL_PATH: steam,

        // This comes from the launcher. There were cases of the 32-bit
        // client apparently running out of address space on the Deck
        // which forcing large address awareness seemed to address.
        //
        // @@ Revisit this once we no longer have to cater to the 32-bit
        //    client here. In particular, see if this has any effect on
        //    running the 64-bit client through current versions of
        //    Proton.
        //
        ...(deck ? {PROTON_FORCE_LARGE_ADDRESS_AWARE: "1"} : {}),
      };

      // Next try to establish whether the native Steam client is
      // running and, if it isn't, get it started.
      //
      // Ideally what we want to establish here is that the Steam API
      // can be initialized from within the environment in which we
      // are about to run IW4x. The mere existence of a Steam process
      // doesn't necessarily tell us this. For example, the process
      // may be waiting for the user to sign in.
      //
      // There is one case where we can dispense with all of this,
      // which is if Steam started Xi in the first place. Starting
      // another steam command from within that environment seems
      // rather pointless.
      //
      const file      = path.join (root, "linux", "companion");
      const companion =
        found.kind === "native" && await deps.is_file (file)
          ? file
          : null;

      if (companion !== null && !await deps.companion_active ())
      {
        if (deps.started_by_steam)
          deps.log.warn ("steam started xi without companion, " +
                         "so friends won't see the game being played");
        else
          await start_companion (root, companion);
      }

      if (!deps.started_by_steam)
      {
        if (deck)
        {
          // Unfortunately, the probe we use below has historically
          // been unreliable on the Steam Deck. The suspicion at the
          // time was that there was something missing from the prefix
          // which the probe depended on.
          //
          // So on the Deck settle for establishing that there is a
          // Steam process running. If there isn't, make a few attempts
          // at starting it, giving it some time to come up between
          // attempts.
          //
          // @@ It would be good to establish what exactly prevents
          //    the probe from working here. Perhaps with the current
          //    Steam Linux Runtime we can use the same check on both
          //    the Deck and a regular Linux installation.
          //
          for (let i = 0; i < 3 && !await deps.steam_running (); i++)
            await start_steam (root, found.kind, companion);

          // Note that there is no check following the last attempt.
          // We are going to try starting the client regardless and
          // have presumably done what we reasonably can to get Steam
          // started by this point.
          //
        }
        else
        {
          // On a regular Linux installation we can use the small
          // Windows program installed by the steam-helper component
          // to see if the Steam API initializes successfully.
          //
          // Run it through the same Proton with the same environment
          // that we are about to run the client with. This way we are
          // testing something reasonably close to what will happen
          // when IW4x calls SteamAPI_Init().
          //
          const p = path.join (root, probe);

          const check = (): Promise<number> =>
            deps.run ({file: proton,
                       args: ["run", p, "check"],
                       cwd:  root,
                       env});

          // There may be no probe in the installation, for example,
          // if this is an older installation of IW4x. In this case
          // we can't establish whether Steam is already running and
          // might as well make an attempt at starting it.
          //
          // If the probe is present but fails, make the same attempt
          // on the assumption that Steam isn't running yet. Of course,
          // there could be any number of other reasons for the probe
          // failing, which we have no good way of distinguishing here.
          //
          if (!await deps.exists (p) || await check () !== 0)
          {
            await start_steam (root, found.kind, companion);

            // If we have the means of checking, see whether starting
            // Steam has made any difference.
            //
            // A failure at this point is worth mentioning in the log
            // but there is little to be gained from failing the launch
            // over it. The client may still be quite usable without
            // whatever functionality depends on the Steam API.
            //
            // Note that in the absence of the probe we have no basis
            // on which to issue this warning.
            //
            if (await deps.exists (p) && await check () !== 0)
              deps.log.warn ("steam isn't running, starting the client anyway");
          }
        }
      }

      // Finally, construct the command that will run the client.
      //
      // On a regular Linux installation we have historically been
      // able to invoke the proton script directly with the run verb.
      // With the environment prepared above this appears to be
      // sufficient to get IW4x running and have the Steam API talk
      // to the native Steam client.
      //
      // On the Deck we have to go through rather more trouble. Here
      // we more or less reproduce the command Steam uses to run a
      // Windows game within the Steam Linux Runtime.
      //
      // The outermost process is Steam's reaper which supervises the
      // resulting process tree under the game's app id. It starts
      // steam-launch-wrapper which, in turn, arranges for the Steam
      // runtime libraries to be available to the subsequent command.
      //
      // That command is the entry point into the sniper runtime
      // container. Inside the container we finally invoke Proton
      // with the Windows executable. The waitforexitandrun verb is
      // part of the invocation inherited from the launcher.
      //
      // Note that the fact that these processes wait for one another
      // is of no concern to Xi. From our perspective it is all a
      // detached process which we can leave running once started.
      //
      // @@ This assumes that the Steam installation has the sniper
      //    runtime and that the selected Proton is suitable for running
      //    in it. We should probably derive this from the compatibility
      //    tool's metadata at some point, especially if we start
      //    supporting custom Proton installations.
      //
      const c: command = deck
        ? {file: path.join (steam, "ubuntu12_32", "reaper"),
           args: ["SteamLaunch", `AppId=${app_id}`, "--",
                  path.join (steam, "ubuntu12_32", "steam-launch-wrapper"),
                  "--",
                  path.join (steam, "steamapps", "common",
                             "SteamLinuxRuntime_sniper", "_v2-entry-point"),
                  "--verb=waitforexitandrun", "--",
                  proton, "waitforexitandrun", exe],
           cwd:  root,
           env}
        : {file: proton, args: ["run", exe], cwd: root, env};

      // At this point starting the outermost process successfully is
      // sufficient for completing the operation. This may be several
      // processes removed from the actual IW4x process, particularly
      // on the Deck.
      //
      // Note that this means we won't see a failure to initialize the
      // runtime container or the Wine prefix if it occurs after the
      // process has been started.
      //
      // @@ If we ever need a stronger indication of a successful
      //    launch, we will probably need some cooperation from the
      //    client itself.
      //
      if (await started (c))
        return done;

      // We couldn't get the Proton command started at all. There is
      // still a chance that Wine will work, though presumably with
      // somewhat diminished Steam integration.
      //
      // Note that we don't attempt to undo the preparation we did
      // for Proton. The compatibility data directory may have been
      // there before we got involved and steam_appid.txt is still
      // correct for the client.
      //
      deps.log.info ("proton wouldn't start, so wine runs the client");

      return await through_wine (root, exe);
    }
    catch (e)
    {
      // The failures we expect to be able to recover from have been
      // dealt with closer to where they occur (see started() above).
      //
      // Anything that gets here prevented us from getting to the
      // point where we could start the client. This could, for
      // example, be an inability to create the compatibility data
      // directory or write steam_appid.txt.
      //
      // Leave the classification of such failures to the common
      // operation error handling code.
      //
      return {kind: "failed", failure: classify_error (e)};
    }
  };
}
