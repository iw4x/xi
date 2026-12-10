import {
  copyFile,
  open,
  rename,
} from "node:fs/promises";

import {
  dirname,
} from "node:path";

// Replace a file in such a way that an interruption of the replacement
// does not leave us with a partially written file at the original path.
//
// The idea is to prepare the new file separately and only put it in place
// once we know its contents have made it to disk. On Linux we then flush
// the directory containing the file to make the replacement itself
// durable. This distinction matters to the callers that use the presence
// of a certain file as an indication that some work has been completed.
//
// On Windows we currently rely on NTFS for the consistency of the rename.
// See the discussion in sync_directory () regarding the durability of
// the replacement.
//
// Note that we assume the caller serializes replacements of the same file
// and that the temporary path is reserved for this purpose.
//

// The filesystem operations involved in a replacement. We keep these
// separate so that a test can interrupt the replacement at the same
// boundaries at which the caller could lose control of the process in
// practice.
//
// In particular, it should be possible to simulate a failure to make
// the replacement durable after the new file has already been put in
// place. This is a somewhat interesting case for the caller since an
// exception from replace_file () does not necessarily mean the original
// file is still there.
//
export interface atomic_ops
{
  // Write the entire file and flush it before returning. If a mode is
  // specified, set it as part of preparing the file on Linux. A null
  // mode leaves whatever mode resulted from opening the file.
  //
  write_synced (
    path: string,
    data: string | Uint8Array,
    mode: number | null
  ): Promise<void>;

  rename (from: string, to: string): Promise<void>;
  sync_directory (path: string): Promise<void>;
}

export const node_atomic_ops: atomic_ops = {
  write_synced: async (path, data, mode) =>
  {
    // Note that the file may already exist. For example, we could have
    // crashed partway through writing it during an earlier invocation
    // of replace_file (). We don't know how much of it made it to disk
    // and there is little point in trying to establish that here since
    // we have all the contents necessary to recreate it.
    //
    // Opening it with "w" takes care of truncating whatever was left
    // behind. It is safe to do so since at this point the path refers
    // to the temporary file, which has yet to become the file that the
    // rest of the application knows about.
    //
    await using h = await open_disposable (path, "w");

    // There is a small complication with reusing the temporary file:
    // its mode may have been established by the earlier invocation.
    // Opening an existing file for writing will preserve this mode,
    // including when we truncate the file.
    //
    // So if the caller specified a mode, apply it unconditionally. We
    // want the file to have the requested mode by the time it appears
    // at its final path. In particular, we don't want to leave a window
    // between putting the file in place and correcting its permissions.
    //
    if (mode !== null && process.platform !== "win32")
      await h.handle.chmod (mode);

    // At this point we can write the contents, which may take multiple
    // writes internally. A failure partway through is fine as far as
    // the original file is concerned: we will never get to the rename
    // in this case.
    //
    await h.handle.writeFile (data);

    // Completion of writeFile () means the operating system has accepted
    // the contents. They may still be sitting in its cache, though, and
    // could be lost if the machine goes down shortly after we rename
    // the file.
    //
    // Flush the file here, including the metadata we have just changed,
    // so that once we get around to making the file visible at its final
    // path we know its contents are on disk (assuming the filesystem and
    // the underlying storage honor the flush).
    //
    // Note that the handle is closed by the time this function returns.
    // This is particularly useful on Windows where having the file open
    // can complicate the subsequent rename.
    //
    await h.handle.sync ();
  },

  rename: (from, to) => rename (from, to),

  sync_directory: async (path) =>
  {
    // On Linux the change we made by renaming the file belongs to the
    // directory containing it. Flushing the file prior to the rename
    // establishes that its contents are on disk, but tells us nothing
    // about whether the directory entry referring to these contents
    // has made it there.
    //
    // We have no corresponding directory flush through the Node
    // filesystem API on Windows. For now we rely on NTFS journaling
    // to leave the filesystem in a consistent state after an unclean
    // shutdown.
    //
    // @@ This leaves us with a weaker durability guarantee on Windows.
    //    In particular, libuv's implementation of rename () uses
    //    MoveFileExW() without MOVEFILE_WRITE_THROUGH. We may need a
    //    native implementation of the replacement if the recovery
    //    protocol comes to depend on the rename being durable by the
    //    time this function returns.
    //
    if (process.platform === "win32")
      return;

    // Open the directory itself and flush it. Note that we only need
    // to deal with one directory here since replace_file () arranges
    // for the temporary file to reside alongside the original.
    //
    // Had we moved the file from another directory, we would have had
    // to account for the change to that directory as well (assuming
    // we could do the rename in the first place).
    //
    await using h = await open_disposable (path, "r");
    await h.handle.sync ();
  },
};

// A file handle whose lifetime is tied to the enclosing scope, including
// when we leave the scope by throwing an exception.
//
interface disposable_handle extends AsyncDisposable
{
  readonly handle: Awaited<ReturnType<typeof open>>;
}

async function
open_disposable (path: string, flags: string): Promise<disposable_handle>
{
  // Acquire the handle before constructing the object responsible for
  // closing it. If open () fails, there is nothing for us to dispose of
  // and the exception can propagate as usual.
  //
  const handle = await open (path, flags);

  // Arrange for the close to be awaited on leaving the caller's scope.
  // In addition to taking care of the error paths, this means that a
  // successful return from a function using the handle implies that
  // we are done with the handle as far as the operating system is
  // concerned.
  //
  // In particular, we don't want write_synced () to return with a close
  // still pending since its caller is about to rename the file.
  //
  return {
    handle,
    [Symbol.asyncDispose]: () => handle.close (),
  };
}

// Replace the file at path with data, using the specified mode on Linux.
//
// The caller is expected to have created the containing directory and
// arranged for its existence to be durable, if necessary. We only deal
// with making the change to an existing directory durable here.
//
export async function
replace_file (path: string,
              data: string | Uint8Array,
              ops: atomic_ops = node_atomic_ops,
              mode: number | null = null): Promise<void>
{
  // Use a temporary file alongside the file we are replacing. We want
  // the final step of the replacement to be a rename within the same
  // filesystem and putting the temporary file in the same directory
  // is the simplest way of arranging this.
  //
  // There is no need to come up with a unique temporary name since the
  // caller is already responsible for serializing changes to this file.
  // Using a predictable name has the nice property that an interrupted
  // replacement does not accumulate another temporary file every time
  // we attempt it.
  //
  // Note that the presence of this file on startup has no particular
  // meaning. It may contain part of the data from the previous attempt
  // or it may contain all of it. In either case, the file at path is
  // still the one the rest of the application should consult.
  //
  const tmp = `${path}.tmp`;

  // Prepare the replacement in its entirety before touching the
  // original file. If anything goes wrong here, the caller can still
  // consult the original file and retry the replacement at some later
  // point.
  //
  // We deliberately leave the temporary file alone on failure. The
  // next invocation will truncate it anyway and there is little to
  // gain from introducing another filesystem operation into the error
  // path just to get rid of it.
  //
  await ops.write_synced (tmp, data, mode);

  // Now put the new file in place. This is the point at which a reader
  // opening path starts seeing the new contents. A reader that already
  // has the original file open may continue reading the original
  // contents, depending on the platform and how it opened the file.
  //
  // Note that we don't remove the original file first. The rename is
  // what gives us the atomic replacement and removing the original
  // separately would introduce an interval during which there is no
  // file at path at all.
  //
  await ops.rename (tmp, path);

  // There is still one thing left to do. The rename has taken effect
  // as far as the running system is concerned, but the change to the
  // directory may still be sitting in memory.
  //
  // Flush the directory before reporting success to the caller. This
  // matters when the caller is about to do something that assumes the
  // new contents will be there the next time we start. For example, it
  // may be about to discard some information that was needed to arrive
  // at the state we have just recorded.
  //
  // A somewhat subtle point here is that a failure of this operation
  // leaves the replacement visible to the running system. We cannot
  // infer from the exception that we still have the original file,
  // nor can we infer that the replacement will survive a system crash.
  // The caller will have to account for this when recovering from an
  // interrupted operation.
  //
  await ops.sync_directory (dirname (path));
}

// Prepare a replacement whose contents come from another file. The
// destination is expected to be a staging file that the caller will
// eventually rename into place.
//
export async function
copy_synced (from: string, to: string, mode: number): Promise<void>
{
  // Let the filesystem copy the contents directly. This saves us from
  // having to read the entire source file into memory merely to pass it
  // back to the filesystem as part of a write.
  //
  // Note that copyFile () makes no atomicity guarantee for the copy
  // itself. This is fine for our purposes since the destination is
  // still being prepared and the caller will only put it in place
  // after we have successfully returned.
  //
  await copyFile (from, to);

  // Reopen the copy for writing without truncating it. We need the
  // handle to finish preparing the file and, in particular, to flush
  // the contents that copyFile () has just written.
  //
  await using h = await open_disposable (to, "r+");

  // Establish the mode requested by the caller. We may have obtained
  // the contents from a file whose permissions were appropriate for
  // its original use but which need not be appropriate for the file
  // we are preparing here.
  //
  // Do this before flushing the file so that we can make the change
  // to its metadata durable together with its contents.
  //
  await h.handle.chmod (mode);

  // As with write_synced (), we want the contents on disk before the
  // caller makes the file visible at its final path.
  //
  // Note that we don't flush the containing directory here. The caller
  // has yet to perform the rename that completes the replacement and
  // it is that change to the directory that needs to be made durable.
  //
  await h.handle.sync ();
}
