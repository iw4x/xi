import {
  createHash,
} from "node:crypto";

import {
  constants,
} from "node:fs";

import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open as open_file,
  readFile,
  readlink,
  rename,
  rm,
  rmdir,
  symlink,
  unlink,
} from "node:fs/promises";

import {
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  node_atomic_ops,
  replace_file,
} from "../platform/atomic-file";

import {
  not_found,
} from "../platform/file-error";

import {
  try_parse_digest,
} from "../../shared/content";

import type {
  Stats,
} from "node:fs";

import type {
  FileHandle,
} from "node:fs/promises";

import type {
  atomic_ops,
} from "../platform/atomic-file";

import type {
  directory_path,
  file_path,
  link_target,
  sha256_digest,
} from "../../shared/content";

import type {
  state_name,
  tree,
  tree_entry,
  tree_error,
  tree_file,
  tree_result,
} from "../core/contract";

// The filesystem representation of an installation.
//
// The paths that we get from the content descriptions are relative to the
// installation directory and have already been checked for validity. This
// still leaves the question of what is actually at those paths on disk.
//
// For example, a user could have moved main/ to another drive and made a
// symbolic link to it in the installation directory. From the user's point
// of view this may be a perfectly reasonable arrangement. From our point
// of view, removing a file that is no longer part of the installation
// would then amount to removing a file somewhere else on the system.
//
// So, before operating on a path, we examine each directory leading to it,
// starting with the installation directory itself. If any of these turn
// out to be symbolic links, then we refuse the operation. Note that on
// Windows lstat() reports directory junctions as symbolic links too.
//
// What we do with the last component of the path depends on the operation.
// See the discussion in the respective functions below.
//
// Note that these checks are subject to the usual race between examining
// a path and operating on it. Ideally, we would open the installation
// directory and perform the subsequent operations relative to the open
// directory descriptors (openat() and friends), but Node doesn't provide
// this functionality.
//
// For now the checks are intended to prevent an operation on a modified
// installation from inadvertently affecting files elsewhere on the
// system. We don't claim to protect against someone actively changing the
// filesystem underneath a running operation.
//
// @@ Note that the directories above the installation directory are outside
//    the scope of these checks. In particular, the installation directory
//    could itself have been reached through a symbolic link in one of its
//    ancestors.
//
// @@ There is a similar question with hard links. Opening an existing file
//    for writing could affect another name for the same file outside the
//    installation. Should we refuse files with more than one link?
//

// A refusal to operate on a path that we could otherwise access.
//
// There can be quite a few intermediate calls between discovering such a
// path and the tree function whose result we need to return. So we throw
// the refusal internally and convert it to a tree_error at the boundary
// of the operation (see #run()).
//
class refusal extends Error
{
  readonly error: tree_error;

  constructor (e: tree_error)
  {
    super (e.kind);
    this.error = e;
  }
}

function
refuse (kind: "link" | "blocked", path: string): never
{
  // Keep the actual filesystem path at which we stopped. In particular,
  // when reaching a file fails on one of its parent directories, it is
  // that directory that the user needs to do something about.
  //
  throw new refusal ({kind, path});
}

// Return the entry's lstat(), or null if there is no such entry.
//
async function
lstat_of (path: string): Promise<Stats | null>
{
  try
  {
    // We need to know what is at this name in the filesystem, including
    // the case where it is a symbolic link whose target no longer exists.
    // A stat() of such a link would report that there is no file, which
    // would lead us to conclude that the name is available for creation.
    //
    return await lstat (path);
  }
  catch (e)
  {
    // The absence of an entry is something most of the tree operations
    // can deal with. An inability to examine an entry, on the other
    // hand, must propagate to the caller. Otherwise, for example, we
    // could interpret an inaccessible installation as an empty one.
    //
    if (not_found (e))
      return null;

    throw e;
  }
}

export class file_tree implements tree
{
  readonly root: string;

  readonly #home:     string;
  readonly #platform: NodeJS.Platform;
  readonly #ops:      atomic_ops;

  constructor (root: string,
               home: string,
               platform: NodeJS.Platform = process.platform,
               ops: atomic_ops = node_atomic_ops)
  {
    // Keep absolute, lexically normalized paths. Apart from making the
    // paths independent of any subsequent change to the working directory,
    // this gives us a common representation in which to perform the
    // removal checks (see remove_all()).
    //
    // Note that resolve() doesn't examine the filesystem. In particular,
    // constructing a tree for an installation that is yet to be created
    // is fine.
    //
    this.root      = resolve (root);
    this.#home     = resolve (home);
    this.#platform = platform;
    this.#ops      = ops;
  }

  stat (p: file_path | directory_path): Promise<tree_result<tree_entry>>
  {
    return this.#run (async () =>
    {
      // We need to distinguish a missing entry from an entry that we
      // cannot get to. For example, if the user has a regular file called
      // main, then main/foo.iwd is inaccessible and creating it would
      // require dealing with main first.
      //
      // Reach the parent directory without creating anything. A missing
      // directory anywhere along the way implies that the requested
      // entry doesn't exist either.
      //
      const segs = segments_of (p);
      const path = await this.#reach (segs.slice (0, -1), false);

      if (path === null)
        return {kind: "none"};

      // There is a slight difference in how we deal with the last
      // component of the path. Up to this point we've been establishing
      // that we can get to the requested entry through its containing
      // directories. Here we are interested in the entry itself, which
      // could very well be a symbolic link.
      //
      // Say we are installing a regular file and there happens to be a
      // symbolic link left over from the previous installation at this
      // path. We want to be able to tell the caller about the link so that
      // it can decide whether to replace it with the file that is supposed
      // to be there (see #replace()).
      //
      // Note that this works even for a link whose target no longer
      // exists since lstat() only examines the link itself. As far as
      // the caller is concerned, there is still something at this path
      // that it may have to deal with.
      //
      const at = join (path, segs.at (-1) ?? "");
      const s  = await lstat_of (at);

      if (s === null)
        return {kind: "none"};

      // For now we only recognize symbolic links as an entry kind of
      // their own on non-Windows platforms. On Windows we still want to
      // convey the fact that there is something at this path but leave
      // it classified as an entry we don't specifically cater for.
      //
      // Note that on the platforms where we do support links, we return
      // the target as stored in the link. For example, if the link was
      // created with ../lib/foo as its target, that is exactly what the
      // caller gets back. There is no attempt to establish where the link
      // actually leads us or whether there is anything at its destination.
      //
      if (s.isSymbolicLink ())
        return this.#platform === "win32"
          ? {kind: "other"}
          : {kind: "link", target: await readlink (at)};

      // For a regular file we return enough information for the caller
      // to make a preliminary determination as to whether the file is
      // still the one it expects to find at this path.
      //
      // The idea is that if we have previously examined the contents of
      // the file and recorded its size and modification time, then we
      // can use this information on the next pass over the installation
      // to decide whether we need to examine its contents again.
      //
      // Note that this is only an indication of whether the file may
      // have changed. It is quite possible to modify the contents of a
      // file without changing its size and then restore its
      // modification time. The caller needs to keep this in mind when
      // deciding how much reliance it can place on a previous
      // examination of the file.
      //
      // On POSIX we are interested in whether the file has any of its
      // execute permission bits set. For the purposes of the
      // installation we make no distinction between a file that is
      // executable by its owner and one that is executable by everyone.
      //
      // Note also that what we return here is a property of the file's
      // mode. Whether the current user can actually execute the file is
      // a somewhat different question (we would need to take into
      // account the ownership of the file, for example).
      //
      // On Windows there is no corresponding notion of an execute
      // permission bit in the file's mode. We use null to indicate that
      // this property of the file is not applicable on this platform.
      // Returning false here would suggest that we examined the execute
      // bits and found that none were set.
      //
      // @@ If at some point we need to reproduce the permissions of a
      //    file more faithfully on POSIX, then we will probably need to
      //    reconsider representing this information as a boolean.
      //
      if (s.isFile ())
        return {kind:       "file",
                size:       s.size,
                mtime_ms:   s.mtimeMs,
                executable: this.#platform === "win32"
                  ? null
                  : (s.mode & 0o111) !== 0};

      // For a directory all the caller currently needs to know is that
      // there is a directory at this path. A change to its modification
      // time tells us very little about whether the files installed
      // under it still have their expected contents.
      //
      // We distinguish everything else from a regular file and from a
      // directory so that the caller can deal with an unexpected kind of
      // filesystem entry without making any assumptions about how it
      // can be opened.
      //
      return s.isDirectory () ? {kind: "directory"} : {kind: "other"};
    });
  }

  hash (p: file_path): Promise<tree_result<sha256_digest | null>>
  {
    return this.#run (async () =>
    {
      // It is quite normal for a file that we are trying to establish the
      // contents of to be missing (think of an installation that was
      // interrupted halfway through). Let the caller deal with that case
      // without having to interpret an I/O error.
      //
      const path = await this.#file (p);

      if (path === null)
        return null;

      // We have established that the path refers to a regular file as
      // far as the preceding checks could tell. On platforms where we
      // have O_NOFOLLOW, we can additionally prevent open() from following
      // a symbolic link that may have appeared at this name in the
      // meantime.
      //
      // Note that this only applies to the last component of the path.
      // The race involving its parent directories remains.
      //
      const h = createHash ("sha256");

      await using f = await open_file (
        path,
        constants.O_RDONLY | this.#nofollow ());

      // Some of the files we deal with are sufficiently large that we
      // don't want to have their contents in memory for the duration of
      // this operation. Feed the hash incrementally as the file is read.
      //
      // Note that the file stays open for the entire calculation. Once
      // opened, replacing its name in the filesystem will not make the
      // subsequent reads pick up the replacement file. Of course, the
      // contents of the open file could still be modified.
      //
      for await (const c of f.readableWebStream ())
      {
        if (c instanceof Uint8Array)
          h.update (c);
      }

      // The rest of the installer represents a digest using the validated
      // content type. Pass the result through its constructor even though
      // we know where the string came from.
      //
      // A failure here would indicate something amiss with the digest
      // representation in the program. It cannot be accounted for by
      // anything in the contents of the file.
      //
      const d = try_parse_digest (h.digest ("hex"));

      if (d === null)
        throw new Error ("SHA-256 gave an invalid digest");

      return d;
    });
  }

  open (p: file_path, size: number): Promise<tree_result<tree_file>>
  {
    return this.#run (async () =>
    {
      // This operation is used to obtain a file that can be written at
      // arbitrary offsets. The file may already exist with some useful
      // contents from an earlier operation, so we need to be able to open
      // it without losing those contents.
      //
      // Create any missing directories along the way. By the time we get
      // to the last component, we have checked that we can reach it without
      // descending through a symbolic link in the installation tree.
      //
      const segs = segments_of (p);
      const dir  = await this.#reach (segs.slice (0, -1), true);
      const path = join (dir, segs.at (-1) ?? "");

      // Since we are about to modify the contents of the entry at this
      // path, we can only proceed if it is either a regular file or there
      // is nothing there yet.
      //
      // In particular, accepting a symbolic link here would allow a
      // subsequent write through the returned file handle to modify the
      // link's target.
      //
      await this.#refuse_non_file (path);

      // Open without O_TRUNC. The caller may already have some of the
      // required data in the file and will determine which parts still
      // need to be written.
      //
      // We do need the file to have the requested size, though. Setting
      // the size after opening preserves the contents up to that size
      // and extends the file with zeros if necessary.
      //
      // Note that extending a file this way need not allocate the
      // corresponding amount of storage. In particular, a successful
      // truncate() is no indication that all the subsequent writes will
      // fit on the filesystem.
      //
      const f = await open_file (
        path,
        constants.O_RDWR | constants.O_CREAT | this.#nofollow ());

      try
      {
        await f.truncate (size);
      }
      catch (e)
      {
        // We have obtained the file handle but haven't handed it to the
        // caller yet. So it is still up to us to close it if preparing
        // the file fails.
        //
        // Leave the file itself where it is. It may have contained useful
        // data before we opened it and there is no need to compound the
        // failure by removing it.
        //
        // @@ A failure to close the file here would obscure the original
        //    error. Should probably preserve the truncate() error in
        //    this case.
        //
        await f.close ();
        throw e;
      }

      // From this point on the caller owns the handle through tree_file
      // and is responsible for closing it, including on failure.
      //
      return make_file (f);
    });
  }

  staging (digest: sha256_digest): Promise<tree_result<string>>
  {
    return this.#run (async () =>
    {
      // Keep the downloaded objects under the installation directory so
      // that placing one at its final destination will normally amount to
      // renaming a file within the same filesystem.
      //
      // The name is derived from the expected contents. This way an
      // interrupted download can be found again without having to keep
      // track of an arbitrarily named temporary file.
      //
      // Note that the staging directory is created here, but the object
      // itself is left to the caller. It may already contain some of the
      // data that the caller needs.
      //
      // @@ We return a native filesystem path here, and the last component
      //    hasn't been examined. The code that opens this path must account
      //    for the possibility of an unexpected entry at that name.
      //
      return join (await this.#reach ([".xi", "staging"], true), digest);
    });
  }

  place (digest: sha256_digest,
         to: file_path,
         executable: boolean): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // The caller has prepared the object in the staging directory and
      // established that its contents are suitable for placing at the
      // destination. All we need to do here is arrange for it to appear
      // under its final name.
      //
      // Note that placing an object consumes the staged file. If the same
      // contents are needed at another path, the caller will have to
      // obtain them from somewhere else (for example, by copying the
      // file we have just placed).
      //
      const from = join (
        await this.#reach ([".xi", "staging"], true),
        digest);

      // @@ We rely on the staged entry still being the regular file that
      //    the caller prepared. It may make sense to repeat the file type
      //    check here, particularly since #replace() may subsequently
      //    call chmod() on the renamed entry.
      //
      await this.#replace (from, to, executable);

      return null;
    });
  }

  copy (from: file_path,
        to: file_path,
        executable: boolean): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // A copy is normally how we arrange for contents already present
      // somewhere in the installation to appear at another path. At this
      // point the source is expected to exist. If it has disappeared,
      // then the caller needs to reconsider how it is obtaining the
      // contents for the destination.
      //
      const src = await this.#existing (from);

      // There are a couple of reasons to go through the staging directory
      // here. For one, a failure partway through copying the contents
      // should leave the existing destination file alone. The caller
      // could still have a use for that file when recovering from the
      // failure.
      //
      // Then there is the possibility of a symbolic link at the
      // destination. Copying directly to such a path could end up writing
      // to the link's target. By preparing the contents elsewhere and
      // renaming the resulting file into place, we replace the directory
      // entry at the destination.
      //
      const tmp = join (
        await this.#reach ([".xi", "staging"], true),
        "copy");

      // We use the same temporary name for every copy. This assumes that
      // the caller serializes operations that use this name. A file left
      // here by a failed copy can then be reused by the next one.
      //
      // @@ Should check that an existing temporary entry is a regular
      //    file (or remove the entry first). copyFile() can follow a
      //    symbolic link at the destination, and a link here would
      //    defeat the reasoning above.
      //
      // @@ There is a similar race on the source side: copyFile() opens
      //    the source by name after we have examined it.
      //
      await copyFile (src, tmp);

      // Only now that the copy has completed do we touch the destination.
      // The temporary file becomes the destination file if the rename
      // succeeds.
      //
      await this.#replace (tmp, to, executable);

      return null;
    });
  }

  set_mode (p: file_path, executable: boolean): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // Resolve the path even on Windows where we have nothing to do as
      // far as the file's mode is concerned. We still expect the file to
      // exist and would like a failure to resolve its path to be reported
      // in the same way on both platforms.
      //
      const path = await this.#existing (p);

      // We currently only distinguish two kinds of installed files and
      // use a fixed mode for each of them on POSIX.
      //
      // Note that we set the entire mode here. Suppose we are repairing
      // an installation and come across a file that has had its permissions
      // changed since it was installed. We would like to end up with the
      // same mode for this file as we would have had on a fresh installation,
      // irrespective of what its mode happened to be prior to the repair.
      // Merely setting (clearing) the execute bits would leave the rest of
      // the permissions as we found them.
      //
      // On Windows there is no equivalent of the POSIX execute permission
      // bit for us to set. So we treat setting the mode as a successful
      // operation once we have resolved the path.
      //
      // @@ We currently assume that all installed files should be readable
      //    by everyone. If we start installing files for which this is
      //    inappropriate, then the executable flag will no longer be
      //    sufficient to describe their intended mode.
      //
      if (this.#platform !== "win32")
        await chmod (path, executable ? 0o755 : 0o644);

      return null;
    });
  }

  move (from: file_path, to: file_path): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      const src = await this.#movable (from);

      // There is a somewhat peculiar case of moving a file to a path that
      // differs from its current path only in case.
      //
      // This can happen, for example, when a new release fixes the spelling
      // of a file name. We need the spelling on disk to agree with the
      // spelling in the content description, particularly if the
      // installation is later used on a case-sensitive filesystem.
      //
      // On a case-insensitive filesystem the two names may refer to the
      // same directory entry. In particular, rename(2) can succeed without
      // doing anything when the source and destination identify the same
      // file. This is something we can run into on Linux too, for example,
      // with an NTFS volume or a casefold-enabled ext4 directory.
      //
      // So make the original name disappear first by moving the file to
      // an unrelated name in the staging directory. The subsequent rename
      // then places the file at the requested destination.
      //
      if (from !== to && from.toLowerCase () === to.toLowerCase ())
      {
        const tmp = join (
          await this.#reach ([".xi", "staging"], true),
          "move");

        // Note that the original path ceases to exist after this rename.
        // If placing the file at the destination fails, the contents will
        // be left under the temporary name.
        //
        // @@ The temporary name is shared by all such moves. Need to make
        //    sure the recovery path has dealt with a file left here by an
        //    earlier interrupted move before attempting another one.
        //
        // @@ This takes care of the spelling of the file name. A change
        //    in the spelling of one of the parent directories on a
        //    case-insensitive filesystem is a separate problem.
        //
        await rename (src, tmp);
        await this.#replace (tmp, to, null);
      }
      else
      {
        // The normal case needs only one rename. Pass null for the
        // executable flag since moving a file should preserve its mode.
        //
        await this.#replace (src, to, null);
      }

      return null;
    });
  }

  // Install a symbolic link with the specified target at p. The target
  // is interpreted relative to the directory containing p once the link
  // has been installed.
  //
  link (p: file_path, target: link_target): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // For now we don't install symbolic links on Windows. Report the
      // path as blocked so that an attempt to install such a manifest
      // fails explicitly.
      //
      if (this.#platform === "win32")
        refuse ("blocked", p);

      // We handle the installation of a link much like that of a regular
      // file in that we prepare the entry in the staging directory and
      // then let #replace() arrange for it to end up at its intended
      // location. This way the logic dealing with whatever happens to
      // be there already is shared between the two cases.
      //
      // Note that we use a fixed name for the staged link. This relies
      // on #run() serializing operations on this tree.
      //
      const tmp = join (
        await this.#reach ([".xi", "staging"], true),
        "link");

      // There may still be something at this path from an earlier
      // attempt that didn't get as far as completing the replacement.
      // Get rid of it before trying to create the new link.
      //
      await rm (tmp, {force: true});

      // There is a subtlety here in that the target is relative to the
      // eventual location of the link. Say we are installing bin/foo
      // pointing to ../lib/foo. At the moment the link is going to live
      // under .xi/staging/ and its target may very well point to something
      // that doesn't exist there.
      //
      // This is fine since at no point do we need to follow the staged
      // link. Once it is installed under bin/, the same target will be
      // interpreted in the context in which it was originally intended.
      //
      await symlink (target, tmp);
      await this.#replace (tmp, p, null);

      return null;
    });
  }

  // Remove the symbolic link at p returning true if a link was removed.
  // Leave any other kind of entry at this path alone.
  //
  remove_link (p: file_path): Promise<tree_result<boolean>>
  {
    return this.#run (async () =>
    {
      // Get to the directory containing the link first, much as we would
      // when examining an entry in the tree. There is no point in creating
      // any of the intervening directories here since, if one of them is
      // missing, then there can't be anything for us to remove further
      // down the path.
      //
      const segs = segments_of (p);
      const dir  = await this.#reach (segs.slice (0, -1), false);

      if (dir === null)
        return false;

      // We need to be somewhat careful about what we remove here. The
      // path may have denoted a link when we last installed the component
      // but the user may have since replaced it with a regular file of
      // their own. As far as this operation is concerned, such a file
      // should be left alone.
      //
      // Note that we use lstat() since we are interested in whether the
      // entry itself is a link. In particular, we want to be able to
      // remove a link whose target has already been removed, which is
      // quite likely to happen during an uninstall.
      //
      const path = join (dir, segs.at (-1) ?? "");
      const s    = await lstat_of (path);

      if (s === null || !s.isSymbolicLink ())
        return false;

      // Having established that we are dealing with a symbolic link,
      // unlink the entry itself. It is immaterial at this point whether
      // the target is a file, a directory, or something that no longer
      // exists.
      //
      // @@ There is a window between examining the entry above and
      //    removing it here during which another process could replace
      //    it with something else. This is presumably the same problem
      //    we have with other operations on the installation tree and
      //    something we would have to address at that level.
      //
      await unlink (path);

      return true;
    });
  }

  remove_file (p: file_path): Promise<tree_result<boolean>>
  {
    return this.#run (async () =>
    {
      // We could be removing a file that has already been removed by an
      // earlier attempt at the same operation. This includes the case
      // where one of its parent directories has since been removed too.
      //
      const segs = segments_of (p);
      const dir  = await this.#reach (segs.slice (0, -1), false);

      if (dir === null)
        return false;

      // The caller has asked us to remove a regular file that it knows
      // about. What is currently at this path may have little to do with
      // that file. For example, the user could have replaced it with a
      // symbolic link to a file that they are maintaining separately.
      //
      // Only remove the entry if it is still a regular file. In the other
      // cases there is nothing of the requested kind for us to remove.
      //
      // Note that we make no attempt to establish that the contents are
      // still those that the caller expects. Such a decision belongs at
      // the level where the content description is available.
      //
      const path = join (dir, segs.at (-1) ?? "");
      const s    = await lstat_of (path);

      if (s === null || !s.isFile () || s.isSymbolicLink ())
        return false;

      // A successful result of true means that we actually removed an
      // entry. The caller can use this, for example, when deciding
      // whether there is any directory cleanup to do.
      //
      await unlink (path);

      return true;
    });
  }

  remove_directory (p: directory_path): Promise<tree_result<boolean>>
  {
    return this.#run (async () =>
    {
      const segs = segments_of (p);
      const dir  = await this.#reach (segs.slice (0, -1), false);

      if (dir === null)
        return false;

      // Much like remove_file(), we only operate on an entry of the kind
      // the caller asked us to remove. A symbolic link that happens to
      // refer to a directory is left alone.
      //
      const path = join (dir, segs.at (-1) ?? "");
      const s    = await lstat_of (path);

      if (s === null || !s.isDirectory () || s.isSymbolicLink ())
        return false;

      try
      {
        // This is normally called when cleaning up the directories of
        // files that have just been removed from the installation. The
        // directory may still contain other files, including files that
        // the installer knows nothing about.
        //
        // Use rmdir() so that the filesystem makes the decision whether
        // the directory is empty at the time we attempt to remove it.
        // Examining its contents ourselves would leave a window during
        // which another file could appear.
        //
        await rmdir (path);

        return true;
      }
      catch (e)
      {
        // A directory with something still in it is a normal outcome of
        // this operation. Depending on the platform, we can get either
        // of these errors in this case.
        //
        // The caller can carry on with the rest of the cleanup, leaving
        // this part of the directory tree where it is.
        //
        if (error_code (e) === "ENOTEMPTY" || error_code (e) === "EEXIST")
          return false;

        throw e;
      }
    });
  }

  read_state (n: state_name): Promise<tree_result<string | null>>
  {
    return this.#run (async () =>
    {
      // The state is kept separately from the installed content under
      // .xi/. Some of the state files live in subdirectories there, so we
      // have to do much the same directory traversal as for the content
      // paths.
      //
      const [segs, name] = state_segments (n);
      const dir = await this.#reach (segs, false);

      // A state file may never have been written, in which case even its
      // containing directory need not exist yet.
      //
      if (dir === null)
        return null;

      const path = join (dir, name);

      // An unexpected entry at the state file's name is a failure. Treating
      // it as an absent state file could cause the caller to conclude that
      // it is safe to start an operation for which there is already some
      // state on disk.
      //
      if ((await this.#refuse_non_file (path)) === null)
        return null;

      try
      {
        // The state files are small enough to read in their entirety.
        // Interpreting the contents is up to the caller. All we establish
        // here is that the file could be read.
        //
        // @@ Could use open() with O_NOFOLLOW here as we do in hash().
        //    At present readFile() opens the path again after the check
        //    above.
        //
        return await readFile (path, "utf8");
      }
      catch (e)
      {
        // The file could have disappeared between the preceding check
        // and opening it. As far as the caller is concerned, there is no
        // state file to read in this case either.
        //
        if (not_found (e))
          return null;

        throw e;
      }
    });
  }

  write_state (n: state_name, text: string): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // Unlike reading the state, writing it may be the first operation
      // that requires its directory to exist.
      //
      const [segs, name] = state_segments (n);
      const path = join (await this.#reach (segs, true), name);

      // Expect the name to be available for creation or occupied by a
      // regular file. If the state directory has been modified in some
      // unexpected way, then stop here before proceeding with the
      // replacement.
      //
      await this.#refuse_non_file (path);

      // The state describes work that may have to be resumed after the
      // process exits unexpectedly. Writing it by truncating the existing
      // file and then writing the new contents would make it possible to
      // lose the previous state without having recorded the new one.
      //
      // Use the atomic file replacement machinery here so that the
      // recovery code can expect a complete state file on disk, subject
      // to the platform's durability guarantees (see replace_file()).
      //
      // Note that this is a property of replacing the individual state
      // file. The caller still has to arrange the ordering of state
      // changes with respect to the changes to the installed content.
      //
      await replace_file (path, text, this.#ops);

      return null;
    });
  }

  remove_state (n: state_name): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // Removing a state file is intended to be idempotent. In particular,
      // the caller can repeat the removal during recovery without having
      // to establish whether the previous attempt got this far.
      //
      const [segs, name] = state_segments (n);
      const dir = await this.#reach (segs, false);

      if (dir !== null)
      {
        // These names belong to the installer, so it is fine to remove
        // a symbolic link at one of them. rm() will remove the link
        // itself.
        //
        // Note that the removal is non-recursive. Finding an actual
        // directory where we keep a state file would be unexpected and
        // we leave rm() to fail in this case.
        //
        await rm (join (dir, name), {force: true});
      }

      return null;
    });
  }

  clear_staging (): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // The staging directory is entirely under the installer's
      // management. Once the caller has established that the staged
      // contents are no longer needed, there is no reason to examine
      // them individually before removing them.
      //
      // Reach .xi/ and leave staging as the last component of the path
      // passed to rm(). If staging itself has been replaced with a
      // symbolic link, then removing that entry is sufficient. We have
      // no business descending into its target.
      //
      const dir = await this.#reach ([".xi"], false);

      if (dir !== null)
      {
        // The next operation that needs a staging directory will create
        // it. Leaving an empty directory here buys us very little and
        // would require a more involved cleanup.
        //
        // Note that the caller must have stopped any operation that is
        // still using the staging directory by the time we get here.
        //
        await rm (join (dir, "staging"), {recursive: true, force: true});
      }

      return null;
    });
  }

  remove_all (): Promise<tree_result<null>>
  {
    return this.#run (async () =>
    {
      // This is the one operation where we intend to remove everything
      // under the installation directory, including anything that the
      // user may have put there since installing the game.
      //
      // We had better establish that the directory we are about to
      // remove is at least plausibly an installation directory. The
      // presence of .xi/ gives us something to go on here, even if the
      // contents of the installation state have become unreadable.
      //
      // Note that reaching .xi/ includes checking the installation
      // directory itself. So an installation directory that has since
      // been replaced with a symbolic link will be refused here.
      //
      const xi = await this.#reach ([".xi"], false);
      const s  = xi === null ? null : await lstat_of (xi);

      // Check .xi/ once more before proceeding. It could have disappeared
      // since #reach() examined it.
      //
      if (s === null || !s.isDirectory () || s.isSymbolicLink ())
        refuse ("blocked", this.root);

      // There are some directories that we should never be removing in
      // their entirety, regardless of how convincing the evidence of an
      // installation in them happens to be.
      //
      // For example, an earlier version of the installer could have
      // allowed the user to install directly into their home directory.
      // We may well have a perfectly valid .xi/ there and still have no
      // business removing the directory containing it.
      //
      // The same applies to a directory that contains the home directory
      // somewhere underneath it. Check for the filesystem root separately
      // since it may be the root of a different volume from the one the
      // home directory is on.
      //
      if (this.root === parse (this.root).root || this.#contains_home ())
        refuse ("blocked", this.root);

      // @@ The presence of .xi/ is a fairly weak indication that the
      //    directory is exclusively occupied by an installation. We
      //    rely on the location selection and installation machinery
      //    to have established that property when creating it.
      //
      // @@ The above checks are lexical. A directory reached through
      //    an alias elsewhere in the filesystem could evade the home
      //    directory check. Perhaps we should examine the real paths
      //    as an additional precaution before recursive removal.
      //
      // We can now remove the whole directory. There is no need to walk
      // the installed content description here, which could be incomplete
      // if the installation was interrupted.
      //
      // Note that recursive rm() removes symbolic links encountered in
      // the directory tree without recursively removing their targets.
      // This is what allows us to remove an installation with symbolic
      // links in it, even though most other tree operations will refuse
      // to descend through them.
      //
      await rm (this.root, {recursive: true, force: true});

      return null;
    });
  }

  // Run a tree operation and convert any exception into its result.
  //
  async #run<value> (f: () => Promise<value>): Promise<tree_result<value>>
  {
    try
    {
      // The implementation of an operation can use exceptions to unwind
      // through the intermediate filesystem calls. In particular, there
      // is no need to check and propagate a tree_result at every step
      // of reaching a file.
      //
      // The caller of the tree operation always gets the outcome as a
      // value, as required by the tree contract.
      //
      return {kind: "done", value: await f ()};
    }
    catch (e)
    {
      // A refusal carries the reason we deliberately stopped. All the
      // other exceptions are accounted for as I/O failures (see
      // to_error()).
      //
      return {kind: "failed", error: to_error (e)};
    }
  }

  // Return the directory reached by following the specified segments
  // starting at the installation directory.
  //
  // If create is false, then return null on encountering a missing
  // directory. If create is true, then create the missing directories
  // and return the resulting path.
  //
  async #reach (s: readonly string[], create: true): Promise<string>;
  async #reach (s: readonly string[], create: false): Promise<string | null>;

  async #reach (segs: readonly string[],
                create: boolean): Promise<string | null>
  {
    // We want to examine every directory starting with the installation
    // directory itself. To handle the latter in the same loop as the
    // rest of the directories, we start with an index of -1, meaning
    // that we haven't appended any of the path components yet.
    //
    // Note that there may be no components at all (for example, when
    // reaching the parent directory of a file that is to be placed
    // directly in the installation directory). We still need to
    // establish what we have at the installation directory's path
    // before allowing the caller to use it.
    //
    let path = this.root;

    for (let i = -1; i < segs.length; i++)
    {
      // The idea here is to examine each component before passing a
      // path containing it to the filesystem. Note that lstat() only
      // gives us information about the last component of the path.
      // Any symbolic link occurring earlier in the path would have
      // already been followed by the time we got this information.
      //
      // So by the time we append another component here, we will
      // have established that the preceding path referred to an
      // actual directory.
      //
      if (i >= 0)
        path = join (path, segs[i] ?? "");

      let s = await lstat_of (path);

      if (s === null)
      {
        // Bail out if we were asked to reach an existing directory.
        // With this component missing, there is little point in
        // looking for any of the remaining ones.
        //
        if (!create)
          return null;

        // We need to create this directory before we can proceed any
        // further. Except for the installation directory itself, we
        // will have examined its parent on the previous iteration.
        //
        // Note that using recursive mkdir() for the remainder of the
        // path would defeat much of what we are trying to accomplish
        // here. Some of the directories that mkdir() would encounter
        // may already exist and we want to establish what is at each
        // of these paths before descending into it.
        //
        // The installation directory itself is a somewhat different
        // case. Consider, for example, the proposed installation
        // directory of ~/Games/IW4x on a newly created user account
        // where ~/Games does not exist yet. We would like to be able
        // to create the installation directory without requiring the
        // user to create its parent directory beforehand.
        //
        // As far as this function is concerned, the installation
        // directory is where the part of the filesystem we are
        // responsible for begins. How the system gets us to its
        // parent directory is left to the user's arrangement of
        // their filesystem.
        //
        await mkdir (path, {recursive: i === -1}).catch ((e: unknown) =>
        {
          if (error_code (e) !== "EEXIST")
            throw e;
        });

        // Establish what we have at this path now. In particular,
        // the fact that mkdir() succeeded tells us little about
        // what may have happened to the directory entry since it
        // returned.
        //
        // This way the checks below apply equally to directories
        // that we found in place and those that we had to create
        // ourselves.
        //
        s = await lstat (path);
      }

      // Check for a symbolic link separately so that we can report
      // what prevented us from proceeding. In particular, the user
      // may have put a link here deliberately and the fact that its
      // target happens to be a perfectly usable directory makes no
      // difference to whether we can use it.
      //
      if (s.isSymbolicLink ())
        refuse ("link", path);

      // There may be something else at the path where we expect to
      // find a directory (say, a regular file left over from an
      // earlier installation). Making the directory accessible in
      // this case would involve doing something with the existing
      // entry. We leave that decision to the caller.
      //
      if (!s.isDirectory ())
        refuse ("blocked", path);
    }

    // At this point we have examined every component of the path
    // starting with the installation directory and found each to
    // be an actual directory at the time we examined it.
    //
    // Note that what we return here is still a path. We haven't
    // acquired anything that would keep the directories we examined
    // in place until the caller is done using them.
    //
    // @@ If we ever need to protect against concurrent replacement
    //    of the directories themselves, we will need a way to
    //    perform the subsequent filesystem operations relative to
    //    open directory handles.
    //
    return path;
  }

  // Return the filesystem path of a regular file in the installation,
  // or null if the file doesn't exist.
  //
  async #file (p: file_path): Promise<string | null>
  {
    // Reach the parent separately so that we get the same directory
    // checks as for all the other content operations. In particular,
    // the absence of a parent directory is sufficient to account for
    // the absence of the file.
    //
    const segs = segments_of (p);
    const dir  = await this.#reach (segs.slice (0, -1), false);
    const path = dir === null ? null : join (dir, segs.at (-1) ?? "");

    // Here we are trying to obtain a path that can subsequently be used
    // to access the contents of a regular file. Any other kind of entry
    // at the name is grounds for refusing the operation.
    //
    return path !== null && (await this.#refuse_non_file (path)) !== null
      ? path
      : null;
  }

  // As above, except that the file is expected to exist.
  //
  async #existing (p: file_path): Promise<string>
  {
    const path = await this.#file (p);

    // Some operations (copying a file, for example) cannot accomplish
    // anything useful if the file is missing. Account for this in the
    // same way as if opening the source file had failed with ENOENT.
    //
    // This way the caller doesn't need a special kind of error for a
    // file whose absence we discovered ourselves.
    //
    if (path === null)
      throw Object.assign (new Error (`${p} doesn't exist`),
                           {code: "ENOENT"});

    return path;
  }

  // Return the filesystem path corresponding to p after establishing
  // that the entry exists and can be used as the source of a move.
  //
  // On non-Windows platforms the entry may be a symbolic link. Throw
  // ENOENT if the source does not exist.
  //
  async #movable (p: file_path): Promise<string>
  {
    // Get to the directory containing the source without creating any
    // of the intervening directories. If we find that one of them is
    // missing, then for the purposes of the move this amounts to the
    // same thing as the last component of the path not existing.
    //
    const segs = segments_of (p);
    const dir  = await this.#reach (segs.slice (0, -1), false);
    const path = dir === null ? null : join (dir, segs.at (-1) ?? "");
    const s    = path === null ? null : await lstat_of (path);

    // In either case there is no source entry for the caller to move.
    // Report this as ENOENT, just as we would expect the underlying
    // filesystem operation to do if we went ahead with the move.
    //
    if (path === null || s === null)
      throw Object.assign (new Error (`${p} doesn't exist`),
                           {code: "ENOENT"});

    // A move operates on the directory entry itself, so there is no
    // particular reason we can't move a symbolic link on the platforms
    // where we install them. In fact, we should be able to move one even
    // if its target no longer exists, which is why we've used lstat()
    // above.
    //
    // Note that moving a link to another directory may change what it
    // resolves to. Say we move bin/foo pointing to ../lib/foo to the
    // staging directory. The target will still be ../lib/foo but will
    // now be interpreted relative to its new location. Whether this
    // matters depends on what the caller intends to do with the link
    // afterwards.
    //
    if (s.isSymbolicLink () && this.#platform !== "win32")
      return path;

    // For everything else we expect the source to be a regular file.
    // In particular, we don't want an operation intended to move a
    // single installed entry to inadvertently move an entire directory
    // that happens to occupy its path.
    //
    await this.#refuse_non_file (path);

    return path;
  }

  async #refuse_non_file (path: string): Promise<Stats | null>
  {
    const s = await lstat_of (path);

    // We use lstat() here so that even a symbolic link with an absent
    // target occupies the name as far as we are concerned.
    //
    // In particular, we must never conclude that a name occupied by a
    // dangling symbolic link is available for opening with O_CREAT.
    // Opening such a name could create the link's target.
    //
    if (s !== null && s.isSymbolicLink ())
      refuse ("link", path);

    // The caller needs a regular file and there may be any number of
    // other things at this name. We have no use for any of them here
    // and some (a named pipe, for example) could cause the subsequent
    // operation to block indefinitely.
    //
    if (s !== null && !s.isFile ())
      refuse ("blocked", path);

    return s;
  }

  // Place a prepared file at the specified content path. If executable
  // is null, then preserve the file's existing mode.
  //
  async #replace (from: string,
                  to: file_path,
                  executable: boolean | null): Promise<void>
  {
    // By this point the caller has obtained the file that we want to
    // have at the destination. All that remains is to arrange for the
    // destination path to be usable and then perform the rename.
    //
    const segs = segments_of (to);
    const dir  = await this.#reach (segs.slice (0, -1), true);
    const path = join (dir, segs.at (-1) ?? "");
    const s    = await lstat_of (path);

    // Note that we allow a symbolic link at the destination. The rename
    // operates on the directory entry at this name and will replace the
    // link without opening its target.
    //
    // An actual directory is a different matter. Replacing it with a
    // regular file would require removing the directory first, possibly
    // along with contents we know nothing about. Refuse such a path and
    // leave dealing with it to the user.
    //
    if (s !== null && s.isDirectory () && !s.isSymbolicLink ())
      refuse ("blocked", path);

    // Note that a successful rename consumes the source path. From this
    // point on the file is at its destination, regardless of whether we
    // manage to finish preparing it there.
    //
    // We expect the source and destination to be on the same filesystem.
    // Keeping the staging directory underneath the installation directory
    // takes care of the usual case.
    //
    // @@ An installation directory could contain a mount point. In this
    //    case rename() can fail with EXDEV, even with all the directory
    //    checks having succeeded. For now such a layout is unsupported.
    //
    await rename (from, path);

    // Content files have a prescribed executable status. On the POSIX
    // platforms we account for this by setting the mode of the placed
    // file explicitly. This way the result doesn't depend on the mode
    // with which the staging file happened to have been created.
    //
    // Note that we set the whole mode here, so any additional permission
    // bits on the source file are discarded. Moving a file passes null
    // to preserve its existing mode.
    //
    // @@ A failure here leaves the contents at their final destination
    //    with a potentially incorrect mode. The caller must account for
    //    this when deciding whether the file needs any further work on
    //    the next attempt.
    //
    // @@ chmod() operates on the path again and follows a symbolic link
    //    if one has appeared there. Could we arrange to set the mode of
    //    the prepared file before renaming it into place?
    //
    if (executable !== null && this.#platform !== "win32")
      await chmod (path, executable ? 0o755 : 0o644);
  }

  #nofollow (): number
  {
    // On the POSIX platforms we can ask open() to fail if the last
    // component of the path is a symbolic link. This closes one of the
    // windows left by examining a file before opening it.
    //
    // On Windows Node doesn't expose an equivalent open flag, so all we
    // have there is the preceding lstat() check.
    //
    return this.#platform === "win32" ? 0 : constants.O_NOFOLLOW;
  }

  // Return true if removing the installation directory would remove the
  // home directory as well.
  //
  #contains_home (): boolean
  {
    // On Windows we have to account for the possibility that the two
    // paths spell a common directory using different case. For the
    // purposes of refusing removal, assuming case-insensitive names is
    // the conservative thing to do.
    //
    // @@ Filesystems on the other platforms need not be case-sensitive
    //    either. For now we make the usual platform-specific assumption.
    //
    const win  = this.#platform === "win32";
    const root = win ? this.root.toLowerCase () : this.root;
    const home = win ? this.#home.toLowerCase () : this.#home;

    // We are interested in the position of the home directory relative
    // to the installation directory.
    //
    // An empty relative path means the two directories are the same.
    // A relative path that doesn't start by going up to a parent
    // directory means the home directory is somewhere underneath the
    // installation directory.
    //
    // Note that a simple string prefix check wouldn't be sufficient.
    // For example, /home/user and /home/user2 have a common string
    // prefix without either directory containing the other.
    //
    // There is a further peculiarity on Windows in that relative() can
    // return an absolute path when the directories are on different
    // drives. Such a path naturally doesn't establish containment.
    //
    const r = relative (root, home);

    return r === "" || (!r.startsWith (`..${sep}`) && r !== ".." &&
                        !isAbsolute (r));
  }
}

// Return the individual components of a content path.
//
function
segments_of (p: file_path | directory_path): string[]
{
  // The content paths use / as the separator on all platforms. The
  // directory paths additionally have a trailing /, which would leave
  // an empty component at the end of the split.
  //
  // Note that this function relies on the validity of the content path
  // types. In particular, it doesn't attempt to deal with paths that
  // could escape the installation directory via a .. component.
  //
  return p.split ("/").filter ((s) => s !== "");
}

function
error_code (e: unknown): string | null
{
  // The system errors that Node gives us normally have a string code,
  // but there is nothing requiring an arbitrary exception to have one.
  //
  // Leave the code absent in this case. The original exception will
  // still be available to the caller as the cause of the failure.
  //
  return e instanceof Error && "code" in e && typeof e.code === "string"
    ? e.code
    : null;
}

// Return the directory segments of a state file relative to the
// installation directory, followed by its file name.
//
function
state_segments (n: state_name): [string[], string]
{
  // All the state names are relative to .xi/ and may themselves contain
  // directory components. Separate the last component so that the
  // caller can reach the containing directory using the normal directory
  // checks and then decide how to deal with the state file itself.
  //
  // Note that the state names are supplied by the installer. This is
  // merely the conversion to the representation used by the filesystem
  // traversal.
  //
  const segs = [".xi", ...n.split ("/")];
  const name = segs.pop () ?? n;

  return [segs, name];
}

function
to_error (e: unknown): tree_error
{
  // We already have a tree_error in the case of a refusal. Preserve it
  // since the caller may need to explain what is occupying the path and
  // preventing the operation from proceeding.
  //
  if (e instanceof refusal)
    return e.error;

  // Account for the remaining exceptions using the I/O error alternative.
  // The system error code, if available, allows the caller to recognize
  // failures that it knows how to deal with (for example, running out
  // of space).
  //
  // Keep the original exception for cases where the code doesn't tell
  // us enough about what happened.
  //
  return {kind: "io", code: error_code (e), cause: e};
}

function
make_file (f: FileHandle): tree_file
{
  // Once the file has been opened, we can perform the remaining
  // operations using the file handle. In particular, there is no need to
  // reach the file by name for every read and write.
  //
  // Note that replacing the file's directory entry elsewhere in the
  // program would leave this handle referring to the previously opened
  // file. The caller has to keep the lifetime of the handle within the
  // operation that is working on those contents.
  //
  // The tree_file contract uses the same result convention as the tree
  // itself. Arrange for operations that have no useful return value to
  // share the exception handling machinery.
  //
  const run = async (g: () => Promise<void>): Promise<tree_result<null>> =>
  {
    try
    {
      await g ();

      return {kind: "done", value: null};
    }
    catch (e)
    {
      return {kind: "failed", error: to_error (e)};
    }
  };

  return {
    read: async (offset, size): Promise<tree_result<Uint8Array>> =>
    {
      try
      {
        // The caller asks for a range of bytes in the file, which need
        // not correspond to what can be obtained with a single read()
        // call. In particular, a successful read may return fewer bytes
        // than we asked for without having reached the end of the file.
        //
        // Allocate the buffer for the entire range and keep reading into
        // its remaining portion until we have either obtained everything
        // the caller asked for or reached the end of the file.
        //
        const b = new Uint8Array (size);

        let n = 0;

        while (n < size)
        {
          // The first offset here is into the buffer and the second is
          // into the file. Both need to advance by the amount we have
          // already read.
          //
          // Note that we always specify the file position explicitly.
          // The result of reading this range doesn't depend on where a
          // previous operation on the same handle left its file position.
          //
          const r = await f.read (b, n, size - n, offset + n);

          // A zero-length read of a non-empty range indicates that we
          // have reached the end of the file. There is no point in
          // issuing another read at this position.
          //
          if (r.bytesRead === 0)
            break;

          n += r.bytesRead;
        }

        // The buffer may be larger than the amount of data we managed
        // to obtain. In particular, Uint8Array initializes the unread
        // portion to zeros, which we must not pass off as bytes that
        // came from the file.
        //
        // Return a view of the portion that was actually read. The caller
        // can decide whether a short result is acceptable for the range
        // it was trying to obtain.
        //
        return {kind: "done", value: b.subarray (0, n)};
      }
      catch (e)
      {
        // If we failed after reading some of the range, then the operation
        // still fails as a whole. The caller can retry the range without
        // having to establish how far the previous attempt got.
        //
        return {kind: "failed", error: to_error (e)};
      }
    },

    write: (offset, data) => run (async () =>
    {
      // As with reading, a successful write() call need not have dealt
      // with all the data that we passed to it.
      //
      // This is particularly significant here since the caller is likely
      // to account for the range as having been written once we report
      // success. So we must keep writing until the entire range has
      // been dealt with.
      //
      for (let n = 0; n < data.length; )
      {
        // Use explicit file positions so that the caller can write the
        // contents in whatever order it obtains them. There is no
        // requirement for successive writes to be adjacent in the file.
        //
        // Note that if a later write fails, the preceding part of the
        // range remains written. The caller can safely write the entire
        // range again when retrying the operation.
        //
        const w = await f.write (data, n, data.length - n, offset + n);

        // @@ We assume a successful write of a non-empty buffer makes
        //    some progress. Should probably account for a zero-byte
        //    write explicitly to avoid looping indefinitely if this
        //    assumption turns out to be wrong.
        //
        n += w.bytesWritten;
      }

      // Note that success here means all the bytes have been accepted
      // by the filesystem. It doesn't imply that they have reached
      // persistent storage. Any stronger guarantee would require
      // flushing the file at an appropriate point in the operation.
      //
    }),

    // Closing the handle can fail too, so expose its outcome using the
    // same convention as the other operations on the file.
    //
    close: () => run (() => f.close ()),
  };
}
