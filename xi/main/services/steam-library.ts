import {
  mkdir,
  readdir,
  readFile,
  rm,
} from "node:fs/promises";

import {
  join,
  sep,
} from "node:path";

import {
  crc32,
} from "node:zlib";

import {
  node_atomic_ops,
  replace_file,
} from "../platform/atomic-file";

import {
  not_found,
} from "../platform/file-error";

import {
  parse_vdf,
  vdf_object,
} from "../platform/vdf";

import {
  clients,
  play_argument,
} from "./shortcuts";

import type {
  atomic_ops,
} from "../platform/atomic-file";

import type {
  steam_process,
} from "../platform/steam-process";

import type {
  client_id,
  client_info,
} from "./shortcuts";

import type {
  library_result,
  steam_library,
} from "../core/contract";

// IW4x in the Steam library, as non-Steam game entries.
//
// Steam keeps a list of these for every account that signed in on the
// machine (userdata/<account>/config/shortcuts.vdf), with the library's
// images next to it in config/grid/. We add an entry for each client to
// every list, like the launcher did, so that IW4x is there whichever
// account the user plays with.
//
// The catch is that Steam holds the lists in memory while it runs and
// writes them out when it exits, over whatever we wrote. So if there is
// something to change and Steam runs, we ask it to exit, change the lists,
// and start it again. We look at every list first, so that we only take
// Steam down when there is something to change, and again once it has
// exited, since it wrote them as it went. A Steam that started us we leave
// alone, since closing it would close us too and nothing would start it
// again.
//
// We change as little as we can. A new entry gets every field that Steam
// writes for one, and in an entry that's already there we only correct
// the fields that say what to start, so the user's settings (hidden, tags,
// and so on) stay. An entry with a client's name counts as ours, which is
// how we take over the launcher's entries.
//

// The library images of a client, and its icon, all PNG.
//
export interface client_art
{
  readonly icon:  Uint8Array;
  readonly wide:  Uint8Array;   // <id>.png, the capsule in the recent games.
  readonly cover: Uint8Array;   // <id>p.png, the portrait one.
  readonly hero:  Uint8Array;   // <id>_hero.png, the game page's banner.
  readonly logo:  Uint8Array;   // <id>_logo.png, the logo over the banner.
}

const art_names: readonly (readonly [Exclude<keyof client_art, "icon">,
                                     string])[] = [
  ["wide",  ".png"],
  ["cover", "p.png"],
  ["hero",  "_hero.png"],
  ["logo",  "_logo.png"],
];

export interface steam_library_io
{
  // The Xi that the entries start, one that survives an update.
  //
  readonly xi: string;

  // Where the clients' icons go, in Xi's data directory.
  //
  readonly icons: string;

  readonly art:              (c: client_id) => client_art;
  readonly find_steam_root:  () => Promise<string | null>;
  readonly process:          steam_process;
  readonly started_by_steam: boolean;
  readonly wait:             (ms: number) => Promise<void>;
  readonly ops?:             atomic_ops;
}

// How long we give Steam to exit, which usually takes a few seconds, and
// how often we look.
//
const exit_wait_ms = 30_000;
const exit_poll_ms = 250;

// Return the app id that Steam gives a non-Steam game entry: a CRC-32 over
// the quoted executable followed by the name, with the high bit set. The
// entry keeps it signed, and the images go by the unsigned one.
//
export function
app_id (exe: string, name: string): number
{
  return (crc32 (`"${exe}"${name}`) | 0x80000000) | 0;
}

// One list, as read: its document, unless it is one we leave alone, and
// the images of its entries that are there, so that a list whose entries
// and images are all in place doesn't take Steam down for nothing.
//
interface list
{
  readonly path:   string;
  readonly grid:   string;
  readonly doc:    vdf_object | null;
  readonly images: ReadonlyMap<string, Buffer>;
}

// What a change of one list does: the list's new bytes, if they changed,
// the images to write, and the images to remove.
//
interface change
{
  readonly path:   string;
  readonly bytes:  Uint8Array | null;
  readonly write:  readonly (readonly [string, Uint8Array])[];
  readonly remove: readonly string[];
}

export class file_steam_library implements steam_library
{
  readonly #io: steam_library_io;

  constructor (io: steam_library_io)
  {
    this.#io = io;
  }

  async add (root: string): Promise<library_result>
  {
    // Write the icons the entries point to first: they live outside the
    // lists, in our own directory, and Steam can do without them.
    //
    await mkdir (this.#io.icons, {recursive: true});

    for (const c of clients)
    {
      await replace_file (this.#icon (c),
                          this.#io.art (c.id).icon,
                          this.#ops (),
                          0o644);
    }

    return this.#change ((l) => this.#add (l, root));
  }

  remove (): Promise<library_result>
  {
    return this.#change ((l) => this.#remove (l));
  }

  async missing (): Promise<boolean>
  {
    const steam = await this.#io.find_steam_root ();

    if (steam === null)
      return false;

    for (const l of await read_lists (steam))
    {
      if (l.doc === null)
        continue;

      const items = entries_of (l.doc);

      if (clients.some ((c) => !items.some ((o) => o.string ("AppName") ===
                                                   c.name)))
        return true;
    }

    return false;
  }

  // Work out the change of every list, and if there is one, carry it out,
  // with Steam down for it unless it started us.
  //
  async #change (f: (l: list) => change): Promise<library_result>
  {
    const steam = await this.#io.find_steam_root ();

    if (steam === null)
      return {kind: "done"};

    const pending = (await read_lists (steam)).map (f).filter (changes);

    if (pending.length === 0)
      return {kind: "done"};

    // Take Steam down, and read the lists again once it's gone, since it
    // wrote them on its way out.
    //
    const p      = this.#io.process;
    const closed = !this.#io.started_by_steam && await p.running ();

    if (closed)
    {
      await p.shutdown (steam);

      if (!(await this.#exited ()))
        return {kind: "steam_running"};
    }

    for (const c of (await read_lists (steam)).map (f).filter (changes))
      await this.#apply (c);

    if (closed)
      await p.start (steam);

    return {kind: "done"};
  }

  async #exited (): Promise<boolean>
  {
    for (let t = 0; t < exit_wait_ms; t += exit_poll_ms)
    {
      if (!(await this.#io.process.running ()))
        return true;

      await this.#io.wait (exit_poll_ms);
    }

    return !(await this.#io.process.running ());
  }

  async #apply (c: change): Promise<void>
  {
    for (const [path, data] of c.write)
    {
      await mkdir (join (path, ".."), {recursive: true});
      await replace_file (path, data, this.#ops (), 0o644);
    }

    for (const path of c.remove)
      await rm (path, {force: true});

    if (c.bytes !== null)
    {
      await mkdir (join (c.path, ".."), {recursive: true});
      await replace_file (c.path, c.bytes, this.#ops (), null);
    }
  }

  // Add the clients' entries to the list, correcting ours, and remove the
  // launcher's entries from before the clients were renamed.
  //
  #add (l: list, root: string): change
  {
    if (l.doc === null)
      return no_change (l);

    const doc     = l.doc;
    const before  = Buffer.from (doc.serialize ());
    const items   = entries_of (doc);
    const legacy  = clients.map ((c) => c.legacy);
    const gone    = items.filter ((o) => legacy.includes (o.string ("AppName")
                                                           ?? ""));
    const kept    = items.filter ((o) => !gone.includes (o));
    const exe     = `"${this.#io.xi}"`;
    const dir     = root.endsWith (sep) ? root : root + sep;
    const write: [string, Uint8Array][] = [];

    for (const c of clients)
    {
      const fields: readonly (readonly [string, string])[] = [
        ["Exe",           exe],
        ["StartDir",      dir],
        ["icon",          this.#icon (c)],
        ["LaunchOptions", `${play_argument} ${c.id}`],
      ];

      let o = kept.find ((e) => e.string ("AppName") === c.name);

      if (o === undefined)
      {
        o = new_entry (app_id (this.#io.xi, c.name), c.name);
        kept.push (o);
      }

      for (const [k, v] of fields)
        o.set (k, v);

      // Keep the entry's app id, even if the executable changed, so that
      // its images stay where they are.
      //
      const id  = (o.number ("appid") ?? app_id (this.#io.xi, c.name)) >>> 0;
      const art = this.#io.art (c.id);

      for (const [k, suffix] of art_names)
        write.push ([join (l.grid, `${String (id)}${suffix}`), art[k]]);
    }

    set_entries (doc, kept);

    const after = Buffer.from (doc.serialize ());

    return {
      path:   l.path,
      bytes:  after.equals (before) ? null : after,
      write:  write.filter (([p, d]) => !same_file (l, p, d)),
      remove: images_of (l, gone),
    };
  }

  // Remove our entries: those with a client's name and its launch options,
  // since one the user made under the same name is theirs.
  //
  #remove (l: list): change
  {
    if (l.doc === null)
      return no_change (l);

    const items = entries_of (l.doc);
    const ours  = items.filter ((o) => clients.some (
      (c) => o.string ("AppName") === c.name &&
             o.string ("LaunchOptions") === `${play_argument} ${c.id}`));

    if (ours.length === 0)
      return no_change (l);

    set_entries (l.doc, items.filter ((o) => !ours.includes (o)));

    return {
      path:   l.path,
      bytes:  l.doc.serialize (),
      write:  [],
      remove: images_of (l, ours),
    };
  }

  #icon (c: client_info): string
  {
    return join (this.#io.icons, `${c.id}.png`);
  }

  #ops (): atomic_ops
  {
    return this.#io.ops ?? node_atomic_ops;
  }
}

function
same_file (l: list, path: string, data: Uint8Array): boolean
{
  return l.images.get (path)?.equals (data) ?? false;
}

function
changes (c: change): boolean
{
  return c.bytes !== null || c.write.length !== 0 || c.remove.length !== 0;
}

function
no_change (l: list): change
{
  return {path: l.path, bytes: null, write: [], remove: []};
}

// Return the paths of the entries' images in the list's grid.
//
function
images_of (l: list, os: readonly vdf_object[]): string[]
{
  return os.flatMap ((o) =>
  {
    const id = o.number ("appid");

    return id === null
      ? []
      : art_names.map (([, s]) => join (l.grid, `${String (id >>> 0)}${s}`));
  });
}

// Return the list's entries, in order. A list with something else than an
// entry in it is one that read_lists() leaves alone.
//
function
entries_of (doc: vdf_object): vdf_object[]
{
  const list = doc.object ("shortcuts");

  if (list === null)
    return [];

  return list.keys ().flatMap ((k) =>
  {
    const o = list.object (k);
    return o === null ? [] : [o];
  });
}

// Set the list's entries, numbered from 0 the way Steam numbers them.
//
function
set_entries (doc: vdf_object, os: readonly vdf_object[]): void
{
  let list = doc.object ("shortcuts");

  if (list === null)
  {
    list = new vdf_object ();
    doc.set ("shortcuts", list);
  }

  for (const k of list.keys ())
    list.remove (k);

  os.forEach ((o, i) => {list.set (String (i), o);});
}

// Return an entry with every field that Steam writes for a new one.
//
function
new_entry (id: number, name: string): vdf_object
{
  const o = new vdf_object ();

  o.set ("appid", id);
  o.set ("AppName", name);
  o.set ("Exe", "");
  o.set ("StartDir", "");
  o.set ("icon", "");
  o.set ("ShortcutPath", "");
  o.set ("LaunchOptions", "");
  o.set ("IsHidden", 0);
  o.set ("AllowDesktopConfig", 1);
  o.set ("AllowOverlay", 1);
  o.set ("OpenVR", 0);
  o.set ("Devkit", 0);
  o.set ("DevkitGameID", "");
  o.set ("DevkitOverrideAppID", 0);
  o.set ("LastPlayTime", 0);
  o.set ("FlatpakAppID", "");
  o.set ("sortas", "");
  o.set ("tags", new vdf_object ());

  return o;
}

// Return the list of every account that signed in to the Steam in root,
// even if the account has no list yet. The accounts' directories are named
// after their numeric ids, and 0 isn't an account.
//
async function
read_lists (steam: string): Promise<list[]>
{
  const userdata = join (steam, "userdata");
  let ns: string[];

  try
  {
    ns = await readdir (userdata);
  }
  catch (e)
  {
    if (not_found (e))
      return [];

    throw e;
  }

  const r: list[] = [];

  for (const n of ns.filter ((n) => /^[0-9]+$/.test (n) && n !== "0").sort ())
  {
    const config = join (userdata, n, "config");
    const path   = join (config, "shortcuts.vdf");
    const grid   = join (config, "grid");
    const b      = await read_or_null (path);
    const doc    = b === null ? new vdf_object () : understood (b);

    // Note the images that are there, for same_file().
    //
    const images = new Map<string, Buffer> ();

    if (doc !== null)
    {
      const l: list = {path, grid, doc, images};

      for (const p of images_of (l, entries_of (doc)))
      {
        const d = await read_or_null (p);

        if (d !== null)
          images.set (p, d);
      }
    }

    r.push ({path, grid, doc, images});
  }

  return r;
}

// Return the list's document, null if it has something we don't understand:
// it doesn't parse, it doesn't serialize back to the same bytes, and its
// shortcuts aren't all entries (objects).
//
function
understood (b: Buffer): vdf_object | null
{
  let doc: vdf_object;

  try
  {
    doc = parse_vdf (b);
  }
  catch
  {
    return null;
  }

  if (!Buffer.from (doc.serialize ()).equals (b))
    return null;

  if (doc.get ("shortcuts") === undefined)
    return doc;

  const list = doc.object ("shortcuts");

  return list !== null && list.keys ().every ((k) => list.object (k) !== null)
    ? doc
    : null;
}

async function
read_or_null (path: string): Promise<Buffer | null>
{
  try
  {
    return await readFile (path);
  }
  catch (e)
  {
    if (not_found (e))
      return null;

    throw e;
  }
}
