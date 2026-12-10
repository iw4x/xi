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
  not_found,
} from "../platform/file-error";

import type {
  atomic_ops,
} from "../platform/atomic-file";

import type {
  desktop_shortcuts,
  shortcut_places,
} from "../core/contract";

// The desktop and menu shortcuts that start IW4x.
//
// There are two, one for each client, like the launcher had: IW4x, which
// plays on dedicated servers, and IW4x (mm), the matchmaking one. Both
// start Xi with the client to play, and Xi then updates IW4x before it
// starts it.
//
// We put them where the launcher put its shortcuts, under the same names,
// so that ours replace the launcher's, which would otherwise sit next to
// ours and keep starting the launcher. The launcher also left shortcuts
// under the names from before the clients were renamed, and we remove those
// where we write ours.
//

export type client_id = "iw4x" | "iw4x-mm";

export interface client_info
{
  readonly id:         client_id;
  readonly name:       string;
  readonly about:      string;
  readonly executable: string;   // In the installation's root.
  readonly entry:      string;   // The desktop entry's name on Linux.
  readonly legacy:     string;   // Windows' name before the renaming.
}

// The words are the launcher's.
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

// A Windows shortcut, with the fields of Electron's shell.writeShortcutLink(),
// which the composition root passes on.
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

// What the shortcuts need from the system, which the composition root
// gives (it alone sees Electron) and the tests fake.
//
export interface shortcuts_io
{
  readonly platform: "win32" | "linux";

  // The Xi that the shortcuts start, one that survives an update.
  //
  readonly xi: string;

  readonly desktop: string;

  // The Start menu's programs on Windows, and the applications directory
  // on Linux.
  //
  readonly menu: string;

  // Where the clients' icons go on Linux, in Xi's data directory.
  //
  readonly icons: string;

  readonly icon:       (c: client_id) => Uint8Array;
  readonly write_link: (file: string, l: windows_link) => Promise<void>;

  // Mark a desktop entry on the desktop as trusted. A failure is fine:
  // without GNOME's GVfs there is nothing to mark.
  //
  readonly trust: (file: string) => Promise<void>;

  readonly ops?: atomic_ops;
}

type place = "desktop" | "menu";

const places: readonly place[] = ["desktop", "menu"];

// Escape a desktop entry key's string value, as the Desktop Entry
// Specification has it. A leading space needs its escape too, since the
// parser trims it otherwise.
//
export function
escape_value (s: string): string
{
  return s
    .replace (/\\/g, "\\\\")
    .replace (/\n/g, "\\n")
    .replace (/\t/g, "\\t")
    .replace (/\r/g, "\\r")
    .replace (/^ /, "\\s");
}

// Quote an argument for the Exec key. Inside the quotes, ", `, $ and \
// take a backslash, and a literal % is doubled. Note that the key's value
// is then escaped as a whole (see escape_value()), which doubles that
// backslash.
//
export function
quote_argument (s: string): string
{
  return `"${s.replace (/["`$\\]/g, "\\$&").replace (/%/g, "%%")}"`;
}

export class file_shortcuts implements desktop_shortcuts
{
  readonly #io: shortcuts_io;

  // Note that the paths are joined the native way: the shortcuts are only
  // ever made on the platform they are for.
  //
  constructor (io: shortcuts_io)
  {
    this.#io = io;
  }

  async make (root: string, p: shortcut_places): Promise<void>
  {
    for (const pl of chosen (p))
    {
      await mkdir (this.#directory (pl), {recursive: true});

      for (const c of clients)
      {
        if (this.#io.platform === "win32")
        {
          await this.#write_link (root, c, pl);
          await rm (this.#link (pl, c.legacy), {force: true});
        }
        else
          await this.#write_entry (root, c, pl);
      }
    }
  }

  async remove (p: shortcut_places): Promise<void>
  {
    for (const pl of chosen (p))
    {
      for (const c of clients)
        await rm (this.#file (c, pl), {force: true});

      // The Start menu's folder is ours, and goes when it is empty.
      //
      if (this.#io.platform === "win32" && pl === "menu")
      {
        try
        {
          await rmdir (this.#directory (pl));
        }
        catch
        {
          // Not empty, and not there, are both fine.
        }
      }
    }
  }

  async missing (p: shortcut_places): Promise<boolean>
  {
    for (const pl of chosen (p))
    {
      for (const c of clients)
      {
        if (!(await exists (this.#file (c, pl))))
          return true;
      }
    }

    return false;
  }

  // Return the directory of the place's shortcuts. On Windows, the Start
  // menu's are in a folder of their own.
  //
  #directory (pl: place): string
  {
    if (pl === "desktop")
      return this.#io.desktop;

    return this.#io.platform === "win32"
      ? join (this.#io.menu, "IW4x")
      : this.#io.menu;
  }

  // Return the client's shortcut file in the place.
  //
  #file (c: client_info, pl: place): string
  {
    return this.#io.platform === "win32"
      ? this.#link (pl, c.name)
      : join (this.#directory (pl), `${c.entry}.desktop`);
  }

  // Return the Windows shortcut of the name in the place. The launcher's
  // desktop entries on Linux kept their file names when the clients were
  // renamed, so only Windows has legacy names.
  //
  #link (pl: place, name: string): string
  {
    return join (this.#directory (pl), `${name}.lnk`);
  }

  async #write_link (root: string, c: client_info, pl: place): Promise<void>
  {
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

    await mkdir (this.#io.icons, {recursive: true});
    await replace_file (icon, this.#io.icon (c.id), ops, 0o644);

    const exec = [this.#io.xi, play_argument, c.id]
      .map (quote_argument)
      .join (" ");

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

    // The entry on the desktop is only there for the user to start, so it
    // has to be executable, which the menu's doesn't need.
    //
    const file = this.#file (c, pl);

    await replace_file (file, entry, ops, pl === "desktop" ? 0o755 : 0o644);

    if (pl === "desktop")
      await this.#io.trust (file);
  }
}

function
chosen (p: shortcut_places): place[]
{
  return places.filter ((pl) => p[pl]);
}

async function
exists (path: string): Promise<boolean>
{
  try
  {
    await stat (path);
    return true;
  }
  catch (e)
  {
    if (not_found (e))
      return false;

    throw e;
  }
}
