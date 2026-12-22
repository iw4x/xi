import {
  mkdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";

import {
  join,
} from "node:path";

export interface files
{
  read (name: string): Promise<Uint8Array | null>;
  write (name: string, data: Uint8Array): Promise<void>;
}

function
missing (e: unknown): boolean
{
  // In most cases the files we deal with here contain information that
  // we have obtained from Steam during some previous invocation of the
  // client. So the absence of a file is a perfectly legitimate outcome
  // (for example, if this is the first time we are signing in).
  //
  // We still want to distinguish this case from one where we couldn't
  // establish whether there was anything saved on account of some
  // problem accessing the file.
  //
  return e instanceof Error && "code" in e && e.code === "ENOENT";
}

export function
directory_files (d: string): files
{
  return {
    read: async (name): Promise<Uint8Array | null> =>
    {
      // Note that we don't necessarily have the directory itself yet.
      // From our caller's point of view this amounts to much the same
      // thing as the directory being there without the requested file
      // in it: there is no previously saved information to make use of.
      //
      try
      {
        return await readFile (join (d, name));
      }
      catch (e)
      {
        if (missing (e))
          return null;

        throw e;
      }
    },

    write: async (name, data): Promise<void> =>
    {
      // There is little reason to create the directory until we actually
      // have something to put in it. In particular, we may go through
      // several unsuccessful attempts at signing in without ever
      // obtaining anything worth keeping for the next invocation.
      //
      await mkdir (d, {recursive: true});

      const p = join (d, name);
      const t = `${p}.tmp`;

      // Some of the information we save here may have taken a fair amount
      // of effort on the part of the user to obtain. It would be somewhat
      // unfortunate if an interrupted write left us without either the
      // previously saved information or its replacement.
      //
      // So first write the replacement alongside the existing file and
      // only once we have managed to write all of it do we rename it over
      // the original. Until the rename, anyone reading the original file
      // should continue to see its previous contents in their entirety.
      //
      // Note that there may still be a temporary file left behind if we
      // are interrupted before the rename. We will overwrite it the next
      // time we attempt to save information under this name.
      //
      // @@ This assumes there aren't two invocations trying to replace
      //    the same file concurrently. Should we use a unique temporary
      //    file name for each write?
      //
      // @@ We currently make no provisions for synchronizing the file
      //    and directory with the underlying storage. What we are trying
      //    to deal with here is an incomplete write as observed by
      //    another reader or following termination of the process.
      //
      await writeFile (t, data);
      await rename (t, p);
    },
  };
}

export function
machine_token_file (account: string): string
{
  // Steam may give us some machine authentication data which we can
  // present to it during a subsequent sign-in using the same account.
  // So there is some value in keeping this information around for each
  // account that has been used on this machine.
  //
  // Account names are case-insensitive as far as Steam authentication is
  // concerned. Normalize the name here so that signing in to the same
  // account using a different spelling doesn't cause us to overlook the
  // information we have previously saved for it.
  //
  return `machineAuthToken.${account.toLowerCase ()}.txt`;
}

export function
depot_key_file (app: number, depot: number): string
{
  // We use both IDs to mirror the way in which we identify a key when
  // requesting it from Steam.
  //
  // Note that there is no account identity involved here. The key pertains
  // to the depot contents and we expect to be able to reuse it across
  // installations of the same app, irrespective of which Steam account
  // was used to obtain it.
  //
  // Whether the account currently being used is entitled to download the
  // depot in question is something we establish separately.
  //
  return `depot_key_${String (app)}_${String (depot)}.bin`;
}
