import {
  classify_cdn,
  classify_tree,
} from "./classify";

import {
  format_content,
  format_journal,
  try_parse_content,
  try_parse_journal,
} from "./content-state";

import {
  batch_end,
  plan_content,
} from "./plan-content";

import {
  try_parse_link_target,
} from "../../shared/content";

import type {
  file_path,
  link_target,
  manifest,
  sha256_digest,
} from "../../shared/content";

import type {
  failure,
} from "../../shared/view";

import type {
  cdn,
  logger,
  target,
  tree,
  tree_result,
} from "../core/contract";

import type {
  journal,
  owned_content,
  owned_file,
  step,
} from "./content-state";

import type {
  plan,
} from "./plan-content";

// The IW4x engine which brings the IW4x portion of an installation to
// a target and which can finish doing so after an interrupted commit.
//
// The idea here is to figure out everything we need to do before we
// start changing the installation. We examine the files that are already
// there and pass what we have learned to plan_content() which, being a
// pure function, can figure out how to get from what we have to what the
// manifests describe without having access to the filesystem.
//
// We then obtain all the content needed to carry out the resulting plan.
// Up to this point we can abandon the operation and leave the installation
// as it was (with perhaps some partially downloaded objects which we can
// make use of on the next attempt).
//
// Once we start changing the installation we have to finish what we
// started. To this end we write down what we are about to do in
// .xi/commit.json before doing any of it. If we die somewhere in the
// middle, the next invocation can read this file and carry on.
//
// Note that there is a bit of a complication here in that we can die
// after carrying out a step but before recording the fact that we have
// done so. The individual steps must therefore be such that we can
// carry them out again (see carry_out() for details).
//

// What the engine needs in addition to the tree it is working on.
//
// The tree is passed to each operation since it identifies the particular
// installation on which we are operating.
//
export interface converge_deps
{
  readonly cdn: cdn;
  readonly log: logger;
}

// The result of an attempt to bring an installation to a target (or to
// finish bringing it to one).
//
// Note that a failed result can leave a commit in progress. In particular,
// we cannot assume that the installation is usable simply on the basis
// that the operation has returned.
//
export type converge_result =
  | {readonly kind: "done"}
  | {readonly kind: "cancelled"}
  | {readonly kind: "failed"; readonly failure: failure};

export type converge_progress =
  | {readonly step: "fetching"; readonly done: number; readonly total: number}
  | {readonly step: "finishing"; readonly total: number};

const objects_at_once = 64;

// An exception used to bail out of the engine with a result that we
// already know how to deal with at the operation boundary.
//
// There are quite a few places below where there is nothing useful we
// can do if a filesystem operation fails. Having to propagate its error
// explicitly through all the intermediate functions would make it rather
// difficult to see what we are actually trying to do.
//
// Note that this exception is private to this implementation. The caller
// gets the result with which we constructed it (see run() below).
//
class stop extends Error
{
  readonly result: converge_result;

  constructor (r: converge_result)
  {
    super (r.kind);
    this.result = r;
  }
}

// Return the value of a tree operation, bailing out of the engine if
// the operation failed.
//
function
value_of<value> (r: tree_result<value>): value
{
  // At this level there is normally little we can do about a filesystem
  // error. For example, if we cannot stat a file during the survey, then
  // we don't have enough information to decide what to do with it.
  //
  // In places where a particular error can be dealt with (for example,
  // during the replay of a place step), we examine the result before
  // passing it here.
  //
  if (r.kind === "failed")
    throw new stop ({kind: "failed", failure: classify_tree (r.error)});

  return r.value;
}

// Run an engine operation, converting the result with which it bailed
// out, if any, to the result of the operation itself.
//
async function
run (f: () => Promise<void>): Promise<converge_result>
{
  try
  {
    // Getting to the end of the function means that there is nothing
    // left for this invocation of the engine to do.
    //
    await f ();
    return {kind: "done"};
  }
  catch (e)
  {
    if (e instanceof stop)
      return e.result;

    // If we got some other exception, then we have presumably run into
    // something that the implementation did not account for. Let the
    // caller's exception handling machinery deal with that.
    //
    // In particular, turning such an exception into an ordinary failed
    // result here would lose the distinction between an error we know
    // how to report and a problem in the implementation itself.
    //
    throw e;
  }
}

// Return the manifests of the builds selected for the target.
//
// Note that we are fetching manifests by build id here. By the time we
// get here the selection of what constitutes the target has already been
// made and we can obtain the same manifests again regardless of what
// may have happened to the channels on the CDN in the meantime.
//
export async function
fetch_manifests (c: cdn,
                 t: target,
                 sig: AbortSignal): Promise<manifest[] | converge_result>
{
  const r: manifest[] = [];

  // Obtain the manifest of each build that makes up the target.
  //
  // For now we do this one at a time. The number of manifests involved
  // here is quite small and there isn't much to be gained by having to
  // deal with several outstanding requests at this point.
  //
  for (const b of t.builds)
  {
    const m = await c.manifest (b.component, b.build, sig);

    if (m.kind === "failed")
    {
      // There is little use for the manifests we have obtained so far
      // if we cannot obtain the rest. In particular, we cannot pass an
      // incomplete set to the planner since it would have no way of
      // knowing that some of the target's files are missing from it.
      //
      // Note that an aborted request is how the CDN client tells us that
      // the caller no longer wants the manifests.
      //
      return m.error.kind === "aborted"
        ? {kind: "cancelled"}
        : {kind: "failed", failure: classify_cdn (m.error)};
    }

    r.push (m.value);
  }

  return r;
}

// Return the files that Xi has recorded as belonging to the installation.
//
// If there is no record that we can make sense of, then assume we own
// none of the files currently in the installation. We can still figure
// out which of the files we need are already there by examining their
// contents.
//
async function
read_owned (t: tree, log: logger): Promise<owned_content>
{
  const text = value_of (await t.read_state ("content.json"));

  // There need not be a content record yet. For example, this will be
  // the case the first time we install IW4x into a freshly obtained copy
  // of the game.
  //
  if (text === null)
    return {files: [], links: []};

  const fs = try_parse_content (text);

  if (fs === null)
  {
    // We have a record but cannot make sense of it. It would be quite
    // dangerous to try to recover whatever ownership information we
    // can from such a record since we use this information to decide
    // which files we are entitled to remove.
    //
    // So proceed as if we had no record. The next successful commit
    // will write a new one for the files that we have established
    // belong to the target.
    //
    // Note that this may leave some files from previous installations
    // around. Without a usable ownership record we have no way of
    // establishing that we put them there in the first place.
    //
    log.warn ("unable to decode the installation's content record");
    return {files: [], links: []};
  }

  return fs;
}

// Establish the content of the files at the specified paths.
//
// A null digest means that there is no regular file at the corresponding
// path. The planner can use this information to decide whether some
// content it needs has to be obtained from elsewhere.
//
// We use the ownership record as a cache of the file's digest for files
// whose size and modification time have stayed the same since the record
// was written.
//
interface surveyed
{
  readonly disk:  Map<file_path, sha256_digest | null>;
  readonly modes: Map<file_path, boolean>;
  readonly links: Map<file_path, link_target>;
}

async function
survey (t: tree,
        paths: readonly file_path[],
        owned: readonly owned_file[]): Promise<surveyed>
{
  const r     = new Map<file_path, sha256_digest | null> ();
  const modes = new Map<file_path, boolean> ();
  const links = new Map<file_path, link_target> ();

  // We will potentially be looking up a record for every file in the
  // target. Index the records by their paths so that we don't have to
  // search through the ownership record for each file we examine.
  //
  const records = new Map (owned.map ((o) => [o.path, o]));

  for (const p of paths)
  {
    // The same path can be of interest to us for more than one reason.
    // For example, it can be a file in the target and at the same time
    // the source of a move.
    //
    // We only need to establish its content once for the purposes of
    // this survey.
    //
    if (r.has (p))
      continue;

    const s = value_of (await t.stat (p));

    // If there is no regular file at this path, then there is no file
    // content here that we can make use of.
    //
    // Note that we record this fact explicitly. The resulting map is
    // supposed to describe every path that the planner asked us to
    // examine, including those at which we found no file.
    //
    if (s.kind !== "file")
    {
      r.set (p, null);

      const l = s.kind === "link" ? try_parse_link_target (s.target) : null;

      if (l !== null)
        links.set (p, l);

      continue;
    }

    const o = records.get (p);

    // Can we get away without reading the file?
    //
    // If we have a record of the file and it appears to be the same
    // file as the one we recorded at the end of the previous commit,
    // then use the digest from that record.
    //
    // This is fairly significant for the usual update where most of
    // the game's files will have stayed the same. Without this we
    // would have to read potentially several gigabytes of data every
    // time we wanted to establish that there is little to do.
    //
    // Note that having an ownership record for a file does not by
    // itself tell us anything about its current content. The user may
    // have replaced the file since we last looked at it.
    //
    // @@ This assumes that a modification we are interested in detecting
    //    will change either the size or the modification time of the file.
    //    Presumably this is an acceptable assumption for an ordinary
    //    update. A verification operation may want to establish the
    //    actual digest regardless of what we have recorded here.
    //
    const trusted = o !== undefined && o.size === s.size &&
                    o.mtime_ms === s.mtime_ms;

    r.set (p, trusted ? o.sha256 : value_of (await t.hash (p)));

    if (s.executable !== null)
      modes.set (p, s.executable);
  }

  return {disk: r, modes, links};
}

// Bring the IW4x files in the tree to the state described by the
// specified manifests.
//
// Report the amount of content staged out of the total amount of content
// that we have established we need for this particular convergence.
//
// Note that this function expects any outstanding commit to have been
// recovered before it is called. The ownership record and the files
// currently in the tree should describe an installation from which we
// can start planning anew.
//
export function
converge (deps: converge_deps,
          t: tree,
          ms: readonly manifest[],
          sig: AbortSignal,
          report: (p: converge_progress) => void)
  : Promise<converge_result>
{
  return run (async () =>
  {
    // First figure out what we have to work with.
    //
    // The manifests describe what we want to have at the end of the
    // operation. The ownership record describes what we were responsible
    // for putting there on the previous invocation. Neither tells us
    // what is actually in the installation at the moment.
    //
    // For example, the user may have removed a file that is still in
    // the ownership record. Conversely, a file that we have never
    // installed may already be there with precisely the content we
    // need.
    //
    const owned = await read_owned (t, deps.log);
    const files = ms.flatMap ((m) => m.files);
    const links = ms.flatMap ((m) => m.links);
    const moves = ms.flatMap ((m) => m.moves);
    const mine  = new Set ([...owned.files, ...owned.links].map (
      (o) => o.path.toLowerCase ()));

    // In addition to the paths of the files that the target wants us
    // to have, we need to examine the sources of the moves that it
    // specifies.
    //
    // The idea behind a move is that we may already have the content
    // we need under its old name. There is little point in obtaining
    // it from the CDN again if we can make use of the file that we
    // have installed previously.
    //
    // Note that a move is only of interest to us if we own the file
    // at its source. There may be a file with this name that the user
    // put there for some unrelated purpose and we have no business
    // moving it out of the way on account of a move in a manifest.
    //
    // We compare the ownership paths without regard to case, consistent
    // with the interpretation of installation paths by the planner.
    //
    const sources = moves
      .map ((m) => m.from)
      .filter ((p) => mine.has (p.toLowerCase ()));

    // Establish what content is available at the paths that the
    // planner may be able to make use of.
    //
    // There is no need to survey a path simply on account of it being
    // in a removal. Whether we are entitled to remove it can be
    // established from the ownership information.
    //
    const surveyed = await survey (
      t,
      [...files, ...links].map ((f) => f.path).concat (sources),
      owned.files);

    // At this point we should have everything the planner needs to
    // figure out what to do with the installation.
    //
    // Note that the plan is based on what we have just observed in
    // the tree. We expect to be able to carry it out against the same
    // tree once we have obtained the objects it requires.
    //
    // @@ There can be quite some time between examining the files above
    //    and actually doing something with them below. What should we do
    //    if the user changes one of the files in the meantime? For now
    //    the assumption appears to be that the installation is left
    //    alone for the duration of the operation.
    //
    const p = plan_content ({files,
                             moves,
                             removes:     ms.flatMap ((m) => m.removes),
                             owned:       owned.files,
                             disk:        surveyed.disk,
                             modes:       surveyed.modes,
                             links,
                             owned_links: owned.links,
                             disk_links:  surveyed.links});

    // Obtain all the objects that we will need before doing anything
    // to the installation proper.
    //
    // In particular, we don't want to move an existing file out of
    // the way only to discover that we cannot obtain its replacement.
    // If we fail somewhere in this part of the operation, then the
    // installation is still in the state in which we found it.
    //
    // Note that the total here is the size of the objects required by
    // the plan. Some of their content may already be in the staging
    // area from a previous attempt and the CDN client can account for
    // that as it resumes obtaining the object.
    //
    const total = p.objects.reduce ((n, o) => n + o.size, 0);
    let done    = 0;

    // Report the total as soon as we know it, including in the case
    // where there is nothing to download. The caller only learns how
    // much content is needed once we have examined the installation
    // and come up with a plan for it.
    //
    report ({step: "fetching", done, total});

    // The CDN reports progress in terms of an individual object, which
    // may be one of several objects being downloaded at the same time.
    // Keep the last reported byte count for each such object separately
    // from the byte count of the objects we are done with.
    //
    const flight = new Map<sha256_digest, number> ();
    const first: {failed: Error | null} = {failed: null};

    // Recalculate the overall progress every time we hear from one of
    // the downloads. Note that the progress on an individual object
    // need not be monotonically increasing (we may have to discard
    // some of what we downloaded and fetch it again).
    //
    const progress = (): void =>
    {
      let n = done;

      for (const b of flight.values ())
        n += b;

      report ({step: "fetching", done: n, total});
    };

    // Hand the objects to the CDN, objects_at_once of them at a time.
    //
    const fetch_object = async (o: plan["objects"][number]): Promise<void> =>
    {
      const d = o.sha256;

      try
      {
        const path = value_of (await t.staging (d));

        // We don't yet know how much of this object we have on disk.
        // The CDN will establish this and account for it when it starts
        // reporting progress.
        //
        flight.set (d, 0);

        const r = await deps.cdn.object (d, o.size, path, sig, (n) =>
        {
          flight.set (d, n);
          progress ();
        });

        // The download is no longer in progress, irrespective of how
        // it ended. If it succeeded, we will account for the entire
        // object in done below.
        //
        flight.delete (d);

        if (r.kind === "failed")
        {
          throw new stop (r.error.kind === "aborted"
            ? {kind: "cancelled"}
            : {kind: "failed", failure: classify_cdn (r.error)});
        }

        // Now that we have the object in its entirety and the CDN has
        // verified it, move its contribution to the overall progress
        // into done. Note that we do this even if the CDN didn't have
        // to fetch anything for this object.
        //
        // There must be no progress report between removing the object
        // from flight above and accounting for it here. Otherwise we
        // would briefly appear to have lost an entire object's worth
        // of progress every time a download completes.
        //
        done += o.size;
        progress ();
      }
      catch (e)
      {
        // Record the failure here and let the other downloads finish.
        // If we let the exception propagate through Promise.all(),
        // then we could end up returning to the caller with some of
        // the downloads still writing into the staging area. By then
        // the caller may already be doing something with that area.
        //
        // Note that removing the object from flight does not mean
        // that whatever we managed to download of it has been lost.
        // The CDN may be able to use it on the next invocation.
        //
        // Keep the first failure. In particular, if several downloads
        // fail as a result of the same underlying problem, there is
        // little sense in having the last one to finish determine
        // what we report to the caller.
        //
        flight.delete (d);
        first.failed ??= e instanceof Error ? e : new Error (String (e));
      }
    };

    // Make a copy of the objects that are left for us to fetch. We will
    // gradually consume this copy as the objects get assigned to the
    // download operations, leaving the plan itself intact.
    //
    const queue = [...p.objects];

    // The objects can vary quite considerably in size, so statically
    // dividing them among a fixed number of download operations could
    // result in a fairly uneven distribution of work. Say one operation
    // gets through all its objects relatively quickly and another happens
    // to have been assigned several particularly large objects. We would
    // end up waiting for the latter with part of the download capacity
    // sitting idle.
    //
    // So have each operation take another object from a common queue as
    // soon as it finishes fetching its current object.
    //
    const drain = async (): Promise<void> =>
    {
      // Check for a failure before taking another object from the queue.
      // Note that by the time one of the downloads fails, there may be
      // several others already in progress. We leave those operations
      // to finish and prevent them from picking up any more work once
      // the failure has been recorded.
      //
      while (first.failed === null)
      {
        // Note that there is no suspension point between checking for
        // failure and taking the object out of the queue. By the time
        // we get to the await below, the object has already been removed
        // and another invocation of drain() will get the next one.
        //
        // @@ If we end up dealing with a large enough number of objects,
        //    it may make sense to maintain an index into the original
        //    array to avoid the cost of repeatedly shifting its contents.
        //
        const o = queue.shift ();

        if (o === undefined)
          return;

        await fetch_object (o);
      }
    };

    // Start as many invocations of drain() as we are prepared to have
    // concurrent object downloads. If there are fewer objects than that,
    // then there is little sense in starting operations that will find
    // an empty queue as soon as they get going.
    //
    // Each invocation may fetch any number of objects over its lifetime
    // but will have at most one fetch in progress at any given time. In
    // other words, it is the number of drain() invocations that gives
    // us the upper bound on the number of concurrent object downloads.
    //
    // Assuming fetch_object() records its failures in first.failed,
    // waiting for all the invocations to finish here means that there
    // won't be any outstanding downloads by the time we proceed.
    //
    await Promise.all (Array.from (
      {length: Math.min (objects_at_once, queue.length)}, drain));

    // Now that all the downloads have returned, we can propagate the
    // failure without having to worry about any of them still using
    // the staging area.
    //
    if (first.failed !== null)
      throw first.failed;

    // We now have all the content necessary to carry out the plan and
    // can start changing the installation.
    //
    // Note that from this point on we have to finish the commit, if
    // necessary on the next invocation. In particular, we don't pass
    // the cancellation signal to commit().
    //
    // The journal will contain everything needed to finish the commit
    // without having to consult the manifests again. This is useful
    // since we may have to recover the installation at a time when the
    // CDN is inaccessible.
    //
    // @@ Should we check sig.aborted here? As things stand, a cancellation
    //    that arrives after the last successful object request (or a
    //    cancellation of an operation that requires no objects) need
    //    not be observed before we start committing.
    //
    if (p.steps.length !== 0)
      report ({step: "finishing", total});

    await commit (t, {done:    0,
                      steps:   p.steps,
                      content: p.content,
                      links:   p.links});
  });
}

// Finish an outstanding commit in the specified tree, if any.
//
// We do this using the journal that the previous invocation left behind.
// In particular, we don't need to know which target the caller would
// like to bring the installation to now.
//
export function
recover (t: tree): Promise<converge_result>
{
  return run (async () =>
  {
    const text = value_of (await t.read_state ("commit.json"));

    // If there is no journal, then there is no commit for us to
    // recover. This will be the usual case when opening an installation.
    //
    if (text === null)
      return;

    const j = try_parse_journal (text);

    // Note that a journal we cannot decode is quite different from
    // an ownership record we cannot decode (see read_owned() above).
    //
    // The presence of the journal means that we may have already
    // changed some of the files in the installation. In particular,
    // we may have moved a file whose new location has yet to be
    // recorded in content.json.
    //
    // We cannot establish where we are in the commit without being
    // able to read the journal. Fail here and leave it in place.
    //
    if (j === null)
      throw new stop ({kind:    "failed",
                       failure: {code: "XI-3002", class: "other"}});

    // From here on there is no distinction between carrying out a
    // commit for the first time and finishing one that was interrupted.
    // The journal tells commit() where to pick up.
    //
    await commit (t, j);
  });
}

// Carry out the part of the commit described by the journal that has
// yet to be recorded as done.
//
// Once all the steps have been accounted for, write the ownership record
// for the resulting installation and discard the journal.
//
async function
commit (t: tree, j: journal): Promise<void>
{
  // Before doing anything to the files in the installation, make sure
  // that we have recorded what we are about to do.
  //
  // In the case of recovery this will more or less amount to writing
  // back the journal that we have just read. Keeping the write here
  // means that the rest of this function can assume the journal is
  // in place regardless of how we got here.
  //
  // Note that we rely on the implementation of write_state() to provide
  // the necessary guarantees when replacing a state file. We must be
  // able to read a complete journal after an interruption of any of
  // the writes below.
  //
  value_of (await t.write_state ("commit.json", format_journal (j)));

  // The done member is the number of steps that we have recorded as
  // having been carried out. In particular, it is also the index of
  // the first step that may still need doing.
  //
  // There need not be any such steps. For example, we may have died
  // after recording the last step as done but before getting around
  // to writing content.json.
  //
  for (let i = j.done; i < j.steps.length;)
  {
    const e = batch_end (j.steps, i);

    for (let k = i; k < e; k++)
    {
      const s = j.steps[k];

      // Note that the step may already have been carried out by the
      // previous invocation. There is a window between carry_out()
      // returning successfully and the corresponding write_state()
      // completing in which we can die.
      //
      // It is the responsibility of carry_out() to deal with finding
      // the tree in the state in which the step would have left it.
      //
      // @@ Can s actually be undefined here? The journal is either
      //    constructed from a plan or obtained from try_parse_journal(),
      //    and we are indexing it within its length. If both sources
      //    guarantee a dense array, then presumably an absent step
      //    should be treated as a contract violation.
      //
      if (s !== undefined)
        await carry_out (t, s);
    }

    // Record the batch as done only after we have finished carrying
    // out its steps.
    //
    // If either a step or this write fails, then leave the journal at
    // the last position we have managed to record. The next invocation
    // will start there and potentially carry out the steps of the same
    // batch again.
    //
    // Note that we always write the complete journal. We need all of
    // it to be available until we have finished establishing the
    // ownership record below.
    //
    value_of (await t.write_state ("commit.json",
                                   format_journal ({...j, done: e})));
    i = e;
  }

  // Now that we have carried out the plan, establish what we are going
  // to record as belonging to the resulting installation.
  //
  // The journal has the content information from the plan but it could
  // not possibly have the final modification times of all the files.
  // For example, the time of a file that we place during the commit
  // depends on what the filesystem does when we place it.
  //
  // Obtain these times now so that the next survey can potentially
  // make use of the recorded digests.
  //
  const content: owned_file[] = [];

  for (const f of j.content)
  {
    const s = value_of (await t.stat (f.path));

    // There may be files in this list that we have carried forward
    // from the previous ownership record without doing anything to
    // them during this commit. If such a file has disappeared, then
    // there is no reason to carry its ownership information forward
    // again.
    //
    // Note that we only obtain the modification time here. The content
    // information comes from the plan which, in turn, relies on what
    // we established during the survey and what the commit was
    // supposed to have done.
    //
    // @@ If a file that we have just placed is missing here, should we
    //    fail the commit? At the moment we cannot distinguish this case
    //    from a previously owned file that the user has removed and
    //    that we no longer need.
    //
    // @@ There is a similar question about recording the modification
    //    time of a file whose content has changed since we last
    //    established its digest. Doing so could cause the next survey
    //    to trust a digest that no longer describes the file.
    //
    if (s.kind === "file")
      content.push ({...f, mtime_ms: s.mtime_ms});
  }

  // Publish the ownership record before removing the journal.
  //
  // If we die after writing content.json but before removing
  // commit.json, then the next invocation will find a journal with
  // all its steps recorded as done. It will go through the above
  // procedure again and write the ownership record once more.
  //
  // If we were to remove the journal first and then die, we would
  // have no way of establishing that the ownership record still
  // needed to be written for the changes we have already made.
  //
  value_of (await t.write_state ("content.json",
                                 format_content ({files: content,
                                                  links: j.links})));

  // Once the ownership record is in place we no longer need the
  // journal. Its absence is what tells recover() that there is no
  // unfinished commit in this tree.
  //
  value_of (await t.remove_state ("commit.json"));

  // We can now get rid of whatever is left in the staging area.
  //
  // Note that if we die somewhere in here, the installation itself
  // has already been committed. There may simply be some content
  // left in the staging area that we no longer need.
  //
  // @@ Should failure to clear the staging area be a failure of the
  //    convergence at this point? The installation has already been
  //    committed and there is no journal left for recover() to act on.
  //
  value_of (await t.clear_staging ());
}

// Carry out one step of a commit, potentially for the second time.
//
// We cannot tell from the journal alone whether a step has been carried
// out. We only know whether we have managed to record the fact that it
// has been carried out.
//
// Where necessary, examine the state in which we find the files to
// establish whether there is anything left for us to do.
//
async function
carry_out (t: tree, s: step): Promise<void>
{
  switch (s.kind)
  {
    case "move":
    {
      // Consider what happens if we die immediately after moving
      // the file but before recording the step as done.
      //
      // On the next invocation we will try to carry out the same
      // move, except that the file will no longer be at its old
      // location. If we find it at its new location, then we can
      // consider the move to have been done.
      //
      const from = value_of (await t.stat (s.from));

      if (from.kind !== "file" && from.kind !== "link")
      {
        const to = value_of (await t.stat (s.to));

        // Note that here we establish that there is a file at the
        // destination. The step does not give us the digest of the
        // file that we expect to find there.
        //
        // @@ Presumably this is sufficient as long as the installation
        //    has not been touched since we started the commit. Would
        //    it make sense to include the expected digest in the move
        //    step so that we can establish that it is the file we
        //    moved there?
        //
        if (to.kind === "file" || to.kind === "link")
          return;
      }

      // Either the source is still there or we couldn't establish
      // that the move has already been carried out. Let move()
      // perform the operation and diagnose any problems with the
      // state in which it finds the files.
      //
      value_of (await t.move (s.from, s.to));
      return;
    }

    case "remove_file":
      // In the case of a removal, the state we are trying to
      // establish is the absence of the file. If we have already
      // removed it on the previous invocation, then there is
      // nothing left to do.
      //
      // Note that we rely on remove_file() to deal with this case
      // successfully.
      //
      value_of (await t.remove_file (s.path));
      return;

    case "remove_link":
      value_of (await t.remove_link (s.path));
      return;

    case "remove_directory":
      // Much like the file removal above, except here we are trying
      // to establish the absence of a directory. The tree operation
      // must be prepared to find that the directory has already
      // been removed.
      //
      // Note that the question of whether we are entitled to remove
      // this directory has already been dealt with by the planner.
      //
      value_of (await t.remove_directory (s.path));
      return;

    case "place":
    {
      // Placing an object can consume its file in the staging area.
      // As a result, if we die after placing the object but before
      // recording the step as done, then the next attempt to place
      // it may fail with ENOENT.
      //
      // Try to place the object first. For a step that has yet to be
      // carried out we have no reason to examine the destination
      // beforehand.
      //
      const r = await t.place (s.sha256, s.to, s.executable);

      // If the failure is consistent with the object having already
      // been placed, then see whether we have the expected content
      // at the destination.
      //
      // Note that ENOENT can mean quite a few things in this context
      // and we cannot assume on the basis of this error alone that
      // the step has been carried out. Checking the digest lets us
      // establish that we have the content that we were supposed to
      // put there.
      //
      // @@ Does finding the expected content at the destination tell
      //    us that the whole step has been carried out? Depending on
      //    how place() is implemented, we may have died after putting
      //    the file there but before setting its executable bit.
      //
      if (r.kind === "failed" && r.error.kind === "io" &&
          r.error.code === "ENOENT" &&
          value_of (await t.hash (s.to)) === s.sha256)
        return;

      // Either the object was placed successfully or we couldn't
      // establish that it has been placed already. In the latter
      // case report the original error (assuming we didn't encounter
      // an error of our own trying to hash the destination above).
      //
      value_of (r);
      return;
    }

    case "copy":
      // A copy leaves the source available for another attempt, so
      // there is no need to establish here whether the step has
      // already been carried out.
      //
      // If we have died after copying the file, then we can copy it
      // again. This relies on copy() being able to replace a file at
      // the destination left there by the previous attempt.
      //
      // Note that we rely on the ordering of the steps in the plan
      // to keep the source available until we have recorded this
      // step as done.
      //
      value_of (await t.copy (s.from, s.to, s.executable));
      return;

    case "mode":
      // There is no need to establish whether we have already carried
      // out this step. The executable member specifies the state the
      // executable bit should be in upon completion of the operation
      // and setting it to the same value a second time has the desired
      // effect.
      //
      value_of (await t.set_mode (s.to, s.executable));
      return;

    case "link":
      value_of (await t.link (s.to, s.target));
      return;
  }
}
