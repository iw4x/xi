import {
  is_directory_path,
  try_parse_removal,
} from "../../shared/content";

import type {
  directory_path,
  file_path,
  link_target,
  manifest_file,
  manifest_link,
  manifest_move,
  removal_path,
  sha256_digest,
} from "../../shared/content";

import type {
  content_file,
  owned_file,
  step,
} from "./content-state";

// Figure out what needs to be done to bring the IW4x part of an
// installation to the specified target.
//
// The somewhat interesting aspect of this is that we need to know what
// the installation will look like after applying the moves and removals
// before we can figure out which of the target's objects we actually need
// to download. So we essentially go through the motions of applying the
// manifests to an in-memory representation of the installation, recording
// what we would have done to the actual files as we go.
//
// Note that we need the results of a survey of the installation for this.
// The contents of a file on disk may have little to do with what we last
// installed there (the user could have replaced it, for example).
//
export interface plan_input
{
  readonly files:   readonly manifest_file[];
  readonly moves:   readonly manifest_move[];
  readonly removes: readonly removal_path[];

  // What we have a record of installing on a previous occasion. Note that
  // a file being in this list does not imply that it still exists.
  //
  readonly owned: readonly owned_file[];

  readonly links:       readonly manifest_link[];
  readonly owned_links: readonly manifest_link[];
  readonly disk_links:  ReadonlyMap<file_path, link_target>;

  // What we found at the paths that we were interested in for the purposes
  // of this plan. A null digest means that there is no file at the path.
  // A path for which we have no entry is one for which we have no such
  // information.
  //
  readonly disk: ReadonlyMap<file_path, sha256_digest | null>;

  readonly modes: ReadonlyMap<file_path, boolean>;
}

// The result of planning a commit. The steps are in the order in which
// they are to be performed and assume that all the objects listed here
// have been staged by the time we start performing them.
//
// The content is what we should have a record of owning once all the
// steps have been performed successfully.
//
export interface plan
{
  readonly steps:   readonly step[];
  readonly objects: readonly {readonly sha256: sha256_digest;
                              readonly size:   number}[];
  readonly content: readonly content_file[];
  readonly links:   readonly manifest_link[];
}

function
key (p: string): string
{
  // The content format treats paths that differ only in case as referring
  // to the same file. We need to use the same notion of path identity here,
  // including when installing on a case-sensitive filesystem.
  //
  // We keep the spelling of the path itself in the corresponding value
  // for when we need to do something with the file.
  //
  return p.toLowerCase ();
}

export function
plan_content (x: plan_input): plan
{
  const steps: step[] = [];

  // Let's keep two separate maps of the installation as we expect it to
  // look at any given point in the commit. The first is what will become
  // our record of the installation's content and the second is what we
  // expect to find on disk after performing the steps accumulated so far.
  //
  // We need both since knowing that we own a file tells us that we can
  // remove it, for example, but tells us very little about whether we
  // can use its contents. Conversely, knowing the digest of a file on
  // disk does not give us the right to remove it.
  //
  // Initially the former comes from the content record of the previous
  // installation and the latter from the survey. As we work through the
  // manifests, we make the corresponding changes to these maps so that
  // the next operation sees the effects of the preceding ones.
  //
  const owned = new Map<string, content_file> (
    x.owned.map ((f) => [key (f.path),
                         {path: f.path, size: f.size, sha256: f.sha256}]));

  const disk = new Map<string, sha256_digest | null> (
    [...x.disk].map (([p, d]) => [key (p), d]));

  const modes = new Map<string, boolean> (
    [...x.modes].map (([p, e]) => [key (p), e]));

  const owned_links = new Map<string, manifest_link> (
    x.owned_links.map ((l) => [key (l.path), l]));

  const links = new Map<string, link_target> (
    [...x.disk_links].map (([p, l]) => [key (p), l]));

  // Start with the moves. One use for these is to preserve a file across
  // a change in the layout of the installation without having to fetch
  // its contents again.
  //
  // We perform the moves before dealing with the target's files since
  // one of the files that we would otherwise have had to download may
  // end up at the right place as a result of a move.
  //
  for (const m of x.moves)
  {
    const o = owned.get (key (m.from));
    const d = disk.get (key (m.from));

    // There are two things we need to establish before we can arrange
    // for this move to take place. The source must belong to us and there
    // must actually be something on disk for us to move.
    //
    // The distinction is somewhat important here since the content
    // record tells us what was installed the last time around. The user
    // may have removed some of the entries since then, in which case
    // there is little we can do about moving them. If the destination
    // is needed by the target installation, we will take care of
    // populating it below.
    //
    // Since the source of a move could itself be a symbolic link, see
    // if we have an installed link at this path for which we've found
    // a corresponding link on disk.
    //
    const ol = owned_links.get (key (m.from));
    const dl = links.get (key (m.from));

    if (ol !== undefined && dl !== undefined)
    {
      steps.push ({kind: "move", from: ol.path, to: m.to});

      // Account for the move in much the same way as if it had already
      // taken place. From this point on, any consideration of either
      // path during planning should reflect where the entry will be
      // once the move has been executed.
      //
      // Note that we carry over the target we found on disk. The user
      // may have changed the link since we recorded it and the move
      // will naturally preserve whatever target the link currently has.
      //
      // There is another subtlety here in that moving a link to a
      // different directory may change what its target resolves to.
      // For the purposes of accounting for the move, though, we are
      // interested in the target as stored in the link. We will have
      // an opportunity to arrange for the desired link to be installed
      // when dealing with the destination below.
      //
      owned_links.delete (key (m.from));
      owned_links.set (key (m.to), {path: m.to, target: dl});

      // If we previously had a regular file at the destination, then
      // there won't be one there after the move. Forget any ownership
      // information associated with that file.
      //
      owned.delete (key (m.to));

      // Transfer our knowledge of the link's presence on disk to its
      // new location. Note that we keep the link in links and account
      // for the absence of a regular file at the destination in disk.
      // The latter should reflect what a subsequent file examination
      // of this path would yield after the move.
      //
      links.delete (key (m.from));
      links.set (key (m.to), dl);
      disk.set (key (m.to), null);

      continue;
    }

    // Couldn't arrange for this to be a move of a link. See if we have
    // enough information to arrange for it to be a move of a regular
    // file instead.
    //
    if (o === undefined || d === undefined || d === null)
      continue;

    // Use the spelling of the source path from the content record. The
    // manifest may have been written with a different spelling of the
    // same path in mind. For the destination we use the spelling requested
    // by the manifest.
    //
    steps.push ({kind: "move", from: o.path, to: m.to});

    // Now arrange for the rest of the planning to proceed as if we had
    // already performed this move.
    //
    // Note that the digest we associate with the destination is the one
    // we found at the source during the survey. In particular, if the
    // user has modified the file since we installed it, it is the
    // modified file that we are going to end up with at the destination.
    //
    // This distinction will become relevant below when we decide whether
    // the file at the destination can be used as is.
    //
    // @@ We carry over the size from the old content record here. If the
    //    file has been modified, this size may no longer correspond to
    //    the digest. Should the survey provide us with the size as well?
    //
    owned.delete (key (m.from));
    owned.set (key (m.to), {path: m.to, size: o.size, sha256: d});
    owned_links.delete (key (m.to));
    links.delete (key (m.to));

    // There is no longer going to be a file at the source and there is
    // going to be a file with the surveyed digest at the destination.
    // Keep this information even if neither path is of any further
    // interest to the target.
    //
    disk.set (key (m.from), null);
    disk.set (key (m.to), d);
  }

  // Next take care of the removals. The idea here is that a manifest may
  // specify a file or an entire directory that is no longer part of the
  // installation. In either case we can only remove files that we have
  // a record of owning.
  //
  // In particular, it should be possible to retire a directory that used
  // to contain some IW4x files without disturbing anything the user may
  // have put there in the meantime.
  //
  for (const r of x.removes)
  {
    if (!is_directory_path (r))
    {
      const o = owned.get (key (r));

      // Note that here we don't particularly care whether there is still
      // a file at this path. If there is one, we want it removed. In
      // either case we want to stop owning the path once the commit is
      // complete.
      //
      // The actual removal operation is expected to cope with the file
      // having already disappeared.
      //
      if (o !== undefined)
      {
        steps.push ({kind: "remove_file", path: o.path});

        owned.delete (key (r));
        disk.set (key (r), null);
      }

      const l = owned_links.get (key (r));

      if (l !== undefined)
      {
        steps.push ({kind: "remove_link", path: l.path});

        owned_links.delete (key (r));
        links.delete (key (r));
      }

      continue;
    }

    // A directory removal is a bit more involved since we don't keep a
    // record of owning directories as such. What we do know is which
    // files under this directory we own and from that we can figure out
    // which directories we may be able to get rid of.
    //
    // Note that a directory path has a trailing slash. This makes the
    // prefix comparison sufficient for establishing whether a file is
    // inside the directory (for example, removing main/iw4x/ won't pick
    // up a file under main/iw4x-old/).
    //
    // Take a snapshot of the matching entries since we are about to
    // remove them from the map.
    //
    const prefix = key (r);
    const under  = [...owned.values ()].filter (
      (o) => key (o.path).startsWith (prefix));
    const under_links = [...owned_links.values ()].filter (
      (l) => key (l.path).startsWith (prefix));

    const dirs = new Set<string> ();

    const gone = [
      ...under.map ((o) => ({path: o.path, link: false})),
      ...under_links.map ((l) => ({path: l.path, link: true})),
    ];

    for (const o of gone)
    {
      // Deal with the file in much the same way as we did with an
      // individual file removal above.
      //
      steps.push ({kind: o.link ? "remove_link" : "remove_file",
                   path: o.path});
      owned.delete (key (o.path));
      owned_links.delete (key (o.path));
      disk.set (key (o.path), null);
      links.delete (key (o.path));

      // Having arranged for this file to be removed, we may now be in a
      // position to remove its containing directory. And if we manage
      // to remove that directory, we may be in a position to remove its
      // parent, and so on up to the directory specified by the removal.
      //
      // So collect all these directories while we still have the path
      // of the file that was in them. We will arrange for their removal
      // once we have dealt with all the files.
      //
      const ss = o.path.split ("/");

      for (let n = ss.length - 1; n > 0; n--)
      {
        const d = `${ss.slice (0, n).join ("/")}/`;

        // Stop once we get to the directory that the manifest asked us
        // to remove. We know we are going up the same path so comparing
        // the lengths here is sufficient.
        //
        // We deal with this directory separately below, since we want
        // to try removing it even if we found no files under it that
        // belong to us.
        //
        if (d.length <= r.length)
          break;

        // We will likely arrive at the same directory from quite a few
        // files. Collect it once.
        //
        // @@ Should we be using the case-insensitive path identity here
        //    as well? Files with differently spelled directory prefixes
        //    could result in two removal steps for the same directory.
        //
        dirs.add (d);
      }
    }

    // Arrange for the directories to be removed starting at the bottom.
    // If we tried removing a parent before one of its subdirectories,
    // it would still be non-empty at the time we got to it and would
    // remain there for no good reason.
    //
    // We only need to order directories that are related in this way.
    // Sorting by the number of path components gives us the desired
    // order without having to reconstruct the directory hierarchy.
    //
    const deepest = [...dirs].sort (
      (a, b) => b.split ("/").length - a.split ("/").length);

    // Finally try removing the directory itself.
    //
    // Note that these are all attempts to remove empty directories.
    // We rely on the tree implementation to leave a directory alone
    // if there is still something in it. In particular, the presence
    // of a file that we don't own should prevent the removal of its
    // containing directory and, by extension, any of its parents.
    //
    // There may be empty subdirectories that we don't know about since
    // we had no record of owning files in them. We will leave those
    // alone for now.
    //
    for (const d of [...deepest, r])
    {
      const p = directory_of (d);

      if (p !== null)
        steps.push ({kind: "remove_directory", path: p});
    }
  }

  // At this point the model of the installation corresponds to what we
  // expect to have after performing all the moves and removals. We can
  // now figure out how to populate the paths requested by the target.
  //
  // A somewhat common case is to have the same contents installed at
  // several paths. If we already have these contents at one of the
  // paths, then it would be a waste to download the corresponding object
  // only to install it at another.
  //
  // And if we do have to download the object, we only need to use the
  // staged object to populate one of the paths. We can copy the file
  // installed at that path for the rest of them.
  //
  const sources = new Map<sha256_digest, file_path> ();

  // Do a separate pass over the target's files to find out which of
  // them we already have with the expected contents.
  //
  // The reason we do this separately is that a perfectly good source
  // for the contents of a file may appear much later in the manifest.
  // Had we done this as part of the loop below, we could have decided
  // to download an object before getting to the file from which we
  // could have copied it.
  //
  // Note that by restricting the potential sources to the target's own
  // files we know that we are not going to replace the contents of any
  // of these sources in the course of populating the target.
  //
  for (const f of x.files)
  {
    if (disk.get (key (f.path)) === f.sha256 && !sources.has (f.sha256))
      sources.set (f.sha256, f.path);
  }

  // Keep track of the objects that we will actually need from the CDN.
  // There is one entry per digest regardless of how many paths in the
  // target refer to the corresponding contents.
  //
  const objects = new Map<sha256_digest, number> ();

  for (const f of x.files)
  {
    // We are going to own this path once the commit is complete. This
    // is true even if we happen to find a file with the expected
    // contents already there and end up doing nothing to the file.
    //
    // Note that here we can use the information from the manifest
    // unconditionally since the rest of this iteration is concerned
    // with making sure that this is what we will actually have at the
    // path by the time the commit is complete.
    //
    owned.set (key (f.path), {path: f.path, size: f.size, sha256: f.sha256});
    owned_links.delete (key (f.path));

    // Bail out early if we already expect the file to have the right
    // contents. Note that the file may not actually be at this path
    // yet. We could have arranged for it to be moved here as part of
    // the plan, in which case the digest we find in the disk map is
    // the result of the changes we made to the map when we planned
    // the move above.
    //
    if (disk.get (key (f.path)) === f.sha256)
    {
      // There is still the question of whether the file has the
      // expected executable bit. It is quite conceivable that the
      // only change to a file between two releases of a component
      // is to make it executable. In this case the two manifests will
      // have identical digests for the file.
      //
      // Provided we have information about the mode of the file, we
      // can account for such a change with a separate step in the
      // plan without having to replace the file.
      //
      // @@ Do we ever get here without having established the mode
      //    of the file on a platform where it is relevant? If so,
      //    we may end up leaving the executable bit in the wrong
      //    state.
      //
      const e = modes.get (key (f.path));

      if (e !== undefined && e !== f.executable)
        steps.push ({kind: "mode", to: f.path, executable: f.executable});

      continue;
    }

    // See if we know of a path that will contain the desired contents
    // by the time we get to performing this step.
    //
    // It could be one of the paths we found in the preceding pass or
    // one that we have since arranged to populate from a staged object.
    // In either case the file will be there when we get to the copy
    // provided we perform the steps in the order in which we produce
    // them here.
    //
    const from = sources.get (f.sha256);

    if (from !== undefined)
      steps.push ({kind:       "copy",
                   from,
                   to:         f.path,
                   executable: f.executable});
    else
    {
      // There is no file we can use for these contents so we will have
      // to get the corresponding object and install it at this path.
      //
      // Note that we pass the executable flag of the destination to
      // the step in both cases. Two paths may have the same contents
      // with different requirements as far as this flag is concerned.
      //
      steps.push ({kind:       "place",
                   sha256:     f.sha256,
                   to:         f.path,
                   executable: f.executable});

      objects.set (f.sha256, f.size);

      // From this point on we can use this path as a source for any
      // other file with the same digest. The place step precedes any
      // copy step that we may produce as a result of this entry.
      //
      // In particular, this is what prevents us from producing another
      // place step for the same object.
      //
      sources.set (f.sha256, f.path);
    }

    // There is no need to reflect the placement in the disk map at
    // this point. The target has a single entry per path and so we are
    // not going to consult the map for this path again. As far as the
    // availability of its contents at other paths is concerned, this
    // information is now in the sources map.
    //
  }

  // Note that there may still be entries in the owned map that did not
  // come from the target's files. This is quite intentional in that we
  // retain ownership of an entry until a manifest asks us to remove it
  // or move it somewhere else.
  //
  // Say we installed a file in one release, stopped distributing it in
  // the next release, and decided to remove it altogether in a later
  // release. We will still need to know at that point that the file
  // belongs to us, which is why we carry its ownership information
  // through the intervening releases.
  //
  // Now deal with the links that the target installation is supposed
  // to have.
  //
  for (const l of x.links)
  {
    // It is perfectly possible for something that used to be a regular
    // file in an earlier release to become a symbolic link in the
    // target. Say we used to distribute two copies of a library under
    // different names and now distribute a single copy with a link
    // under the other name.
    //
    // From the point of view of the new content record, we will own
    // a link at this path once the installation is complete. So forget
    // any ownership information pertaining to a regular file there and
    // record the link in its place.
    //
    owned.delete (key (l.path));
    owned_links.set (key (l.path), l);

    // See if there is actually anything for us to do on disk. We may
    // already have a link with the desired target at this path, in
    // which case recording its ownership above is sufficient.
    //
    // Note that we compare the targets as they are stored in the
    // links. We are interested in whether the link has been created
    // as described by the manifest. Whether two different targets
    // happen to resolve to the same file at the moment is immaterial
    // here.
    //
    // In particular, the destination of an otherwise correct link may
    // not exist yet and will only come into existence as a result of
    // working through some of the other steps we've accumulated.
    // There is nothing about the link itself that we need to change
    // in this case.
    //
    if (links.get (key (l.path)) !== l.target)
      steps.push ({kind: "link", to: l.path, target: l.target});
  }

  // At this point the caller has enough information to arrange for
  // the necessary objects to be staged and to construct the commit
  // journal from the steps we've accumulated.
  //
  // Note that the new content record describes the installation as
  // we expect it to look once the entire journal has been worked
  // through successfully. It will only become the actual record of
  // installed content once the commit has completed.
  //
  return {
    steps,
    objects: [...objects].map (([sha256, size]) => ({sha256, size})),
    content: [...owned.values ()],
    links:   [...owned_links.values ()],
  };
}

// Obtain a directory path from one of the paths that we constructed
// while working out which directories to remove.
//
function
directory_of (d: string): directory_path | null
{
  // The path should already be valid since we constructed it from
  // successive leading components of a valid file path and added the
  // trailing slash. In the other case it came from a manifest removal
  // that we established was a directory path.
  //
  // We still need to establish this as far as the type system is
  // concerned since the result of constructing the path is just a
  // string. For now reuse the removal path parser for this.
  //
  // @@ A failure to parse the path here would suggest a problem with
  //    the way we construct these paths. Perhaps this should be a
  //    contract error?
  //
  const p = try_parse_removal (d);
  return p !== null && is_directory_path (p) ? p : null;
}

// Put an upper bound on how much of the commit journal we consider when
// putting together a batch of steps.
//
// @@ There is presumably some point beyond which making a batch larger
//    doesn't buy us much in terms of execution time. We may want to
//    revisit this value once we have some measurements from sufficiently
//    large installations.
//
const batch_limit = 4096;

// Describe the paths in the installation tree that a step depends on
// and those whose state it is going to change.
//
interface step_paths
{
  readonly reads:  readonly string[];
  readonly writes: readonly string[];
}

// Establish which paths in the installation tree are involved in
// executing a step.
//
function
paths_of (s: step): step_paths
{
  // Note that a write in this context is any operation that may change
  // the state of an entry at a particular path. For example, a move
  // changes what will be found at both the source and the destination
  // paths, so we consider both of them writes.
  //
  // A copy is a little different in that the source will still be there
  // after the step has been executed. We do, though, depend on its state
  // remaining unchanged for the duration of the copy.
  //
  // Note that the target of a symbolic link doesn't enter into this
  // calculation. Creating a link merely involves installing an entry
  // containing the target at the specified path. There may not even
  // be anything at the path to which the link will eventually resolve
  // by the time we execute the step.
  //
  switch (s.kind)
  {
    case "move":             return {reads: [], writes: [s.from, s.to]};
    case "remove_file":      return {reads: [], writes: [s.path]};
    case "remove_link":      return {reads: [], writes: [s.path]};
    case "remove_directory": return {reads: [], writes: [s.path]};
    case "place":            return {reads: [], writes: [s.to]};
    case "copy":             return {reads: [s.from], writes: [s.to]};
    case "mode":             return {reads: [], writes: [s.to]};
    case "link":             return {reads: [], writes: [s.to]};
  }
}

// Return true if writing to w would interfere with any of the paths
// touched by the steps we have already included in the batch.
//
// The dirs argument contains the subset of touched corresponding to
// directory paths (distinguished by the trailing directory separator).
//
function
conflicts (touched: ReadonlySet<string>,
           dirs: ReadonlySet<string>,
           w: string): boolean
{
  // The simplest case is where an earlier step does something with
  // exactly the same path. Say we have a step that copies a file from a
  // to b followed by one that removes a. We cannot allow the removal
  // to interfere with the copy, which is why touched includes the paths
  // that earlier steps merely read from.
  //
  if (touched.has (w))
    return true;

  // Things are somewhat more involved when directories are concerned
  // since the paths involved in two operations could be quite different
  // and still refer to overlapping parts of the installation tree.
  //
  // Say we have a step removing a/b/ and are considering adding a step
  // that places a file at a/b/c. We need to be able to recognize that
  // the directory containing the file is itself involved in an earlier
  // step.
  //
  // We can do this fairly cheaply by walking the directory components
  // of the path and looking up each of the resulting directory paths
  // in dirs. Note that we include the separator in the lookup since
  // this is how directory paths are represented in the journal.
  //
  for (let i = w.indexOf ("/"); i !== -1; i = w.indexOf ("/", i + 1))
  {
    if (dirs.has (w.slice (0, i + 1)))
      return true;
  }

  // We have to account for the same situation in the other direction.
  // That is, we may be considering a step that operates on a directory
  // underneath which some of the earlier steps operate on individual
  // entries.
  //
  // Say we have several steps removing files from a/b/ followed by a
  // step removing a/b/ itself. None of the directory lookups above will
  // necessarily have turned up anything since the earlier steps may
  // have only touched file paths.
  //
  // For now we deal with this case by going through the paths we've
  // accumulated and seeing if any of them are underneath the directory
  // in question. The trailing separator conveniently takes care of
  // distinguishing, for example, a/b/ from a/bc/.
  //
  // @@ If this turns out to be expensive, we could probably maintain
  //    information about the ancestors of the paths in touched as we
  //    go along and turn this into another lookup.
  //
  return w.endsWith ("/") && [...touched].some ((p) => p.startsWith (w));
}

// Find the end of the next batch of steps starting at from.
//
// Return the index of the first step that could not be accommodated
// in the batch, or the end of ss if we have exhausted the journal.
//
export function
batch_end (ss: readonly step[], from: number): number
{
  // As we work our way through the journal, accumulate information about
  // the parts of the installation tree that the steps we've accepted
  // will touch. We keep the directory paths in a separate set so that
  // checking for an operation on a containing directory doesn't involve
  // going through all the paths encountered so far.
  //
  const touched = new Set<string> ();
  const dirs    = new Set<string> ();

  let n = from;

  // Note that we consider a contiguous sequence of steps from the
  // journal. Once we encounter a step that we cannot accommodate, we
  // stop there and leave it for the next batch.
  //
  // There may well be steps further down the journal that would fit in
  // the current batch. Trying to pick them out would require accounting
  // for the dependencies introduced by all the steps we skipped in the
  // process.
  //
  for (; n < ss.length && n - from < batch_limit; n++)
  {
    const s = ss[n];

    if (s === undefined)
      break;

    // Do the comparisons without regard to case. In particular, we want
    // to recognize a dependency between two steps referring to the same
    // entry using different spellings of its path on a case-insensitive
    // filesystem.
    //
    // On a case-sensitive filesystem this may cause us to split a batch
    // that could otherwise have been executed together. For now this
    // seems preferable to having filesystem-specific batching semantics.
    //
    const ps     = paths_of (s);
    const writes = ps.writes.map ((p) => p.toLowerCase ());

    // See if any of the writes performed by this step would interfere
    // with what the earlier steps in the batch are doing.
    //
    // Note that we only examine the prospective writes here. A step
    // reading from a path written to by an earlier step can still be
    // admitted into the same batch.
    //
    // @@ If the intention is for the steps in a batch to be executable
    //    independently of their relative order in the journal, we will
    //    have to account for this dependency as well.
    //
    if (writes.some ((w) => conflicts (touched, dirs, w)))
      break;

    // Having decided to accommodate this step, account for all the paths
    // it will touch from the point of view of the subsequent steps.
    //
    // In particular, if this step reads from a path, then any subsequent
    // step attempting to change that path will have to go into another
    // batch. This is why we accumulate the reads here even though we
    // didn't examine them when deciding whether to admit the step above.
    //
    for (const p of [...ps.reads.map ((r) => r.toLowerCase ()), ...writes])
    {
      touched.add (p);

      if (p.endsWith ("/"))
        dirs.add (p);
    }
  }

  return n;
}
