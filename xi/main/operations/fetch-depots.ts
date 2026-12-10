import {
  createHash,
} from "node:crypto";

import {
  classify_steam,
  classify_tree,
} from "./classify";

import {
  format_depot_journal,
  format_kept_manifest,
  manifest_state,
  try_parse_depot_journal,
  try_parse_kept_manifest,
  try_parse_steam_manifest,
} from "./depot-state";

import {
  multiplayer_app,
} from "./depots";

import type {
  depot_chunk,
  depot_file,
  depot_manifest,
  depot_progress,
} from "./depot-state";

import type {
  file_path,
} from "../../shared/content";

import type {
  failure,
} from "../../shared/view";

import type {
  depot_plan,
  session_id,
  steam,
  steam_error,
  steam_result,
  tree,
  tree_file,
  tree_result,
} from "../core/contract";

// The depot phase of the download.
//
// The way we download MW2 is by fetching individual chunks of the files
// described by its depot manifests and writing them at their respective
// offsets into files that we size beforehand. As we go, we keep a journal
// of what has made it into the installation so that, for example, stopping
// the download halfway through a large file doesn't mean having to fetch
// that file from scratch the next time around.
//
// We do this in two steps. Before we start writing any of the game files,
// we need to establish how much of the game we already have (which may be
// quite a bit if we are resuming an installation). The download operation
// can then use this information when checking the available disk space
// before asking us to fetch the rest.
//
// Note that we request all the depots through the multiplayer app, including
// those that it borrows from the single player app. From Steam's perspective,
// the app we are installing is the multiplayer one.
//
export interface depot_deps
{
  readonly steam: steam;
}

// The ways in which we can stop short of completing the depot phase.
//
// We leave the interpretation of these to the download operation. In
// particular, being rate limited has a somewhat different meaning to the
// rest of the installer since we may be able to carry on with the same
// installation once Steam lets us make requests again.
//
export type depot_end =
  | {readonly kind: "cancelled"}
  | {readonly kind: "rate_limited"}
  | {readonly kind: "failed"; readonly failure: failure};

// What we have of a particular version of a depot.
//
// For a file that we have finished, remembering its size is sufficient
// for the purposes of resuming the download. For a file that we are still
// working on, we have to remember which of its chunks we have written.
//
// Note that the chunk numbers are indices into the file's chunk array in
// the manifest. They only make sense in the context of that manifest,
// which is why we keep its gid here.
//
interface depot_done
{
  readonly gid:      string;
  readonly finished: Map<file_path, number>;
  readonly partial:  Map<file_path, Set<number>>;
}

// The result of preparing the depot phase, which we subsequently pass to
// fetch_depots() once the download operation is satisfied that we have
// enough space to proceed.
//
// Note that fetching will modify the journal in place as the chunks make
// it into the installation.
//
export interface prepared
{
  readonly manifests: readonly depot_manifest[];
  readonly journal:   Map<number, depot_done>;

  // The total size of the files that we are going to install and how
  // many of those bytes we have established we already have.
  //
  // Note that these are the sizes of the uncompressed file contents. In
  // particular, the difference between the two is the amount of file
  // content still missing and need not correspond to the amount of data
  // that we will actually receive from Steam.
  //
  readonly total: number;
  readonly done:  number;
}

// Steam's EResult for an explicit rate limit.
//
// We only treat a failure as a rate limit if Steam actually says it is
// one. There are quite a few other reasons why we might be unable to
// obtain a manifest or a chunk, and there is little point in making the
// user wait for a rate limit to expire in those cases.
//
const rate_limit_exceeded = 84;

// How many chunks of a single file we allow ourselves to work on at the
// same time.
//
// Since we know where in the file each chunk belongs, there is no need
// to wait for one chunk to arrive before requesting the next one. We do,
// of course, want to put a limit on how much of the file we can have in
// flight at any one time.
//
const parallel_chunks = 8;

// How many more attempts we make at fetching a chunk after the initial
// attempt has failed (so three attempts in total).
//
const chunk_retries   = 2;

// How often we save the journal during the download of a file.
//
// Saving it after every chunk would mean rewriting what could be a fairly
// substantial document for each relatively small piece of data that we
// write. We settle for saving it periodically and again when we finish
// the file.
//
const journal_every   = 64;

// A way of getting out of the depot phase from somewhere deep inside its
// implementation.
//
// Most of what we do here involves asking either Steam or the tree to do
// something for us, any of which may fail. Since there is usually nothing
// useful we can do about such a failure at the point where it occurs, we
// unwind to the boundary of the phase, where ended() turns the exception
// back into a result.
//
// Keep this exception private to the implementation.
//
class stop extends Error
{
  readonly end: depot_end;

  constructor (e: depot_end)
  {
    super (e.kind);
    this.end = e;
  }
}

function
value_of<value> (r: tree_result<value>): value
{
  // There is generally little sense in proceeding with the depot phase
  // if we couldn't perform one of the file system operations it depends
  // on. Classify the failure here and let it make its way out through
  // whatever cleanup the caller has arranged.
  //
  if (r.kind === "failed")
    throw new stop ({kind: "failed", failure: classify_tree (r.error)});

  return r.value;
}

function
steam_value_of<value> (r: steam_result<value>): value
{
  // Much the same as value_of() above except that a Steam operation can
  // have been cancelled. In this case we have been asked to stop and
  // need to preserve that fact all the way back to the caller of the
  // depot phase.
  //
  switch (r.kind)
  {
    case "done":      return r.value;
    case "cancelled": throw new stop ({kind: "cancelled"});
    case "failed":    throw new stop (end_of (r.error));
  }
}

function
end_of (e: steam_error): depot_end
{
  // Recognize the rate limit before passing the error through the usual
  // Steam error classification since the download operation needs to
  // know about it as such.
  //
  return e.kind === "eresult" && e.eresult === rate_limit_exceeded
    ? {kind: "rate_limited"}
    : {kind: "failed", failure: classify_steam (e)};
}

async function
ended<value> (f: () => Promise<value>): Promise<value | depot_end>
{
  // Both parts of the depot phase use exceptions internally to get out
  // of the work they are doing. Here we convert the exceptions that we
  // have thrown for this purpose back into the results that the download
  // operation expects.
  //
  // Note that we leave any other exception alone. If, for example, we
  // discover somewhere that the state passed to us is inconsistent with
  // what we expect, we would like the exception to make it to whoever is
  // responsible for dealing with such things.
  //
  try
  {
    return await f ();
  }
  catch (e)
  {
    if (e instanceof stop)
      return e.end;

    throw e;
  }
}

function
sha1 (data: Uint8Array): string
{
  // This is the digest that Steam gives us for a chunk's contents in
  // the depot manifest. We use it when trying to establish which chunks
  // of an existing file we already have.
  //
  return createHash ("sha1").update (data).digest ("hex");
}

function
format (j: ReadonlyMap<number, depot_done>): string
{
  // During the download we want to be able to tell whether we have a
  // particular chunk without having to search through everything we
  // have downloaded so far. This is why we keep the journal in maps
  // and sets internally.
  //
  // The on-disk representation of the same information is in terms of
  // arrays. Make a copy in that representation here, leaving the live
  // journal alone (which the download may still be adding to).
  //
  // Note that the chunks of a file may be downloaded in any order
  // and this will be reflected in the iteration order of the set.
  // For the purposes of the on-disk journal, it seems more natural
  // to have the chunk numbers in ascending order. This way two
  // downloads that have made the same progress on a file will end
  // up with the same representation of that progress irrespective
  // of the order in which the chunks happened to arrive.
  //
  const ds: depot_progress[] = [...j].map (([depot, d]) => ({
    depot,
    gid:      d.gid,
    finished: [...d.finished].map (([path, size]) => ({path, size})),
    partial:  [...d.partial].map (([path, cs]) => ({
      path,
      chunks: [...cs].toSorted ((a, b) => a - b),
    })),
  }));

  return format_depot_journal (ds);
}

// Return the manifest for the specified version of the depot, fetching
// it from Steam and keeping a copy in the installation if necessary.
//
async function
manifest_of (deps: depot_deps,
             t: tree,
             ss: session_id,
             p: depot_plan,
             sig: AbortSignal): Promise<depot_manifest>
{
  // The manifest we need is identified by the depot number and the
  // manifest gid, both of which we already know from the depot plan.
  // Since the contents of such a manifest are fixed, we can reuse one
  // that we fetched on a previous run of the installer.
  //
  // This is useful in particular when resuming a download since there
  // is a good chance that we have fetched every manifest before we
  // started downloading any of the game files.
  //
  const n    = manifest_state (p.depot, p.manifest);
  const kept = value_of (await t.read_state (n));

  if (kept !== null)
  {
    // Make sure what we have is in fact a manifest that we can use for
    // this version of the depot. If the saved copy is no longer usable
    // (perhaps we have changed the format in which we keep manifests),
    // we can simply obtain another copy from Steam.
    //
    const m = try_parse_kept_manifest (kept, p.depot, p.manifest);

    if (m !== null)
      return m;
  }

  // Note that the app through which we request the manifest is the
  // multiplayer app, irrespective of where the depot originated.
  //
  const v = steam_value_of (await deps.steam.manifest (
    ss, multiplayer_app, p.depot, p.manifest, sig));

  // The manifest as we get it from Steam still needs to be interpreted
  // before we can use it. In particular, we are going to use the paths
  // and byte ranges that it describes to modify files in the installation
  // and should only do so with a manifest that we have managed to parse.
  //
  const m = try_parse_steam_manifest (v, p.depot, p.manifest);

  if (m === null)
    throw new stop ({kind:    "failed",
                     failure: {code: "XI-2003", class: "other"}});

  // Keep the manifest before letting the caller proceed with it. This
  // way, by the time we have written any chunks described by the
  // manifest, we should already have the information necessary to
  // interpret their journal entries on the next run.
  //
  value_of (await t.write_state (n, format_kept_manifest (m)));

  return m;
}

// Establish which of the chunks described by the manifest are already
// present in the file.
//
// Return null if there is no file of the expected size at this path. An
// empty set, on the other hand, means that we found a file of the right
// size but couldn't recognize any of its chunks.
//
async function
check_file (t: tree,
            f: depot_file,
            sig: AbortSignal,
            matched: (size: number) => void): Promise<Set<number> | null>
{
  // Since we size the files before writing any of their contents, an
  // unfinished file should already have the size specified in the
  // manifest. So if there is no file at this path, or what we find
  // there has a different size, we currently make no attempt to reuse
  // any of its contents.
  //
  // In particular, having the right size tells us very little about
  // how much of the file we actually have. It could just as well be
  // a file that we created and then stopped before writing the first
  // chunk.
  //
  // @@ We could try to recover individual chunks from a differently
  //    sized file (for example, when switching to a newer version of
  //    the depot). Would this be worth the extra complication here?
  //
  const s = value_of (await t.stat (f.path));

  if (s.kind !== "file" || s.size !== f.size)
    return null;

  // Note that open() expects us to specify the size at which the file
  // is to be opened. We have just established that this is its current
  // size and can proceed to read its existing contents.
  //
  const h  = value_of (await t.open (f.path, f.size));
  const ok = new Set<number> ();

  try
  {
    // Check the file one chunk at a time. This way we can retain the
    // parts of a file that we have already downloaded even if some
    // other part of the file is missing or damaged.
    //
    // There is no significance to the order in which the chunks were
    // originally written. What we are interested in here is whether
    // the bytes at a particular offset agree with what the manifest
    // says should be there.
    //
    for (const [i, c] of f.chunks.entries ())
    {
      // Checking what is on disk can take a fair amount of time in
      // its own right, particularly if we are recovering an almost
      // complete installation. Give the caller a chance to stop us
      // between chunks.
      //
      if (sig.aborted)
        throw new stop ({kind: "cancelled"});

      if (sha1 (value_of (await h.read (c.offset, c.size))) === c.sha)
      {
        ok.add (i);
        matched (c.size);
      }
    }
  }
  finally
  {
    // We may have stopped somewhere in the middle of the file. Make
    // sure we are finished with its handle before returning control
    // to the caller in any of the above cases.
    //
    await h.close ();
  }

  return ok;
}

// Prepare the depots for fetching.
//
// Here we obtain the manifests that describe what is to be installed and
// reconstruct as much of the download's progress as we can without
// actually fetching any game content.
//
export function
prepare_depots (deps: depot_deps,
                t: tree,
                ss: session_id,
                depots: readonly depot_plan[],
                skip: ReadonlySet<string>,
                sig: AbortSignal,
                report: (done: number, total: number) => void)
  : Promise<prepared | depot_end>
{
  return ended (async () =>
  {
    // See if we have a journal from a previous attempt at installing
    // the game. The journal saves us from having to read and hash all
    // the data that we have already downloaded every time we resume
    // the installation.
    //
    // We can reconstruct this information from the files themselves
    // if we don't have a usable journal. In fact, from the perspective
    // of what we do below, a journal that we couldn't parse is pretty
    // much the same as one that we never wrote.
    //
    // Note that an error reading the journal is still a file system
    // failure. In this case we don't know why we couldn't get to it.
    //
    const text = value_of (await t.read_state ("journal.json"));
    const kept = text === null ? [] : try_parse_depot_journal (text) ?? [];

    const manifests: depot_manifest[] = [];
    const journal = new Map<number, depot_done> ();

    let total = 0;
    let done  = 0;

    // Before we start looking at what is already on disk, obtain the
    // manifests for all the depots that we are going to install.
    //
    // Note that checking the existing files can take a fair amount of
    // time if, for example, the user is reinstalling the game into a
    // directory that already contains most of it. We would like to
    // report meaningful progress during this part of the installation
    // as well.
    //
    // If we were to obtain each manifest as we got around to checking
    // its files, we would have no way of knowing how much work remains
    // in the subsequent depots. The total against which we report
    // progress would keep growing as we obtained more manifests.
    //
    // So we obtain them all upfront and keep each manifest alongside
    // the depot plan from which it was obtained. By the time we start
    // examining the files on disk, we know the full extent of the
    // installation and can report progress against a fixed total.
    //
    const ps: (readonly [depot_plan, depot_manifest])[] = [];

    for (const p of depots)
    {
      const full = await manifest_of (deps, t, ss, p, sig);

      // Some of the files described by the Steam manifests are going
      // to be provided by IW4x. Leave those files to the IW4x phase
      // since there is little sense in downloading a file from Steam
      // only to replace it with another one a bit later.
      //
      // We compare the paths without regard to case since two such
      // paths may refer to the same file in the installation.
      //
      // Note that we keep the full manifest on disk. Which files we
      // leave to IW4x is a property of the installation we are about
      // to perform and may well be different the next time we need
      // this manifest.
      //
      const m: depot_manifest = {
        ...full,
        files: full.files.filter ((f) => !skip.has (f.path.toLowerCase ())),
      };

      manifests.push (m);
      ps.push ([p, m]);

      for (const f of m.files)
        total += f.size;
    }

    report (done, total);

    for (const [p, m] of ps)
    {
      // We are going to construct a new journal describing the work
      // that remains relevant to the installation we are preparing.
      // The old journal is a source of information for doing so.
      //
      // For example, some of the files in the old journal may now be
      // amongst those that we leave to IW4x. Such files will simply
      // never make it into the new journal.
      //
      const k = kept.find ((d) => d.depot === p.depot);

      const d: depot_done = {gid:      p.manifest,
                             finished: new Map (),
                             partial:  new Map ()};

      for (const f of m.files)
      {
        // If the journal is for the same version of the depot, then
        // its chunk numbers have the same meaning as those in the
        // manifest that we are working with.
        //
        // In particular, the fact that we are installing the same
        // depot and that a file has the same name is insufficient
        // here. A newer version of the depot could describe an
        // entirely different set of chunks for that file.
        //
        if (k !== undefined && k.gid === p.manifest)
        {
          const fin = k.finished.find ((x) => x.path === f.path);
          const par = k.partial.find ((x) => x.path === f.path);

          if (fin !== undefined && fin.size === f.size)
          {
            // According to the journal we have finished this file.
            // Make sure it is still there and at the size at which
            // we left it.
            //
            // We could, of course, go through the file and check
            // every chunk here. The reason we keep the journal in
            // the first place is to avoid having to do this for
            // potentially the entire game every time we resume.
            //
            // So for the purposes of resuming an installation we
            // trust the contents of such a file.
            //
            // @@ This won't notice someone modifying the file
            //    without changing its size. Presumably this is
            //    something we leave to explicit verification of
            //    the installation.
            //
            const s = value_of (await t.stat (f.path));

            if (s.kind === "file" && s.size === f.size)
            {
              d.finished.set (f.path, f.size);
              done += f.size;
              continue;
            }
          }

          // In the case of a partially downloaded file, take the
          // chunk numbers from the journal. Discard any that don't
          // refer to a chunk in the manifest.
          //
          // Note that we only do this in the absence of a finished
          // entry. If the journal says that the file was finished
          // but we couldn't establish that above, we will fetch the
          // entire file.
          //
          // @@ We should probably check that a partially downloaded
          //    file is still there at the expected size before
          //    trusting its journal entry. As things stand, someone
          //    removing such a file between runs would cause us to
          //    skip chunks that we will no longer have once we open
          //    the file for fetching.
          //
          if (par !== undefined && fin === undefined)
          {
            const cs = new Set (
              par.chunks.filter ((i) => i < f.chunks.length));

            d.partial.set (f.path, cs);
            done += chunk_bytes (f.chunks, cs);
          }

          // Note that we don't try to discover any more chunks if
          // we have a journal for this version of the depot. We
          // take what was recorded there as the extent of the
          // completed work.
          //
          // For example, if the installer was terminated before it
          // got around to saving the journal, there may be a few
          // more chunks in the file than we know about here. We will
          // simply fetch those again.
          //
          continue;
        }

        // We don't have a journal for this version of the depot.
        // There may still be quite a bit of the depot on disk,
        // though.
        //
        // For example, we may have started downloading the game
        // previously and lost the journal, or we may be installing
        // another version of a depot that has quite a few chunks
        // in common with the previous one.
        //
        // In this case the only way we have of establishing what
        // can be reused is by looking at the contents of the files
        // themselves.
        //
        const before = done;
        const ok = await check_file (t, f, sig, (n) =>
        {
          done += n;
          report (done, total);
        });

        done = before;

        if (ok === null)
          continue;

        // If every chunk described by the manifest is already in
        // the file, then as far as the depot download is concerned
        // we have finished with this file. We can discard the
        // individual chunk numbers and remember the file as a
        // whole.
        //
        if (ok.size === f.chunks.length)
        {
          d.finished.set (f.path, f.size);
          done += f.size;
        }
        else if (ok.size !== 0)
        {
          // There is something worth retaining here. Keep the
          // chunk numbers so that fetch_file() can work out which
          // parts of the file it still needs to obtain from Steam.
          //
          d.partial.set (f.path, ok);
          done += chunk_bytes (f.chunks, ok);
        }
      }

      journal.set (p.depot, d);
      report (done, total);
    }

    // At this point we know the extent of the work that remains
    // without having downloaded any of the file contents.
    //
    // Note that we pass the reconstructed journal on to the fetching
    // phase, which will save it as it makes progress. There is no need
    // for us to save a separate copy of it here.
    //
    return {manifests, journal, total, done};
  });
}

function

chunk_bytes (cs: readonly depot_chunk[], done: ReadonlySet<number>): number
{
  // The chunks of a file need not all be of the same size, so we have
  // to consult the manifest to establish how many bytes a set of chunk
  // numbers represents.
  //
  // Note that a chunk number here is its position in the array, which
  // is how we refer to chunks everywhere in the journal.
  //
  return cs.reduce ((n, c, i) => n + (done.has (i) ? c.size : 0), 0);
}

// Fetch what remains of the prepared depots.
//
// The preparation step has already established what we have of each
// file. Here we carry on from that point, keeping the journal up to
// date as the missing chunks make it into the installation.
//
export function
fetch_depots (deps: depot_deps,
              t: tree,
              ss: session_id,
              p: prepared,
              sig: AbortSignal,
              report: (done: number, total: number) => void)
  : Promise<{readonly kind: "done"} | depot_end>
{
  // Start with the amount of work that the preparation step established
  // was already done. From the user's perspective this is a continuation
  // of the same download and we would like the progress to reflect that.
  //
  // We count the newly written chunks separately for the purposes of
  // deciding when to save the journal.
  //
  let done    = p.done;
  let pending = 0;
  let writing = Promise.resolve ();

  // Arrange for there to be at most one journal write in progress at
  // any one time.
  //
  // Since we fetch several chunks concurrently, we can be asked to
  // save the journal from more than one of the workers. There is no
  // reason for the writes themselves to complete in the order in
  // which we asked for them, which could leave an earlier version of
  // the journal on disk.
  //
  // We serialize the writes by chaining them onto the promise for
  // the preceding write.
  //
  const save = (): Promise<void> =>
  {
    // Take a snapshot of the journal at the point where we are asked
    // to save it. By the time we actually get around to writing this
    // snapshot, the workers may have added more chunks to the live
    // journal.
    //
    // Since we append the writes to the chain in the same order in
    // which we take the snapshots, the version on disk will advance
    // in the same order as the live journal.
    //
    const text = format (p.journal);

    writing = writing.then (async () =>
    {
      value_of (await t.write_state ("journal.json", text));
    });

    // Note that if one of the writes fails, the chain stays rejected.
    // A subsequent attempt at saving the journal will propagate that
    // failure without attempting another write.
    //
    return writing;
  };

  const work = async (): Promise<{readonly kind: "done"}> =>
  {
    // Report the progress that we are starting with before doing
    // any more work. In particular, it is quite possible that there
    // is nothing left to download.
    //
    report (done, p.total);

    // We work through the depots one at a time and through each
    // depot one file at a time. It is within a file that we fetch
    // chunks concurrently.
    //
    // This keeps the number of files that we have open independent
    // of the number of chunks that we are prepared to fetch at once.
    // It gives us a natural point at which to record that we have
    // finished a file, too.
    //
    for (const m of p.manifests)
    {
      // The preparation step constructs a journal entry for every
      // depot in the prepared manifests, including those for which
      // we have yet to download anything.
      //
      // So there should be no way for us to get here without finding
      // the corresponding entry.
      //
      const d = p.journal.get (m.depot);

      if (d === undefined)
        throw new Error (`depot ${String (m.depot)} not prepared`);

      for (const f of m.files)
      {
        // We have already established that there is nothing left
        // to do for a finished file. Its size is included in the
        // progress that we started with.
        //
        if (d.finished.has (f.path))
          continue;

        // Get the set of chunks that we have of this file, creating
        // an empty one if we are starting from scratch.
        //
        // Note that we put the set into the journal before we start
        // fetching any of the chunks. The workers will be adding
        // to this same set as they write the chunks, which means
        // that saving the journal at any point during the download
        // will include the work they have done so far.
        //
        const cs = d.partial.get (f.path) ?? new Set<number> ();
        d.partial.set (f.path, cs);

        // Open the file at the size specified in the manifest.
        // From this point on the workers can write the chunks as
        // they arrive at their respective offsets in the file.
        //
        // In particular, there is no need to wait for a chunk
        // earlier in the file before writing one that belongs near
        // its end.
        //
        const h = value_of (await t.open (f.path, f.size));

        try
        {
          await fetch_file (deps, ss, m.depot, f, cs, h, sig, async (c) =>
          {
            // We are called here after a chunk has been written
            // into the file and added to the set in the journal.
            // So the progress we report corresponds to data that
            // has actually been written.
            //
            // The chunks that we started out with were accounted
            // for during preparation and fetch_file() won't call
            // us for those.
            //
            done += c.size;
            report (done, p.total);

            // Save the journal periodically so that an abrupt
            // termination of the installer should cost us a
            // relatively small amount of recently completed work.
            //
            // Note that this is a count across files. We save the
            // journal separately upon finishing each file.
            //
            if (++pending % journal_every === 0)
              await save ();
          });
        }
        finally
        {
          // By the time fetch_file() returns (including by throwing
          // an exception), all its workers have finished with this
          // handle. We can now close it without any of them coming
          // back with another chunk to write.
          //
          // If something went wrong during the download, then the
          // set in the journal still describes the chunks that
          // managed to make it into the file.
          //
          await h.close ();
        }

        // Getting here means that we have every chunk of the file
        // and are finished with its handle. We can now replace the
        // set of chunk numbers in the journal with an entry for the
        // whole file.
        //
        // Note that we make this change after closing the file.
        // If something goes wrong before then, we still have the
        // individual chunks recorded in the journal.
        //
        d.partial.delete (f.path);
        d.finished.set (f.path, f.size);

        // Save this change immediately. For a large file, in
        // particular, this may substantially reduce the amount of
        // information that we need to keep in the journal.
        //
        await save ();
      }
    }

    return {kind: "done"};
  };

  return ended (async () =>
  {
    try
    {
      return await work ();
    }
    finally
    {
      // Make one last attempt at saving the journal, irrespective
      // of how we got here.
      //
      // For example, if the user has asked us to pause the download,
      // there may be a number of chunks that made it into the file
      // since we last saved the journal. It would be unfortunate
      // to have to fetch those again when the user resumes the
      // download a moment later.
      //
      // At this point there should be no workers still modifying
      // the journal, so this snapshot describes the final extent
      // of the work done by this invocation of fetch_depots().
      //
      // We don't let an error saving this last copy obscure the
      // reason why the download stopped. For example, if we stopped
      // after running out of disk space, there is a good chance that
      // we won't be able to save the journal either.
      //
      // @@ As things stand, we ignore the error from this write even
      //    if work() completed successfully. Perhaps we should only
      //    suppress it if we already have a failure to report.
      //
      // @@ If an earlier write failed, save() won't actually attempt
      //    another write (see above). Do we want to make one more
      //    attempt in this case?
      //
      await save ().catch (() => {});
    }
  });
}

// Fetch the missing chunks of a single file.
//
// We give a number of workers access to the same file handle and let
// each of them take another chunk to fetch as it becomes available
// for work. Since the manifest tells us where each chunk belongs in
// the file, the workers can write them in whichever order they arrive.
//
async function
fetch_file (deps: depot_deps,
            ss: session_id,
            depot: number,
            f: depot_file,
            done: Set<number>,
            h: tree_file,
            sig: AbortSignal,
            fetched: (c: depot_chunk) => Promise<void>): Promise<void>
{
  // Work out which chunks we still need before starting any of the
  // workers. Each chunk number will occur at most once in this queue
  // and will be taken out of it by a single worker.
  //
  // Note that done is the set that the caller has put into the live
  // journal. We will add to it as we go.
  //
  const queue = [...f.chunks.keys ()].filter ((i) => !done.has (i));

  // The first failure that we encounter amongst the workers is the
  // one that we will eventually report to the caller.
  //
  // The reason we keep the failure here is that we have to wait for
  // all the other workers before we can return control to the caller.
  // In particular, there may be a worker waiting for a chunk from
  // Steam that will subsequently attempt to write it using the file
  // handle that the caller is going to close.
  //
  const first: {failed: Error | null} = {failed: null};

  const worker = async (): Promise<void> =>
  {
    // Taking a chunk out of the queue doesn't involve awaiting
    // anything, so each worker gets a distinct chunk to work on.
    //
    // We share the queue between the workers so that a worker that
    // happens to finish a request early can immediately get on with
    // another chunk. There is no need for the workers to progress
    // through the file in lockstep.
    //
    for (let i = queue.shift (); i !== undefined; i = queue.shift ())
    {
      // If another worker ran into a problem, stop taking on any
      // more work. A worker that was already fetching a chunk when
      // the failure occurred may still finish writing that chunk,
      // which is fine (we will have a little less work to do the
      // next time around).
      //
      // Note that we don't cancel the outstanding requests here.
      // We let them come to an end before returning to the caller.
      //
      if (first.failed !== null)
        return;

      const c = f.chunks[i];

      // The queue was constructed from the indices of this very
      // array and we haven't done anything to the array since.
      // So we should always find the chunk here.
      //
      // @@ Perhaps we should treat not finding it as an internal
      //    error since we would otherwise carry on as if the chunk
      //    had been fetched.
      //
      if (c === undefined)
        continue;

      try
      {
        const data = await fetch_chunk (deps, ss, depot, c, sig);

        // Write the chunk at its offset in the file. Note that we
        // rely on the tree supporting concurrent positional writes
        // through this handle. In particular, the current position
        // of the file must have no bearing on where this write ends
        // up.
        //
        // The manifest is expected to describe independent ranges
        // of the file so that the order in which the workers perform
        // these writes is immaterial.
        //
        value_of (await h.write (c.offset, data));

        // Only now do we consider the chunk done. In particular,
        // if the request to Steam succeeded but the write failed
        // (say, we ran out of disk space), we must leave the chunk
        // out of the journal so that it is fetched again when we
        // resume.
        //
        // @@ The journal records a successful write as reported by
        //    the tree. Recovering from a system crash where the
        //    corresponding file data has yet to reach disk is a
        //    somewhat different matter. Do we need to establish
        //    an ordering between the durability of the data and
        //    that of the journal?
        //
        done.add (i);

        // Let the caller account for the chunk. This may involve
        // saving the journal, in which case we wait for the write
        // before taking another chunk from the queue.
        //
        // Note that if saving the journal fails, we still leave
        // the chunk in the set since we did write it into the
        // file successfully.
        //
        await fetched (c);
      }
      catch (e)
      {
        // Remember the failure and finish this worker normally.
        // If another worker has already failed, retain that
        // worker's failure.
        //
        // In particular, we don't let the exception escape from
        // the worker since that would allow Promise.all() below
        // to reject with some of the other workers potentially
        // still using the file handle.
        //
        // Note that we preserve an Error as it is, including the
        // stop exception that the caller will eventually interpret
        // as the result of the depot phase.
        //
        first.failed ??= e instanceof Error ? e : new Error (String (e));

        return;
      }
    }
  };

  // Start the workers and wait for all of them to finish. They may
  // well finish without having fetched anything (for example, there
  // may be only one missing chunk in the file).
  //
  // Note that the workers themselves deal with the expected failures
  // and record the first one for us. So under these circumstances
  // Promise.all() will wait for every worker, including those that
  // were still fetching a chunk at the point where another worker
  // failed.
  //
  await Promise.all (Array.from ({length: parallel_chunks}, worker));

  // Nobody should be using the file handle any more. We can now
  // propagate the failure, if any, to the caller, which will close
  // the handle and, on its way out, attempt to save the journal
  // with all the chunks that the workers managed to write.
  //
  if (first.failed !== null)
    throw first.failed;
}

// Fetch a single chunk, making a limited number of additional attempts
// if we fail to obtain its contents.
//
async function
fetch_chunk (deps: depot_deps,
             ss: session_id,
             depot: number,
             c: depot_chunk,
             sig: AbortSignal): Promise<Uint8Array>
{
  for (let n = 0; ; n++)
  {
    // Steam identifies the chunk by its SHA-1. It doesn't need to
    // know which file we are going to write it into or where in
    // that file it belongs.
    //
    // Note that we leave the verification of the received chunk to
    // the Steam implementation (steam-user in the usual case).
    //
    const r = await deps.steam.chunk (
      ss, multiplayer_app, depot, c.sha, sig);

    // There are some failures from which we may be able to recover
    // simply by asking for the chunk again. For example, we may
    // have failed to receive all of the chunk, or steam-user may
    // have received it but couldn't establish that its contents
    // are what we asked for.
    //
    // If Steam itself returned an EResult, then it has presumably
    // had a reason for refusing the request. We make no attempt to
    // second-guess it here. In particular, if it has rate limited
    // us, we shouldn't immediately ask it for the same chunk again.
    //
    // Note that a cancelled request won't be retried either.
    //
    // @@ For now we retry any non-EResult failure, some of which
    //    may have little prospect of succeeding on another attempt.
    //    Perhaps we should be more discerning here once we have
    //    some experience with the failures we get in practice.
    //
    // @@ Do we want a delay between attempts? Currently the only
    //    thing limiting the frequency of these requests is how
    //    long it takes the Steam implementation to fail each one.
    //
    if (r.kind === "failed" && r.error.kind !== "eresult" &&
        n < chunk_retries)
      continue;

    // Either we have the chunk or we have decided that there is
    // nothing more we can usefully do here. In the latter case
    // steam_value_of() will unwind us back to the worker, which
    // will arrange for the rest of the workers to finish before
    // propagating the result.
    //
    return steam_value_of (r);
  }
}
