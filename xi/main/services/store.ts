import {
  readFile,
  rename,
} from "node:fs/promises";

import {
  node_atomic_ops,
  replace_file,
} from "../platform/atomic-file";

import {
  not_found,
} from "../platform/file-error";

import {
  format_record,
  newer_record,
  try_parse_record,
} from "./record";

import type {
  atomic_ops,
} from "../platform/atomic-file";

import type {
  commit_result,
  record,
  store,
  store_load,
} from "../core/contract";

// The on-disk installation record (normally state.json).
//
// The record describes the state of the installation as of the last
// successful commit. The runtime can use it on the next invocation to
// pick up where it left off without having to reconstruct the state from
// the contents of the installation directory.
//
// There can be several outstanding commits. In particular, the runtime
// may have arrived at a new state by the time we have finished writing
// out the previous one. We take care of ordering the writes here so
// that the caller doesn't have to wait for each commit before issuing
// the next one.
//
export class file_store implements store
{
  readonly #path: string;
  readonly #ops:  atomic_ops;

  // The completion of the last commit issued to this store. Since each
  // commit waits for its predecessor, waiting for this one amounts to
  // waiting for all the commits issued so far.
  //
  // Note that the promise resolves to a result even if the write fails
  // (see write() below). This is what allows us to use it as the starting
  // point for the next commit without having to deal with the failure of
  // the preceding one here.
  //
  #tail: Promise<unknown> = Promise.resolve ();

  constructor (path: string, ops: atomic_ops = node_atomic_ops)
  {
    this.#path = path;
    this.#ops  = ops;
  }

  // Try to establish the state in which the previous invocation left
  // the installation.
  //
  // If the record is damaged, keep the original file under a different
  // name so that it is still available for examination once the runtime
  // starts writing a new record.
  //
  async load (): Promise<store_load>
  {
    // Note that we don't wait for any outstanding commits here. The
    // assumption is that the runtime loads the record at startup before
    // it starts issuing commits to the store.
    //
    // @@ Perhaps we should make this part of the store interface's
    //    contract? In particular, calling load() concurrently with a
    //    commit that replaces a damaged record could result in us
    //    renaming the newly written record below.
    //
    let text: string;

    try
    {
      text = await readFile (this.#path, "utf8");
    }
    catch (e)
    {
      // It is quite normal for there to be no record (for example,
      // when running the installer for the first time).
      //
      // For any other error we don't know what state the installation
      // is in. In particular, the file could contain a perfectly valid
      // record that we happen to be unable to read at the moment. Let
      // the runtime deal with this before attempting to write anything
      // to this location.
      //
      return not_found (e) ? {kind: "missing"} : {kind: "failed", error: e};
    }

    // At this point we have the contents of the file and can try to
    // make sense of them. There are two levels at which this can fail:
    // we may be unable to parse the file as JSON, or the resulting
    // value may be something we cannot interpret as an installation
    // record.
    //
    // We keep track of the former separately since in that case there
    // is no value for the record functions to examine. Both cases may
    // eventually end up in the damaged record handling below.
    //
    let v: unknown = undefined;
    let json       = true;

    try
    {
      v = JSON.parse (text);
    }
    catch
    {
      json = false;
    }

    // Before trying to interpret the contents of the record, see if
    // they belong to a version of the format that is newer than the
    // one we know about.
    //
    // Consider what happens if the user installs a newer version of
    // the installer, runs it, and then goes back to the previous
    // version. The newer installer may have written a record which
    // is perfectly valid according to its version of the format but
    // which try_parse_record() would fail to recognize.
    //
    // We want to leave such a record where it is. Presumably the user
    // can get back to a working installation by updating the installer
    // again, provided we haven't done anything to the record in the
    // meantime.
    //
    if (json && newer_record (v))
      return {kind: "newer"};

    // Now try to interpret the value according to the record format
    // known to this version of the installer. If successful, there is
    // nothing else for the store to do. It is up to the runtime to
    // decide what needs to be done about the state described by the
    // record (for example, whether an interrupted installation needs
    // to be resumed).
    //
    const r = json ? try_parse_record (v) : null;

    if (r !== null)
      return {kind: "loaded", record: r};

    // So we have a file at the location where we expect the installation
    // record to be but cannot recover a record from its contents.
    //
    // We could leave the file in place until the runtime has established
    // a new state for the installation. The problem with doing that is
    // that the first commit would dispose of the only copy of the
    // damaged record. And it is precisely this file that we are likely
    // to want to look at if the user reports the problem.
    //
    // Move it aside now and let the runtime know where we have put it.
    // This leaves the usual record location available for use should
    // the runtime decide to proceed with establishing a new state.
    //
    // @@ What if there is already a .damaged file from an earlier
    //    invocation? For now we use a fixed name, which means we may
    //    lose the earlier file. Perhaps we should keep both, especially
    //    if the damage turns out to be reproducible.
    //
    const kept = `${this.#path}.damaged`;

    try
    {
      await rename (this.#path, kept);
    }
    catch (e)
    {
      // If we couldn't move the file aside, then we haven't established
      // the conditions under which it is safe to start writing a new
      // record. In particular, returning damaged here would suggest
      // that the original contents have been preserved at kept, which
      // we cannot claim.
      //
      return {kind: "failed", error: e};
    }

    return {kind: "damaged", kept};
  }

  commit (r: record): Promise<commit_result>
  {
    // Format the record now, before waiting for the preceding commit.
    //
    // The record we are being passed describes the state at the point
    // of this call. By the time we get around to writing it, the caller
    // may have changed some of the data reachable from r. Formatting
    // it here gives us a self-contained snapshot that we can hold on
    // to for as long as it takes to get to this commit.
    //
    const data = format_record (r);

    // Arrange for the write to start as soon as the preceding one has
    // finished.
    //
    // Consider two consecutive commits issued by the runtime without
    // waiting for the first one. If we were to start both writes here,
    // there would be nothing to prevent the first one from finishing
    // last, leaving us with an earlier state of the installation on
    // disk. The atomicity of replace_file() doesn't help us in this
    // respect since it applies to each individual replacement.
    //
    // Note that we deliberately proceed with the write regardless of
    // the preceding commit's result. Each commit contains the complete
    // record and does not depend on any of the changes from earlier
    // commits having made it to disk. A subsequent commit may well
    // succeed after an earlier one failed.
    //
    const done = this.#tail.then (() => this.#write (data));

    // Make this commit the one that the next call will wait for before
    // returning its promise to the caller.
    //
    // There is no suspension point between obtaining the previous tail
    // and replacing it with the new one. As a result, the order in
    // which the calls to commit() get here is the order in which we
    // will perform the writes.
    //
    this.#tail = done;
    return done;
  }

  async #write (data: string): Promise<commit_result>
  {
    try
    {
      // Leave the actual replacement of the file to replace_file().
      // What we need from it here is the guarantee that a partially
      // written record will never become the record at this path.
      //
      // In particular, if the process terminates in the middle of
      // writing out the new state, we want the next invocation to
      // be able to load the last complete record and use that as
      // the starting point for recovery.
      //
      // Note that we wait for the entire replacement operation to
      // finish before allowing the next commit to proceed. Among
      // other things, this allows replace_file() to reuse the same
      // temporary file for successive replacements.
      //
      await replace_file (this.#path, data, this.#ops);
      return {kind: "done"};
    }
    catch (e)
    {
      // Pass the failure back to the runtime as the result of this
      // particular commit.
      //
      // It is significant that we resolve the promise in this case.
      // Were we to let the exception propagate, the promise kept in
      // tail would reject and every subsequent commit chained to it
      // would fail without even attempting to write its record.
      //
      // As far as the store is concerned, we have finished with this
      // commit and can attempt the next one. Whether it makes sense
      // to continue issuing commits after this failure is a decision
      // for the runtime.
      //
      return {kind: "failed", error: e};
    }
  }
}
