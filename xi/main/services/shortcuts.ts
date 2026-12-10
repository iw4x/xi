import {
  mkdir,
  rm,
  rmdir,
  stat,
} from "node:fs/promises";

import {
  join,
} from "node:path";

import {
  node_atomic_ops,
  replace_file,
} from "../platform/atomic-file";

import {
  escape_value,
  quote_argument,
} from "../platform/desktop-entry";

import {
  not_found,
} from "../platform/file-error";

import type {
  atomic_ops,
} from "../platform/atomic-file";

import type {
  desktop_shortcuts,
  shortcut_places,
} from "../core/contract";

// The desktop and menu shortcuts for starting IW4x.
//
// We have two shortcuts per place, corresponding to the two clients that
// the user can play. Both start Xi with an argument identifying the client,
// which gives Xi a chance to update the installation before starting the
// game. In particular, the user should be able to continue using the same
// shortcut for as long as the installation exists.
//
// There is a bit of history behind the names and locations of these
// shortcuts. We want an installation made with Xi to take over the
// shortcuts made by the launcher so that the user can continue starting
// the game the way they did before. This means retaining some names that
// we would probably have chosen differently had we been starting from
// scratch.
//
// The Windows shortcuts from before the clients were renamed require some
// extra attention since they may still be present on the user's machine.
// See make() for how we deal with those.
//
export type client_id = "iw4x" | "iw4x-mm";

export interface client_info
{
  readonly id:         client_id;
  readonly name:       string;
  readonly about:      string;
  readonly executable: string;   // Relative to the installation's root.
  readonly entry:      string;   // The desktop entry's file name stem.
  readonly legacy:     string;   // Windows' name before the renaming.
}

// Keep the descriptions used by the launcher.
//
// Note that the Linux desktop entry names still refer to the architectures
// the clients originally corresponded to. These names are part of how the
// desktop environment identifies the applications and were retained by the
// launcher when the clients were renamed.
//
export const clients: readonly client_info[] = [
  {
    id:         "iw4x",
    name:       "IW4x",
    about:      "IW4x is built around community-hosted dedicated servers. " +
                "Each server can have its own rules and mods.",
    executable: "iw4x.exe",
    entry:      "iw4x-x86",
    legacy:     "IW4x (x86)",
  },
  {
    id:         "iw4x-mm",
    name:       "IW4x (mm)",
    about:      "IW4x (mm) is built around matchmaking, with friends and " +
                "parties available directly in the client.",
    executable: "iw4x (mm).exe",
    entry:      "iw4x-x64",
    legacy:     "IW4x (x64)",
  },
];

export const play_argument = "--play";

// The description of a Windows shortcut in the form expected by Electron's
// shell.writeShortcutLink(). The actual writing of the shortcut is done for
// us by the composition root.
//
export interface windows_link
{
  readonly target:      string;
  readonly args:        string;
  readonly cwd:         string;
  readonly description: string;
  readonly icon:        string;
  readonly icon_index:  number;
}

// The system-specific parts of managing shortcuts. The composition root
// supplies these since it has access to Electron and can determine the
// locations appropriate for the current user.
//
// Having these supplied from the outside means that we can exercise the
// shortcut management code in tests without touching the desktop of the
// user running them.
//
export interface shortcuts_io
{
  readonly platform: "win32" | "linux";

  // The path to Xi that can be recorded in a shortcut and remain valid
  // across updates. In particular, this should be independent of the
  // directory from which the current version of Xi happens to be running.
  //
  readonly xi: string;

  readonly desktop: string;

  // The user's Start menu programs directory on Windows and the
  // corresponding applications directory on Linux.
  //
  readonly menu: string;

  // The directory in Xi's data directory where we keep the images
  // referenced by the Linux desktop entries.
  //
  readonly icons: string;

  readonly icon:       (c: client_id) => Uint8Array;
  readonly write_link: (file: string, l: windows_link) => Promise<void>;

  // Mark an entry placed on the desktop as trusted, to the extent that
  // the desktop environment supports this.
  //
  // The implementation should treat this as a best-effort operation since
  // there may be no service through which to record the trust (for example,
  // when running outside a GNOME session with GVfs).
  //
  readonly trust: (file: string) => Promise<void>;

  readonly ops?: atomic_ops;
}

type place = "desktop" | "menu";

const places: readonly place[] = ["desktop", "menu"];

export class file_shortcuts implements desktop_shortcuts
{
  readonly #io: shortcuts_io;

  constructor (io: shortcuts_io)
  {
    // Note that we use the native path operations throughout this
    // implementation. The paths supplied by the composition root belong to
    // the filesystem on which we are running and the shortcuts are always
    // made for that system.
    //
    this.#io = io;
  }

  async make (root: string, p: shortcut_places): Promise<void>
  {
    // We make the shortcuts only in the places specified by the caller.
    // A place that is absent from this choice is left alone. In particular,
    // making the menu shortcuts should have no effect on any shortcuts
    // that the user already has on the desktop.
    //
    // Note that this function can be called for an existing installation
    // where some (possibly all) of the shortcuts are already present. We
    // go through the same motions in this case since writing a shortcut
    // afresh is inexpensive and will bring its contents up to date.
    //
    for (const pl of chosen (p))
    {
      // We may have to create the directory itself. This will normally be
      // the IW4x folder in the Windows Start menu, though there is nothing
      // requiring the other directories to exist by the time we get here
      // either.
      //
      await mkdir (this.#directory (pl), {recursive: true});

      for (const c of clients)
      {
        if (this.#io.platform === "win32")
        {
          // The shortcut under the current name takes the place of the
          // launcher's shortcut, should there be one.
          //
          // Do this before removing the shortcut under the old name so
          // that a failure to write the new one leaves the user with the
          // old one (assuming they had one to begin with).
          //
          await this.#write_link (root, c, pl);

          // The launcher used to create shortcuts with the architecture
          // in the name. A user who has had the game installed for some
          // time may still have these, possibly in addition to the ones
          // under the current names.
          //
          // At this point we have written the replacement so there is
          // little sense in keeping the old shortcut around, especially
          // since it may still start the launcher.
          //
          // The old shortcut's absence is the expected case for a clean
          // installation.
          //
          await rm (this.#link (pl, c.legacy), {force: true});
        }
        else
        {
          // On Linux the launcher kept the desktop entry file names when
          // the clients were renamed. Writing an entry under that same
          // name is sufficient to take over the old one.
          //
          await this.#write_entry (root, c, pl);
        }
      }

      // Note that the operation as a whole is not atomic. If something
      // fails after we have written the first shortcut, that shortcut
      // remains in place. Calling make() again will go over the same
      // ground and finish making the set.
      //
    }
  }

  async remove (p: shortcut_places): Promise<void>
  {
    // The caller tells us which places to remove the shortcuts from. As
    // with make(), we leave the other places alone.
    //
    // We know the names under which we installed the shortcuts and can
    // remove them without having to examine the rest of the directory.
    // In particular, the desktop and the applications directory belong to
    // the user and may contain any number of unrelated shortcuts.
    //
    for (const pl of chosen (p))
    {
      // It is quite conceivable that the user has already removed one
      // or both shortcuts by hand. We treat this as having accomplished
      // that part of the removal and carry on.
      //
      for (const c of clients)
        await rm (this.#file (c, pl), {force: true});

      // There is one directory that we can reasonably attempt to remove,
      // namely the IW4x folder that we create in the Windows Start menu.
      //
      // Use rmdir() here so that the directory must be empty at the time
      // it is removed. The user may have put something else there in the
      // meantime (a shortcut for a particular mod, for example), in which
      // case we want to leave the folder with its remaining contents.
      //
      if (this.#io.platform === "win32" && pl === "menu")
      {
        try
        {
          await rmdir (this.#directory (pl));
        }
        catch
        {
          // Having an empty folder left in the Start menu is of little
          // consequence to the removal of the installation. By the time
          // we get here the shortcuts themselves have been removed.
          //
          // @@ Perhaps only ignore ENOENT and ENOTEMPTY here? Currently
          //    we consider the removal of the folder optional regardless
          //    of why it failed.
          //
        }
      }
    }

    // Note that we leave the Linux icons in place. They are shared by the
    // entries on the desktop and in the menu, and we may have just removed
    // the entries from one of these places.
    //
    // @@ We could remove the icons once neither place has any entries
    //    left, though presumably they are of little concern given their
    //    size and the fact that they reside in Xi's data directory.
    //
  }

  async missing (p: shortcut_places): Promise<boolean>
  {
    // What we are trying to establish here is whether the installation
    // needs another pass of make() for the places in question.
    //
    // We expect a shortcut for each client in each of the requested
    // places. Finding even one missing shortcut is sufficient to answer
    // the question since make() will go over the entire requested set
    // when asked to restore it.
    //
    for (const pl of chosen (p))
    {
      for (const c of clients)
      {
        // Bail out as soon as we find something missing. There is no
        // useful information for the caller in knowing how many of the
        // remaining shortcuts are missing.
        //
        if (!(await exists (this.#file (c, pl))))
          return true;
      }
    }

    // Note that we only establish the presence of the filesystem objects
    // here. For example, a shortcut left over from the launcher will pass
    // this check if it happens to have the expected name.
    //
    // @@ We may eventually want to establish that the shortcuts actually
    //    start Xi. On Linux this would entail reading the desktop entries
    //    and on Windows we would need the means to inspect a shell link.
    //
    // An empty choice naturally gets us here as well since there is
    // nothing expected to exist in that case.
    //
    return false;
  }

  // Return the directory in which we keep the shortcuts for this place.
  //
  #directory (pl: place): string
  {
    // The desktop shortcuts go directly on the user's desktop on both
    // platforms.
    //
    if (pl === "desktop")
      return this.#io.desktop;

    // On Windows we group the two clients under IW4x in the Start menu,
    // as the launcher did. The Linux entries go directly into the
    // applications directory from which the desktop environment picks
    // them up.
    //
    // Note that the grouping of an application in the Linux menu is
    // normally determined from its desktop entry (see Categories below).
    //
    return this.#io.platform === "win32"
      ? join (this.#io.menu, "IW4x")
      : this.#io.menu;
  }

  // Return the path under which we install the client's shortcut.
  //
  #file (c: client_info, pl: place): string
  {
    // Keep the derivation of the file name in one place since the code
    // that subsequently looks for the shortcut (and possibly removes it)
    // must arrive at exactly the same path as the code that writes it.
    //
    // Note that on Windows the visible name of the shortcut comes from
    // its file name. On Linux we specify the visible name in the contents
    // of the desktop entry and can retain the historical file name without
    // exposing it to the user in the application menu.
    //
    return this.#io.platform === "win32"
      ? this.#link (pl, c.name)
      : join (this.#directory (pl), `${c.entry}.desktop`);
  }

  // Return the path of a Windows shortcut given its name. We need this
  // separately from #file() to locate the shortcuts under the names used
  // before the clients were renamed.
  //
  #link (pl: place, name: string): string
  {
    // The old shortcuts reside in the same directories as the current
    // ones. Their location can be derived in the usual way, with the
    // supplied name substituted for the current one.
    //
    return join (this.#directory (pl), `${name}.lnk`);
  }

  async #write_link (root: string, c: client_info, pl: place): Promise<void>
  {
    // The program being started by the shortcut is Xi. The client we
    // eventually want to play is conveyed in its arguments so that Xi can
    // go through the usual procedure for starting that client, including
    // checking whether the installation needs updating.
    //
    // Note that writeShortcutLink() takes the target path and the command
    // line arguments separately. The arguments we supply here are fixed
    // words without any characters that would require Windows command
    // line quoting.
    //
    // The working directory recorded in the shortcut is the game's
    // installation directory.
    //
    // We can still use the icon embedded in the client's executable even
    // though it is a different executable that the shortcut starts.
    // This allows the shortcut to retain the client's appearance in the
    // Windows shell.
    //
    await this.#io.write_link (this.#file (c, pl), {
      target:      this.#io.xi,
      args:        `${play_argument} ${c.id}`,
      cwd:         root,
      description: c.about,
      icon:        join (root, c.executable),
      icon_index:  0,
    });
  }

  async #write_entry (root: string, c: client_info, pl: place): Promise<void>
  {
    const ops  = this.#io.ops ?? node_atomic_ops;
    const icon = join (this.#io.icons, `${c.id}.png`);

    // On Windows the shell can get the icon directly from the client's
    // executable. For the Linux desktop entry we supply the icon in a
    // form that the desktop environment can read directly.
    //
    // The image comes from Xi and is placed in its data directory under
    // a name derived from the client's id. This gives us a stable path
    // that we can use in both desktop entries for the same client.
    //
    await mkdir (this.#io.icons, {recursive: true});

    // Note that we may have already written this icon when making the
    // entry for the other place. We write it again here since the entry
    // we are about to make should have a corresponding icon regardless
    // of what may have been done previously.
    //
    // We use replace_file() since there may be an existing desktop entry
    // referring to the icon at the time we replace it. A reader should
    // see a complete image throughout the replacement.
    //
    // @@ Perhaps arrange to write the icon once per client in make()?
    //    For the moment keeping it here makes writing an individual
    //    desktop entry self-contained and the extra write is cheap.
    //
    await replace_file (icon, this.#io.icon (c.id), ops, 0o644);

    // The Exec key warrants some explanation. Its value is a command line
    // in the sense defined by the Desktop Entry Specification, which has
    // its own rules for quoting arguments.
    //
    // In particular, the path to Xi may contain spaces (think of an
    // AppImage installed somewhere under the user's home directory). We
    // need the desktop environment to recognize the entire path as the
    // executable to start, followed by the two arguments we supply.
    //
    // We quote each argument separately and then put the command line
    // together. There is another level of escaping that applies to the
    // resulting string when it is written as the value of the Exec key
    // (see escape_value() below).
    //
    const exec = [this.#io.xi, play_argument, c.id]
      .map (quote_argument)
      .join (" ");

    // Now put together the desktop entry itself.
    //
    // Note that we use absolute paths supplied by the caller for both
    // the program being started and its working directory. The desktop
    // environment should be able to start the application independently
    // of the directory from which it was invoked.
    //
    // The Icon value refers to the image we have just written. Since
    // this is an absolute path to an image, the desktop environment
    // doesn't need to find the icon through its icon theme.
    //
    // Escape the string values at the point where they become part of
    // the desktop entry. In the case of Exec this preserves the command
    // line quoting through the desktop entry's initial decoding so that
    // it is still there when the command line itself is interpreted.
    //
    // We expect to run as a graphical application, hence Terminal=false.
    // The Categories value allows the desktop environment to put the
    // application under games where it presents a categorized menu.
    //
    const entry = [
      "[Desktop Entry]",
      "Type=Application",
      "Version=1.5",
      `Name=${escape_value (c.name)}`,
      `Comment=${escape_value (c.about)}`,
      `Exec=${escape_value (exec)}`,
      `Path=${escape_value (root)}`,
      `Icon=${escape_value (icon)}`,
      "Terminal=false",
      "Categories=Game;ActionGame;",
      "",
    ].join ("\n");

    // There is a distinction between how an entry placed on the desktop
    // is used and how one in the applications directory is used.
    //
    // In the former case the user is opening a file from the desktop
    // and the desktop environment may require the file to be executable
    // before it will treat it as something that can start a program.
    // An entry in the applications directory is discovered and read as
    // an application description, for which read permission suffices.
    //
    const file = this.#file (c, pl);

    // There may be a desktop environment looking at the old entry as we
    // are writing the new one (for example, as part of refreshing the
    // application menu). Use replace_file() so that the contents become
    // visible at the final path in their entirety.
    //
    await replace_file (file, entry, ops, pl === "desktop" ? 0o755 : 0o644);

    // Some desktop environments require a further indication that the
    // user trusts a desktop entry before they will start the program
    // referred to by it.
    //
    // Do this after the replacement since the trust may be associated
    // with the newly written file. There is little point in marking the
    // previous entry as trusted just before replacing it.
    //
    // Note that this is expected to be a best-effort operation on the
    // part of the implementation of trust(). There may be no means of
    // recording the trust in the current desktop environment, in which
    // case the user may have to authorize the shortcut by hand.
    //
    if (pl === "desktop")
      await this.#io.trust (file);
  }
}

function
chosen (p: shortcut_places): place[]
{
  // Use the same interpretation of the places throughout the
  // implementation. Each operation acts on the places whose flags are
  // set, in the order in which they appear in places.
  //
  // In particular, a choice with neither flag set results in no
  // filesystem operations.
  //
  return places.filter ((pl) => p[pl]);
}

async function
exists (path: string): Promise<boolean>
{
  try
  {
    // We only need to establish that there is something accessible at
    // this path. Note that stat() follows symbolic links, which seems
    // reasonable here since the shortcut needs its target to exist for
    // it to be usable.
    //
    // @@ We could check that the result describes a regular file. For
    //    now a directory with the expected name will pass this check
    //    as well.
    //
    await stat (path);
    return true;
  }
  catch (e)
  {
    // A missing file is a perfectly normal answer to this question
    // (consider a user who has removed a shortcut from their desktop).
    //
    if (not_found (e))
      return false;

    // For any other failure we haven't established whether the file
    // exists. For example, we may have been denied access to the
    // directory containing it.
    //
    // Let the caller deal with the failure since attempting to restore
    // the shortcut on the assumption that it is missing will presumably
    // run into the same problem.
    //
    throw e;
  }
}
