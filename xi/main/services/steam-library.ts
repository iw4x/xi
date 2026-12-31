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
  flatpak_access,
} from "../platform/flatpak";

import type {
  steam_process,
} from "../platform/steam-process";

import type {
  steam_root,
} from "../platform/steam-root";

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
// Steam keeps a separate list of these entries for each account that has
// signed in on this machine (userdata/<account>/config/shortcuts.vdf).
// The artwork associated with the entries is kept in the grid/
// subdirectory of the same configuration directory.
//
// We arrange for each IW4x client to appear in every such list, as did
// the launcher. The user may, for example, have signed into Steam with
// one account to install the game and normally use another account to
// play it. As far as this code is concerned, the installation belongs
// to the machine.
//
// There is a complication here in that Steam keeps the list in memory
// and writes it back to disk as part of its shutdown. Any changes we
// make to the file in the meantime may well be overwritten by Steam.
//
// So the arrangement is to first figure out whether we have anything
// to change and, if so, shut down Steam, read the lists afresh, make
// the changes, and start Steam again. There is an exception to this
// if Steam is what started us (see #change() for details).
//
// As far as modifying an existing list is concerned, we try to leave
// everything that belongs to the user alone. In particular, an entry
// may have been in the library for quite some time, possibly since
// before Xi existed. We take over such entries by their names and
// arrange for them to start the corresponding client through Xi,
// retaining the rest of the entry.
//

// The artwork that we ship for a client. The icon is referenced by
// its path in the entry itself. The rest of the artwork is discovered
// by Steam based on the entry's application id. All the images are
// PNGs.
//
export interface client_art
{
  readonly icon:  Uint8Array;
  readonly wide:  Uint8Array;   // <id>.png, the capsule in recent games.
  readonly cover: Uint8Array;   // <id>p.png, the portrait one.
  readonly hero:  Uint8Array;   // <id>_hero.png, the game page's banner.
  readonly logo:  Uint8Array;   // <id>_logo.png, the logo over the banner.
}

// The correspondence between the artwork we ship and the file names
// Steam looks for in grid/. Keep this in one place since we need to
// agree on these names when removing an entry's artwork as well.
//
const art_names: readonly (readonly [Exclude<keyof client_art, "icon">,
                                     string])[] = [
  ["wide",  ".png"],
  ["cover", "p.png"],
  ["hero",  "_hero.png"],
  ["logo",  "_logo.png"],
];

export interface steam_library_io
{
  // The path to Xi that we put into the entries. Note that this needs
  // to remain valid across an update of Xi itself (the path to the
  // executable of the currently running version may not).
  //
  readonly xi: string;

  // The directory in Xi's data directory where we keep the icons. All
  // the accounts' entries can refer to the same files here.
  //
  readonly icons: string;

  readonly art:              (c: client_id) => client_art;
  readonly find_steam_root:  () => Promise<steam_root | null>;
  readonly process:          steam_process;
  readonly started_by_steam: boolean;
  readonly wait:             (ms: number) => Promise<void>;
  readonly ops?:             atomic_ops;
  readonly flatpak:          flatpak_access;
  readonly access:           readonly string[];
}

const flatpak_launch = "APPIMAGE_EXTRACT_AND_RUN=1 %command%";

function
launch_options_of (c: client_info, kind: steam_root["kind"]): string
{
  const play = `${play_argument} ${c.id}`;

  // Running an AppImage normally involves mounting its filesystem using
  // FUSE, which we cannot necessarily do from within Steam's Flatpak
  // sandbox. Fortunately, the AppImage runtime has provisions for this
  // and can extract the filesystem to a temporary directory and run the
  // application from there.
  //
  // Note that the environment variable has to precede the command itself
  // (which Steam substitutes for %command%), with our arguments following
  // it.
  //
  return kind === "flatpak" ? `${flatpak_launch} ${play}` : play;
}

function
launched_by_us (o: vdf_object, c: client_info): boolean
{
  const l = o.string ("LaunchOptions");

  // We use the launch options to recognize a shortcut that we have
  // previously created for this client. Account for both forms since the
  // user may have switched between the native and Flatpak installations
  // of Steam since the shortcut was created.
  //
  // @@ For now we require an exact match. If the user has subsequently
  //    added some arguments, we will no longer recognize
  //    the shortcut as ours.
  //
  return l === launch_options_of (c, "native") ||
         l === launch_options_of (c, "flatpak");
}

// Steam may take a little time to exit after having been asked to do
// so. Give it up to about half a minute, checking every quarter of a
// second so that in the usual case we can get on with the operation
// as soon as it exits.
//
const exit_wait_ms = 30_000;
const exit_poll_ms = 250;

// Return the application id Steam would assign to a new non-Steam
// game entry for this executable and name.
//
export function
app_id (exe: string, name: string): number
{
  // Note that it is the quoted form of the executable path (as it
  // would appear in the Exe field) that goes into the checksum.
  // The name follows it immediately, without any separator.
  //
  // Steam sets the high bit of the resulting CRC-32 for a non-Steam
  // game. The binary VDF representation of the id is a signed 32-bit
  // integer, which accounts for the (potentially somewhat surprising)
  // negative value returned here.
  //
  // When using this id to refer to the entry's artwork we will need
  // its unsigned representation (see #add() and images_of()).
  //
  return (crc32 (`"${exe}"${name}`) | 0x80000000) | 0;
}

// An account's list as it was at the time we read it.
//
// A null document means that there is a list on disk which we cannot
// safely modify. An account that has yet to acquire a shortcuts.vdf
// file gets an empty document.
//
// We read the existing artwork along with the document since a change
// to the artwork alone is enough to warrant going through the Steam
// shutdown procedure.
//
interface list
{
  readonly path:   string;
  readonly grid:   string;
  readonly doc:    vdf_object | null;
  readonly images: ReadonlyMap<string, Buffer>;
}

// A proposed change to an account's list. A null bytes member means
// that the document itself can be left alone.
//
// The intention is that we can arrive at one of these without having
// made any changes to the account's files. This allows us to establish
// whether there is any work to do before getting involved with the
// running Steam process.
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
    // Put the icons in place before doing anything to the library. We
    // are going to use absolute paths to these files in the shortcuts
    // and there is no reason to maintain a separate copy for each Steam
    // account.
    //
    // Since this directory belongs to Xi, we can populate it without
    // coordinating with Steam. Should we end up being unable to change
    // the library, there is little harm in leaving the icons here for
    // the next attempt.
    //
    // Note that replacing an existing icon does not by itself warrant
    // taking Steam down. At worst, Steam will continue displaying a
    // cached copy of the old icon for a little longer.
    //
    await mkdir (this.#io.icons, {recursive: true});

    for (const c of clients)
    {
      await replace_file (this.#icon (c),
                          this.#io.art (c.id).icon,
                          this.#ops (),
                          0o644);
    }

    // See if there is a Steam installation whose library we can change.
    // We defer finding the installation until we need it since the user
    // may have installed or removed Steam since Xi was started.
    //
    // It is perfectly legitimate to have no suitable Steam installation
    // on the machine, so treat this as having nothing to do.
    //
    const steam = await this.#io.find_steam_root ();

    if (steam === null)
      return {kind: "done"};

    // In the case of a Flatpak installation, the paths we are about to
    // put into the shortcuts refer to files outside Steam's sandbox.
    // Before adding the shortcuts, make sure Steam will actually be
    // able to get to these files when the user tries to launch one of
    // them.
    //
    // Some of these directories are associated with Xi itself and are
    // common to all game installations. The game directory, on the other
    // hand, depends on where the user chose to install IW4x and so has
    // to be supplied separately for each installation.
    //
    // There is nothing corresponding to this step for a native Steam
    // installation since Steam already has access to these files under
    // the user's normal filesystem permissions.
    //
    const access = steam.kind === "flatpak"
      ? await this.#io.flatpak.grant ([...this.#io.access, root])
      : "unchanged";

    // Bail out if we couldn't arrange for Steam to have access to the
    // installation. Otherwise we would potentially leave the user with
    // shortcuts that appear perfectly usable in Steam's library but
    // fail to launch.
    //
    if (access === "failed")
      return {kind: "access_refused"};

    // From this point on we are dealing with files that belong to Steam.
    // Their contents may have changed since the last time we added an
    // installation to the library (the user may have added some shortcuts
    // of their own in the meantime, for example).
    //
    // We leave it to change() to obtain the current contents of each
    // account's library and arrange for the modified contents to be
    // written back. All we need to supply here is the function that
    // determines what the new contents should be. Note that we capture
    // the installation directory here since the shortcuts need to refer
    // to this particular installation of IW4x.
    //
    // Pass the companion directory separately since some of the work
    // associated with adding the installation takes place outside the
    // account's list of shortcuts.
    //
    // Note that a successful change to the Flatpak override may warrant
    // restarting Steam in its own right. An existing Steam process still
    // runs with the permissions it was given at startup, so we need to
    // account for this in change() regardless of whether there is anything
    // left to change in the library itself.
    //
    // @@ Should we undo the filesystem grants if we subsequently find
    //    that we cannot change the library? Doing so would require knowing
    //    which grants we actually introduced as part of this operation.
    //
    return this.#change (steam,
                         (l) => this.#add (l, root, steam.kind),
                         join (root, "linux", "companion"),
                         access === "changed");
  }

  async remove (root: string): Promise<library_result>
  {
    // As with adding an installation, it is possible that there is no
    // longer a Steam installation on the machine. In this case there
    // is nothing we can do to its library.
    //
    const steam = await this.#io.find_steam_root ();

    if (steam === null)
      return {kind: "done"};

    // Much of what we need to do here is the same as what we do when
    // adding an installation. In particular, we need to establish what
    // is currently in each account's library before deciding which of
    // its entries should go away.
    //
    // We could have last seen the library quite some time ago and the
    // user may have made any number of changes to it since. Have change()
    // read the current contents and let remove() pick out the entries
    // that belong to us, leaving the rest of the library intact.
    //
    // There is no companion directory to register as part of this
    // operation. Nor have we made any changes to Steam's Flatpak
    // permissions at this point (see below).
    //
    const r = await this.#change (steam, (l) => this.#remove (l), null, false);

    // We deliberately leave the filesystem permissions alone until we
    // have successfully removed the shortcuts. If we couldn't get Steam
    // to cooperate in changing its library, for example, we don't want
    // to leave behind shortcuts that can no longer be launched.
    //
    // For a native installation we are done at this point.
    //
    if (r.kind !== "done" || steam.kind !== "flatpak")
      return r;

    // Now that we have removed the shortcuts, Steam should no longer
    // need access to the corresponding installation directory or to
    // the files in Xi's directories that were used to launch it.
    //
    // @@ This assumes there are no other shortcuts that still depend on
    //    these grants. In particular, the directories in io.access are
    //    shared between installations and the user could have granted
    //    access to them independently of Xi. We may need to keep track
    //    of the grants we introduced and how long we need them for.
    //
    // Note that by this point the library has already been changed. If
    // revoking access fails, report that fact to the caller. There is
    // no need to put the removed shortcuts back into the library.
    //
    return await this.#io.flatpak.revoke ([...this.#io.access, root]) ===
           "failed"
      ? {kind: "access_refused"}
      : r;
  }

  async missing (): Promise<boolean>
  {
    // If there is no Steam installation on this machine, there is
    // no library for us to repair.
    //
    // Note that the answer here is used to establish whether there
    // is any work for us to do. In particular, an unavailable
    // library should not keep suggesting that the user restore the
    // shortcuts.
    //
    const steam = await this.#io.find_steam_root ();

    if (steam === null)
      return false;

    for (const l of await read_lists (steam.path))
    {
      // We cannot do anything useful with a list that we cannot
      // interpret safely. Treating the clients as missing from such
      // a list would result in us repeatedly trying to repair
      // something we have deliberately decided to leave alone.
      //
      if (l.doc === null)
        continue;

      const items = entries_of (l.doc);

      // All we are interested in here is whether each client has an
      // entry. The name is sufficient for this purpose since it is
      // what #add() uses to recognize an existing entry, including
      // one left behind by an earlier installation.
      //
      // Note that finding a missing entry in any one of the accounts
      // is sufficient. The subsequent add() will take care of all
      // the accounts in one go.
      //
      // @@ Should we be checking where the entry points as well?
      //    For example, an entry left behind by the launcher may
      //    have the right name but still point to an executable
      //    that no longer exists.
      //
      if (clients.some ((c) => !items.some ((o) => o.string ("AppName") ===
                                                   c.name)))
        return true;
    }

    return false;
  }

  // Arrange for the change described by f() to be made to the library
  // of each Steam account found on this machine.
  //
  // Note that f() may be called more than once for a given account
  // (see below). In particular, it should be prepared to establish the
  // desired contents of the list anew each time it is called. The list
  // supplied on a subsequent call need not have the same contents as
  // the one supplied initially.
  //
  async #change (steam: steam_root,
                 f: (l: list) => change,
                 companion: string | null,
                 restart: boolean): Promise<library_result>
  {
    // Before doing anything to Steam, see if any of the files actually
    // need changing. Normally the entries will already be in place,
    // especially if we got here as part of finishing an update of the
    // installation.
    //
    // It would be rather unpleasant to have Steam disappear and come
    // back every time Xi finishes such an operation just to end up
    // with exactly the same library.
    //
    // Note that f() is free to modify the document in memory. We
    // discard these documents after figuring out whether there is
    // anything to do.
    //
    const pending = (await read_lists (steam.path)).map (f).filter (changes);

    if (pending.length === 0 && !restart)
      return {kind: "done"};

    // There is some work to do. If Steam is running, we would normally
    // want it out of the way before making any changes to its files.
    //
    // There is a complication if Xi itself is running as a non-Steam
    // game under Steam. In this case shutting down Steam may take us
    // down with it, leaving nobody to finish the operation (or, for
    // that matter, to start Steam again).
    //
    // In this case we go ahead with the on-disk change and hope Steam
    // will leave it alone. For a Xi started directly by the user we
    // can do the whole shutdown/startup dance.
    //
    // @@ How reliably does Steam preserve an externally modified
    //    shortcuts.vdf in this case? Presumably the answer depends
    //    on what Steam has done to its in-memory copy of the list.
    //    We may eventually need a way of deferring the change until
    //    the next time Xi runs independently of Steam.
    //
    const p      = this.#io.process;
    const closed = !this.#io.started_by_steam && await p.running ();

    if (closed)
    {
      // The shutdown request is asynchronous as far as the lifetime
      // of the Steam process is concerned. Wait for the process to
      // actually go away before getting anywhere near its files.
      //
      await p.shutdown (steam);

      // If Steam is still around after a reasonable amount of time,
      // leave the library alone. It may, for example, be waiting for
      // the user to close a running game or acknowledge a dialog.
      //
      // Let the caller decide how to proceed in this case. We have
      // made no changes to the account's files at this point.
      //
      if (!(await this.#exited ()))
        return {kind: "steam_running"};
    }

    // Read everything afresh now that we are ready to make the
    // changes.
    //
    // In particular, the contents of shortcuts.vdf that we examined
    // above may have been from the last time Steam was shut down.
    // Steam may have since acquired some new entries in memory which
    // it has just written out on its way to exiting.
    //
    // Applying the changes we computed from the first read would
    // discard any such entries. So we repeat the entire calculation
    // using the current contents of the files.
    //
    // Note that the second calculation may yield no changes at all.
    // Steam could have written out an entry which we previously
    // thought was missing.
    //
    for (const c of (await read_lists (steam.path)).map (f).filter (changes))
      await this.#apply (c);

    // If we had to shut down Steam to make the change to the library,
    // then we would like to leave the user with Steam running again.
    // In particular, we should only do this if Steam was running when
    // we started the operation. The user may have deliberately shut
    // down Steam prior to running Xi, in which case there is no reason
    // for us to start it here.
    //
    // @@ We should probably arrange for this to happen in the exceptional
    //    case as well. Consider what happens if we successfully shut down
    //    Steam but then fail to write one of the artwork files above.
    //    We will propagate the error to the caller without ever getting
    //    here, leaving Steam shut down as a side effect of the failed
    //    library change.
    //
    //    One complication with arranging for the restart during exception
    //    handling is that starting Steam may itself fail. We would then
    //    have two failures to account for, with the caller still needing
    //    to know what prevented us from completing the library change
    //    in the first place.
    //
    if (closed)
      await p.start (steam, companion);

    return {kind: "done"};
  }

  async #exited (): Promise<boolean>
  {
    // Check before waiting since Steam may have already exited by
    // the time we get here. In the usual case it will take a few
    // iterations before it is done writing out its state.
    //
    // Note that the time accounted for here is the time spent in
    // wait(). The time it takes to determine whether Steam is
    // running comes on top of that. This seems reasonable for what
    // is meant to be an approximate upper bound on how long we
    // are prepared to wait for Steam.
    //
    for (let t = 0; t < exit_wait_ms; t += exit_poll_ms)
    {
      if (!(await this.#io.process.running ()))
        return true;

      await this.#io.wait (exit_poll_ms);
    }

    // There is one last interval's worth of waiting for which we
    // have yet to check the process. Steam may have exited during
    // this interval.
    //
    return !(await this.#io.process.running ());
  }

  async #apply (c: change): Promise<void>
  {
    // Put the artwork for the resulting entries in place first.
    // This way, by the time we write out the new list, the artwork
    // that goes with its new entries will already be there.
    //
    // Note that grid/ need not exist yet. An account may have some
    // non-Steam games without ever having had any custom artwork
    // installed for them.
    //
    for (const [path, data] of c.write)
    {
      await mkdir (join (path, ".."), {recursive: true});
      await replace_file (path, data, this.#ops (), 0o644);
    }

    // Get rid of the artwork belonging to the entries being removed.
    // Some of these files may never have existed, and some may have
    // already been removed by an earlier attempt at this operation.
    // Either situation is fine.
    //
    // @@ We assume here that none of the ids of the entries being
    //    removed are shared with entries that remain in the list.
    //    Should probably arrange for the set of paths to remove to
    //    account for this (an app id is only a 32-bit checksum).
    //
    for (const path of c.remove)
      await rm (path, {force: true});

    // Finally, publish the new contents of the list, if necessary.
    //
    // This is the file we really cannot afford to leave half-written.
    // It contains the rest of the user's non-Steam library, which we
    // have no means of reconstructing. Replacing it atomically gives
    // us either the complete old document or the complete new one.
    //
    // Note that the operation as a whole is not atomic. For example,
    // an interruption between removing the artwork and replacing the
    // list may leave the old entries without their artwork. In the
    // case of entries we manage, the next add() can put it back.
    //
    // Pass null for the mode since we have no particular reason to
    // impose our own permissions on Steam's configuration file.
    //
    if (c.bytes !== null)
    {
      await mkdir (join (c.path, ".."), {recursive: true});
      await replace_file (c.path, c.bytes, this.#ops (), null);
    }
  }

  // Figure out what needs to change in an account's list for it to
  // contain the current IW4x clients. This may involve taking over
  // existing entries installed by the launcher.
  //
  #add (l: list, root: string, kind: steam_root["kind"]): change
  {
    // Bail out if this is a list that we couldn't interpret safely.
    // In particular, we must never manufacture an empty list in
    // place of an existing file whose contents we don't understand.
    //
    if (l.doc === null)
      return no_change (l);

    const doc = l.doc;

    // Remember the document as it is now. We are going to modify it
    // in place and serialize it again at the end to establish
    // whether anything actually changed.
    //
    // This saves us from having to account for every individual
    // modification we might make below. In particular, setting a
    // field to the value it already has should amount to no change
    // to the file.
    //
    // Note that read_lists() has already established that the
    // serialized form is identical to what was read from disk.
    //
    const before = Buffer.from (doc.serialize ());
    const items  = entries_of (doc);

    // Deal with the old names first. There was a time when the
    // launcher put the clients into the library under different
    // names. Without doing anything about those entries we would
    // leave the user with both the old set and the current set
    // of IW4x entries.
    //
    // Keep the removed objects around since we will need their
    // application ids to figure out which artwork files to remove.
    //
    // The remaining objects retain their relative order in the
    // list. Any new entries will be appended to this set.
    //
    const legacy = clients.map ((c) => c.legacy);
    const gone   = items.filter ((o) => legacy.includes (o.string ("AppName")
                                                         ?? ""));
    const kept   = items.filter ((o) => !gone.includes (o));

    // Each entry now starts Xi, which in turn starts the requested
    // client. The executable path in Steam's entry includes the
    // quotes. Keep the trailing directory separator in StartDir as
    // part of the form we write there.
    //
    const exe = `"${this.#io.xi}"`;
    const dir = root.endsWith (sep) ? root : root + sep;

    const write: [string, Uint8Array][] = [];

    for (const c of clients)
    {
      // These are the fields we need to be in agreement with the
      // current installation for the entry to work as intended.
      //
      // The executable is common to all the clients. Xi figures
      // out which client the user intended to start based on the
      // argument in LaunchOptions. This gives us some freedom to
      // change how the client itself is started without having to
      // revisit Steam's entries.
      //
      const fields: readonly (readonly [string, string])[] = [
        ["Exe",           exe],
        ["StartDir",      dir],
        ["icon",          this.#icon (c)],
        ["LaunchOptions", launch_options_of (c, kind)],
      ];

      // Try to find an existing entry for this client. We use the
      // name here since an entry from a previous installation may
      // have very little else in common with what we would create
      // today (its app id may have been derived from an entirely
      // different executable, for example).
      //
      // This does mean that we may take over an entry the user has
      // created manually under the same name. For now we treat the
      // client names as belonging to us for the purposes of adding
      // the clients to the library.
      //
      // @@ Is it worth recognizing the old launcher command line
      //    here as well? This would give us a better indication of
      //    whether we have actually found one of its entries.
      //
      // Note that we only take over the first entry with this name
      // if there happens to be more than one.
      //
      let o = kept.find ((e) => e.string ("AppName") === c.name);

      if (o === undefined)
      {
        // There is no existing entry to take over. Create one in
        // the same form Steam would use for a newly added non-Steam
        // game, with an id derived from the executable and name.
        //
        o = new_entry (app_id (this.#io.xi, c.name), c.name);
        kept.push (o);
      }

      // For an existing entry, retain everything apart from the
      // fields we have an interest in. The user may, for example,
      // have hidden this entry or put it into a collection in the
      // library.
      //
      // This is the reason we keep the existing VDF object around
      // and modify it in place. Reconstructing it from the fields
      // we know about would lose anything Steam has added to its
      // representation since we wrote this code.
      //
      for (const [k, v] of fields)
        o.set (k, v);

      // Note that we retain the app id of an existing entry even
      // if its executable has changed. We would normally get a
      // different id if we were to calculate it from the current
      // executable path.
      //
      // As far as Steam is concerned, though, this is still the
      // same entry. In particular, there may be other state in
      // Steam associated with this id which we don't know about
      // and which should continue to belong to this entry.
      //
      // The id stored in the document is signed. Steam uses its
      // unsigned decimal representation for the artwork file names.
      //
      // @@ If the entry has no appid field (or it is of the wrong
      //    type), we currently calculate an id for the artwork
      //    without putting it into the entry. Should probably
      //    correct the entry in this case as well.
      //
      const id  = (o.number ("appid") ?? app_id (this.#io.xi, c.name)) >>> 0;
      const art = this.#io.art (c.id);

      // Work out where each of the images for this entry belongs.
      // We will weed out those that are already up to date once
      // we have dealt with all the entries.
      //
      // Note that for an existing entry this may replace artwork
      // the user has installed themselves. For now we treat the
      // artwork of the clients as part of what Xi installs into
      // the library.
      //
      for (const [k, suffix] of art_names)
        write.push ([join (l.grid, `${String (id)}${suffix}`), art[k]]);
    }

    // Put the resulting entries back into the document. In addition
    // to adding any new ones, this gets rid of the legacy entries
    // and closes any gaps in the numbering they may have left.
    //
    set_entries (doc, kept);

    // Now see what we actually ended up changing. The serialized
    // form gives us an exact answer as far as the document is
    // concerned. For the artwork we compare the contents of each
    // file with what we intend to put there.
    //
    // Note that the two are independent. For example, an update of
    // Xi may come with different artwork without requiring any
    // changes to the entries themselves.
    //
    // The artwork of the removed entries is identified using the
    // ids from the original objects. There is no need for the
    // corresponding files to exist.
    //
    const after = Buffer.from (doc.serialize ());

    return {
      path:   l.path,
      bytes:  after.equals (before) ? null : after,
      write:  write.filter (([p, d]) => !same_file (l, p, d)),
      remove: images_of (l, gone),
    };
  }

  // Figure out the change necessary to remove the entries installed
  // by Xi from an account's list.
  //
  #remove (l: list): change
  {
    // As with adding the entries, we need to be able to account
    // for the entire contents of the file before modifying any
    // part of it.
    //
    if (l.doc === null)
      return no_change (l);

    const items = entries_of (l.doc);

    // We are a little more particular about what constitutes one
    // of our entries here than we are in #add().
    //
    // When adding the clients to the library we are allowed to take
    // over existing entries with the corresponding names. When
    // removing them we would like some indication that the entry
    // was in fact installed by Xi.
    //
    // In particular, the user may have created an entry for IW4x
    // themselves after removing the one we installed. Checking the
    // launch options gives us a reasonably good indication that
    // this is still the entry we were responsible for.
    //
    // We deliberately don't check the executable path. The entry
    // may point to an earlier installation of Xi, and removing
    // such an entry is still the right thing to do.
    //
    // @@ A user who modifies the launch options of one of our
    //    entries will end up with the entry being left behind.
    //    That seems preferable to removing an entry the user has
    //    repurposed, at least for now.
    //
    const ours  = items.filter ((o) => clients.some (
      (c) => o.string ("AppName") === c.name && launched_by_us (o, c)));

    // Leave the document entirely alone if we found nothing to
    // remove. In particular, there is no need to re-number its
    // entries in this case.
    //
    if (ours.length === 0)
      return no_change (l);

    // Keep all the objects that aren't ours, in their original
    // order. We can still use the removed objects to figure out
    // which artwork files belong to them after taking them out
    // of the document.
    //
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
    // Name the icon after the internal client id. The visible name
    // of the client in the library may change without requiring
    // another copy of the icon in Xi's data directory.
    //
    // There is no dependency on a Steam application id here since
    // the entry refers to this file by its full path.
    //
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
  // Compare against the contents of the file at the time we read
  // the list. Comparing the contents means that we don't have to
  // keep any separate state describing which version of the
  // artwork we have installed.
  //
  // A file that wasn't present when we read the list needs to be
  // written, of course.
  //
  return l.images.get (path)?.equals (data) ?? false;
}

function
changes (c: change): boolean
{
  // A change to the artwork is sufficient even if we have no
  // changes to the document itself. This is what determines
  // whether #change() has any reason to get involved with Steam.
  //
  return c.bytes !== null || c.write.length !== 0 || c.remove.length !== 0;
}

function
no_change (l: list): change
{
  return {path: l.path, bytes: null, write: [], remove: []};
}

// Return the paths at which Steam would look for the artwork of the
// specified entries. The files need not actually exist.
//
function
images_of (l: list, os: readonly vdf_object[]): string[]
{
  return os.flatMap ((o) =>
  {
    // There isn't much we can do with an entry that has no usable
    // application id. We could conceivably try to derive one from
    // its executable and name, but that may have little to do
    // with the id it was originally assigned.
    //
    // For the purposes of removing artwork, in particular, we
    // would rather leave a few files behind than accidentally
    // remove something belonging to another entry.
    //
    const id = o.number ("appid");

    // As elsewhere, the signed value in the document needs to be
    // interpreted as unsigned when forming the file names.
    //
    // Note that we only account for the PNG files we know about.
    // There may be other artwork associated with an entry which
    // we have no reason to touch.
    //
    return id === null
      ? []
      : art_names.map (([, s]) => join (l.grid, `${String (id >>> 0)}${s}`));
  });
}

// Return the entry objects from the document in their original order.
//
function
entries_of (doc: vdf_object): vdf_object[]
{
  // An empty document is a legitimate starting point for an
  // account that hasn't acquired any shortcuts yet.
  //
  const list = doc.object ("shortcuts");

  if (list === null)
    return [];

  // The keys of this object are normally the decimal representations
  // of the entries' positions in the list. We are only interested
  // in the objects themselves since we will assign the positions
  // afresh if we end up modifying the list.
  //
  // Note that under normal circumstances the null case below
  // cannot occur. understood() checks that everything under
  // shortcuts is an object before allowing us to use the document.
  //
  return list.keys ().flatMap ((k) =>
  {
    const o = list.object (k);
    return o === null ? [] : [o];
  });
}

// Set the contents of the shortcuts object to the specified entries,
// numbered consecutively starting from zero.
//
function
set_entries (doc: vdf_object, os: readonly vdf_object[]): void
{
  // An account that has never had any non-Steam games may not
  // have a shortcuts object yet (in particular, if this is the
  // empty document we manufactured in read_lists()).
  //
  // Create the object in that case, retaining whatever else
  // there may be in the top-level document.
  //
  let list = doc.object ("shortcuts");

  if (list === null)
  {
    list = new vdf_object ();
    doc.set ("shortcuts", list);
  }

  // We may have removed an entry from somewhere in the middle
  // of the list. Since the keys represent positions, this affects
  // the keys of all the entries that used to come after it.
  //
  // It is simpler to populate the object afresh using the
  // resulting sequence of entries. Note that os still refers
  // to all the objects that are to remain in the list, so
  // removing them from this object does not lose their contents.
  //
  // We have already established in understood() that there is
  // nothing in the shortcuts object apart from the entries
  // themselves.
  //
  for (const k of list.keys ())
    list.remove (k);

  os.forEach ((o, i) => {list.set (String (i), o);});
}

// Return a new entry in the form Steam would write for a newly added
// non-Steam game. The caller supplies the fields that describe how
// to start it.
//
function
new_entry (id: number, name: string): vdf_object
{
  // Populate the object with the usual set of fields, including
  // those we have no particular use for. The idea is for the
  // resulting entry to look as if it had been created through
  // Steam itself.
  //
  // Some of these fields could probably be omitted and Steam
  // would supply their defaults when it next reads the list.
  // Writing them out explicitly keeps the representation close
  // to the one we would get from Steam.
  //
  const o = new vdf_object ();

  o.set ("appid", id);
  o.set ("AppName", name);
  o.set ("Exe", "");
  o.set ("StartDir", "");
  o.set ("icon", "");
  o.set ("ShortcutPath", "");
  o.set ("LaunchOptions", "");

  // Use the usual defaults for a game that has just been added
  // by the user. In particular, it should be visible in the
  // library and available for use with Steam's overlay and
  // controller configuration facilities.
  //
  o.set ("IsHidden", 0);
  o.set ("AllowDesktopConfig", 1);
  o.set ("AllowOverlay", 1);
  o.set ("OpenVR", 0);

  // We don't make use of Steam's development kit facilities for
  // starting the clients. Leave the corresponding fields in
  // their default state.
  //
  o.set ("Devkit", 0);
  o.set ("DevkitGameID", "");
  o.set ("DevkitOverrideAppID", 0);

  // The entry has yet to be played and has no library
  // customizations associated with it.
  //
  // Note that this function is only used when creating an entry
  // from scratch. In particular, we never reset these fields in
  // an existing entry that we are taking over.
  //
  o.set ("LastPlayTime", 0);
  o.set ("FlatpakAppID", "");
  o.set ("sortas", "");
  o.set ("tags", new vdf_object ());

  return o;
}

// Read the lists of all the accounts known to this Steam installation,
// including accounts that have yet to acquire any non-Steam games.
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
    // Steam may have been installed without anybody having signed
    // in to it yet. In this case userdata/ need not exist and there
    // is simply no library to change.
    //
    // For any other failure we don't know whether there are
    // accounts here. Propagate the error so that the caller
    // doesn't mistake a failure to access the library for a
    // successful operation on an empty one.
    //
    if (not_found (e))
      return [];

    throw e;
  }

  const r: list[] = [];

  // Steam names the account directories after their numeric
  // account ids. There may be other things in userdata/ which
  // are of no interest to us. The special directory named 0
  // doesn't represent an account we can install shortcuts for.
  //
  // Sort the names to make the order in which we deal with the
  // accounts independent of the order returned by the file
  // system. Among other things, this makes it easier to exercise
  // operations involving more than one account in tests.
  //
  // @@ We assume here that anything with a suitable name is an
  //    account directory. If that ever turns out to be an issue,
  //    we could obtain the directory entries from readdir()
  //    and check their types.
  //
  for (const n of ns.filter ((n) => /^[0-9]+$/.test (n) && n !== "0").sort ())
  {
    const config = join (userdata, n, "config");
    const path   = join (config, "shortcuts.vdf");
    const grid   = join (config, "grid");

    const b = await read_or_null (path);

    // There are two quite different situations we need to account
    // for here.
    //
    // If there is no shortcuts.vdf file yet, then we can start
    // with an empty document. Creating the first non-Steam game
    // entry for the account is part of what add() is supposed
    // to be able to do.
    //
    // If there is a file, then we must be able to safely modify
    // its contents. A null document in this case is an indication
    // to the rest of the code that this account's list is to be
    // left alone.
    //
    const doc = b === null ? new vdf_object () : understood (b);

    // Read the existing artwork along with the list. We will use
    // the contents of these files to establish whether the artwork
    // we would install for the clients is already there.
    //
    // The entry's id tells us which paths to look at, so there is
    // no need to enumerate the contents of grid/. Steam may have
    // quite a lot of unrelated artwork in there.
    //
    const images = new Map<string, Buffer> ();

    if (doc !== null)
    {
      const l: list = {path, grid, doc, images};

      // Note that we do this for every entry in the list. At this
      // point we have yet to decide what changes to make to the
      // list, if any. In particular, we may end up taking over an
      // entry that has an id from an earlier installation.
      //
      // @@ This could get somewhat expensive for an account with
      //    a large number of non-Steam games and custom artwork
      //    for them. Perhaps we should only read the artwork for
      //    entries whose names we recognize, or arrange to read
      //    the files as part of calculating the change.
      //
      //    Note that missing() currently ends up reading all
      //    these files as well.
      //
      for (const p of images_of (l, entries_of (doc)))
      {
        const d = await read_or_null (p);

        // An absent image is perfectly normal. In particular,
        // Steam doesn't require a non-Steam game to have any
        // custom artwork. Leave it absent from the map so that
        // same_file() can recognize this case.
        //
        if (d !== null)
          images.set (p, d);
      }
    }

    r.push ({path, grid, doc, images});
  }

  return r;
}

// Return the document represented by b if we can account for its
// contents sufficiently well to modify it. Return null otherwise.
//
// The concern here is that the file belongs to Steam and contains
// state that the user may have accumulated over a number of years.
// We should be fairly conservative about what we are prepared to
// write back to it.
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
    // Steam's binary VDF format has provisions for things that
    // our implementation of it doesn't yet support. We may have
    // encountered one of those here. The file could, of course,
    // simply be damaged.
    //
    // In either case there is nothing we can usefully do to this
    // particular list. Leave it alone and let the other accounts
    // be dealt with normally.
    //
    return null;
  }

  // Having successfully parsed the file is only part of what we
  // need to establish. We are eventually going to serialize the
  // document again and replace the user's file with the result.
  //
  // So check that doing this to the unmodified document gives
  // us back the exact file we started with.
  //
  // For example, there may be something about the representation
  // of an existing entry that the parser accepts but which doesn't
  // survive the conversion to our object representation. We would
  // like to discover that here, before we are in a position to
  // lose any of it.
  //
  // This is intentionally a fairly conservative test. We may
  // reject a file that we could actually modify without losing
  // anything of significance, which seems reasonable considering
  // what is at stake.
  //
  if (!Buffer.from (doc.serialize ()).equals (b))
    return null;

  // The document may have no shortcuts member at all. We can
  // add one in this case, preserving the rest of the top-level
  // document in the process.
  //
  // Note that we specifically check for the absence of the member
  // here. A member that is present but has some unexpected type
  // is dealt with below.
  //
  if (doc.get ("shortcuts") === undefined)
    return doc;

  // There is one more assumption we make about the structure of
  // the document. The shortcuts object must consist entirely of
  // entry objects.
  //
  // Recall that set_entries() removes everything from this object
  // and populates it afresh with the resulting sequence of entries.
  // If Steam were to put some additional information in here in a
  // form other than an object, we would end up throwing it away.
  //
  // Establish that this assumption holds before giving the rest
  // of the code access to the document.
  //
  // Note that we need very little knowledge of the contents of
  // the individual entry objects. These objects are retained as
  // they are, apart from the few fields we explicitly modify in
  // the entries we manage.
  //
  // @@ We assume that every object directly under shortcuts is an
  //    entry. Should Steam ever introduce some other kind of
  //    object here, we may need a more particular test (the
  //    numeric form of the key, for example).
  //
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
    // The absence of a file is part of the normal state of a
    // Steam account's library. For example, an account may have
    // no shortcuts.vdf yet, or an entry may have no custom
    // artwork associated with it.
    //
    // For any other failure we have a file whose contents we
    // were unable to obtain (or at least cannot establish that
    // there is no such file). Treating it as absent could result
    // in us replacing something we haven't examined.
    //
    // Let such failures propagate to the caller.
    //
    if (not_found (e))
      return null;

    throw e;
  }
}
