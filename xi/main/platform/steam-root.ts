import {
  execFile,
} from "node:child_process";

import {
  stat,
} from "node:fs/promises";

import {
  homedir,
} from "node:os";

import {
  posix,
  win32,
} from "node:path";

import {
  promisify,
} from "node:util";

import type {
  steam_installation,
} from "../../shared/view";

// Locate the Steam directory for the purposes of maintaining the Steam
// library entries. What we are interested in here is the directory under
// which Steam keeps the per-account data (userdata/), since this is where
// each account's shortcuts.vdf resides.
//
// There is some variation in how we arrive at this directory depending on
// how Steam was installed. See candidates() for the details.
//

// The system facilities used to locate Steam.
//
// Note that we make the platform and the home directory part of this
// interface as well. This way we can exercise the Windows discovery logic
// on a Linux machine, for example, without involving the actual registry
// or having to arrange the files in any particular way on the host.
//
export interface steam_root_io
{
  readonly platform:  NodeJS.Platform;
  readonly home:      string;
  readonly sandboxed: boolean;

  // Return the data of the specified registry value or null if we were
  // unable to obtain it.
  //
  readonly registry:  (key: string, name: string) => Promise<string | null>;

  // Return true if the path resolves to a directory.
  //
  readonly directory: (path: string) => Promise<boolean>;
}

const flatpak = "com.valvesoftware.Steam";

export interface steam_root
{
  readonly path: string;
  readonly kind: Exclude<steam_installation, "none">;
}

export function
flatpak_sandboxed (env: Readonly<Record<string, string | undefined>>): boolean
{
  // If we were started by the Flatpak version of Steam, then chances are
  // we are running inside Steam's sandbox and our view of the filesystem
  // is that of Steam itself.
  //
  // Note that we check for Steam's application ID here since being inside
  // an arbitrary Flatpak sandbox tells us little about how Steam is
  // installed or which directories it has access to.
  //
  return env["FLATPAK_ID"] === flatpak;
}

// Return the prospective Steam directories in the order of preference.
// The caller will establish whether any of them is suitable for what we
// are about to do with Steam.
//
async function
candidates (io: steam_root_io): Promise<string[]>
{
  if (io.platform === "win32")
  {
    const r: string[] = [];

    // On Windows we have the benefit of Steam recording its location in
    // the registry, so there is little reason for us to guess where it
    // might have been installed (under Program Files, for example).
    //
    // We start with the location recorded for the current user, which is
    // presumably the Steam installation this user has been using. There
    // is a chance this entry refers to an installation that has since
    // been moved or removed, in which case we still have the location
    // recorded by the installer in the machine-wide key to try.
    //
    // Note that the Steam installer is a 32-bit program and so on a
    // 64-bit Windows its machine-wide key ends up under WOW6432Node.
    //
    // @@ Perhaps we should specify the registry view explicitly when
    //    querying the installer's key? For now this assumes we are
    //    querying the registry from the native 64-bit environment.
    //
    for (const [k, n] of [
      ["HKCU\\Software\\Valve\\Steam",             "SteamPath"],
      ["HKLM\\Software\\WOW6432Node\\Valve\\Steam", "InstallPath"],
    ] as const)
    {
      const v = await io.registry (k, n);

      // A successful query need not give us anything usable (the value
      // could have been left empty, for example). In this case there is
      // nothing to add to the search.
      //
      // Note that SteamPath is normally spelled with forward slashes.
      // Normalize it using the Windows path semantics so that the caller
      // gets the same spelling of the path regardless of which registry
      // value we got it from, at least as far as the directory separators
      // are concerned.
      //
      if (v !== null && v !== "")
        r.push (win32.normalize (v));
    }

    // At this point all we have are the locations Steam claims to have
    // been installed at. We leave checking whether these directories
    // still exist to the caller, the same way we do for the locations
    // guessed below.
    //
    return r;
  }

  const h = io.home;

  // On Linux things are a little less uniform. A distribution-packaged
  // Steam installation will normally have its data under the user's
  // home directory, with one or more entries under .steam/ referring to
  // the actual directory.
  //
  // Start with these entries since they may get us to the right place
  // on a machine where the Steam data has been moved elsewhere. We then
  // try the usual location of the data itself in case the entries under
  // .steam/ are missing.
  //
  // The Flatpak installation has a separate notion of the user's data
  // directory which, from the host's point of view, is under .var/app/.
  // We try this location last, so on a machine with both installations
  // initialized we will end up using the native one.
  //
  // @@ We may eventually have to be a bit more discerning about which
  //    Steam installation we use here. In particular, the native one
  //    may be left over from before the user switched to the Flatpak.
  //    The presence of userdata/ won't tell us which one they actually
  //    use these days.
  //
  // For now the non-Windows case assumes the Linux directory layout.
  //
  return [
    posix.join (h, ".steam", "steam"),
    posix.join (h, ".steam", "root"),
    posix.join (h, ".local", "share", "Steam"),
    posix.join (h, ".var", "app", flatpak, ".local", "share", "Steam"),
  ];
}

// Return the Steam directory that we can use for maintaining the library
// entries or null if we couldn't find one.
//
// A freshly installed Steam client may be of no use to us until it has
// been run and initialized for an account. For the purposes of this
// function we take the presence of userdata/ to mean it has been
// initialized sufficiently for us to proceed.
//
export async function
find_steam_root (io: steam_root_io = node_steam_root_io)
  : Promise<steam_root | null>
{
  // Use the path semantics of the platform we are probing. In particular,
  // using the host's path implementation here would make the Windows
  // case behave somewhat differently when exercised by a test on Linux.
  //
  const path = io.platform === "win32" ? win32 : posix;

  for (const d of await candidates (io))
  {
    // Checking for the Steam directory itself would be a fairly weak
    // indication that we have found something useful. For example, the
    // directory could be what's left of a previous installation, or it
    // could have been created by an installer that hasn't finished
    // setting Steam up yet.
    //
    // What we need to get at eventually is the per-account data under
    // userdata/, so check for this directory directly. Note that this
    // works just as well if d itself is a symbolic link, which is quite
    // common in the Linux case.
    //
    // We don't try to establish whether there are any usable account
    // directories under userdata/ at this point. The code dealing with
    // the library entries will have to examine its contents anyway.
    //
    if (await io.directory (path.join (d, "userdata")))
    {
      const kind = io.sandboxed || d.includes (`/${flatpak}/`)
        ? "flatpak"
        : "native";

      return {path: d, kind};
    }
  }

  // We couldn't find an initialized Steam installation at any of the
  // locations we know about. As far as offering to create a Steam library
  // entry is concerned, we can treat this the same as Steam not being
  // installed.
  //
  return null;
}

// Extract the data of the specified registry value from the output of
// reg.exe query. The part of the output we are interested in looks
// something like this:
//
//   SteamPath    REG_SZ    c:/program files (x86)/steam
//
// The fields are separated by four spaces.
//
export function
parse_reg_query (stdout: string, name: string): string | null
{
  // Besides the line containing the value, the output normally includes
  // the name of the registry key with some blank lines around it. We
  // don't particularly care where in the output the value appears, so
  // examine each line independently.
  //
  // Accept either spelling of the line ending. We normally get CRLF from
  // reg.exe but there is little reason to require it here (in particular,
  // this makes constructing the output for a test a bit more natural).
  //
  for (const l of stdout.split (/\r?\n/))
  {
    // Note that both the name of a registry value and its data can
    // contain spaces. In particular, splitting this line into
    // whitespace-separated words would make quite a mess of a path
    // under Program Files (x86).
    //
    // Instead, use the REG_* field and the spacing around it to establish
    // where the value name ends and its data begins. Once we get to the
    // data we take the rest of the line verbatim since any spaces there
    // could conceivably be part of the path.
    //
    const m = /^\s*(.+?) {4}(REG_[A-Z_]+) {4}(.*)$/.exec (l);

    // Check that this is the value we asked for. We normally only get one
    // such line since we query an individual value (see the /v option
    // below), but there is little point in relying on this here.
    //
    // Note that we leave an empty value as an empty string. The caller
    // will decide whether such a value is of any use.
    //
    if (m?.[1] === name)
      return m[3] ?? null;
  }

  // Either the value wasn't in the output or reg.exe gave us something
  // we don't recognize.
  //
  // @@ The format of this output is something of an implicit interface
  //    between us and reg.exe. If we run into a version of Windows that
  //    formats it differently, then we will silently fail to find Steam
  //    through this registry value.
  //
  return null;
}

export const node_steam_root_io: steam_root_io = {
  platform:  process.platform,
  home:      homedir (),
  sandboxed: flatpak_sandboxed (process.env),

  registry: async (key, name) =>
  {
    try
    {
      // Node doesn't provide an interface to the Windows registry, so
      // use the utility that comes with Windows for this.
      //
      // Query the individual value since there is no reason to involve
      // the rest of the key's contents. We pass the key and the value
      // name as individual arguments to the process, which takes care
      // of any quoting that may be necessary without involving a shell.
      //
      // Since this is normally done in the course of setting up a view
      // in the installer, hide the console window. Put a somewhat
      // generous limit on how long we are prepared to wait for reg.exe.
      // There is little we can do with a registry query that has been
      // stuck for this long, and we would like the rest of the installer
      // to remain usable in this case.
      //
      const {stdout} = await promisify (execFile) (
        "reg.exe", ["query", key, "/v", name],
        {windowsHide: true, timeout: 15_000});

      return parse_reg_query (stdout, name);
    }
    catch
    {
      // A missing key or value is reported by reg.exe as an unsuccessful
      // process exit, which execFile() turns into an exception.
      //
      // This is a fairly normal occurrence here since we are probing
      // locations that need not have anything in them. Treat the query
      // as yielding no value and let the caller try the next location.
      //
      // Note that this has the effect of suppressing other failures
      // involving reg.exe as well. Failing to discover Steam should
      // have no effect on whether we can install IW4x.
      //
      // @@ It would probably be useful to trace unexpected failures here
      //    if we start getting reports of Steam not being found on
      //    otherwise working Windows installations.
      //
      return null;
    }
  },

  directory: async (path) =>
  {
    try
    {
      // Use stat() which follows symbolic links. In particular, some of
      // the Steam locations we probe on Linux are normally links to the
      // actual data directory and we are quite happy to use them as such.
      //
      // There is no need to resolve the link and return its target to
      // the caller. As long as the path resolves to the directory we
      // need, it will serve just as well for accessing the data there.
      //
      return (await stat (path)).isDirectory ();
    }
    catch
    {
      // Presumably the directory doesn't exist (a dangling symbolic link
      // is another fairly plausible case here).
      //
      // If there is some other reason we couldn't examine the directory,
      // for example, insufficient permissions to get to it, then for
      // the purposes of this probe it is of no use to us either. Let
      // the search continue in the hope of finding another Steam
      // installation we can work with.
      //
      return false;
    }
  },
};
