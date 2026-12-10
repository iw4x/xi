import {
  readFile,
  unlink,
} from "node:fs/promises";

import {
  exact,
  try_plain,
  try_text,
} from "../../shared/decode";

import {
  secret,
} from "../../shared/secret";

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
  commit_result,
  credential_store,
  credentials_load,
  encryptor,
  logger,
} from "../core/contract";

// The saved Steam credentials (credentials.json), which consist of the
// account name and the refresh token encrypted using the platform's secret
// store (safeStorage in the case of Electron).
//
// From the application's point of view, keeping the refresh token across
// runs is a convenience. If we don't have a usable token, then we can
// always ask the user to sign in again. In particular, we don't require
// the system to have a secret store in order to use the application.
//
// Note that we leave the encryption of the token to the encryptor and
// never fall back to saving it in clear text. On a system where encryption
// is unavailable, the Steam session is effectively limited to the current
// run as far as Xi is concerned.
//
export class file_credential_store implements credential_store
{
  readonly #path: string;
  readonly #enc:  encryptor;
  readonly #log:  logger;
  readonly #ops:  atomic_ops;

  // The completion of the last operation that modifies the credentials
  // file, irrespective of whether that operation succeeded.
  //
  // The runtime saves a refresh token as it receives it from Steam and
  // doesn't wait for the save to complete before going about its business.
  // So it is quite possible for us to still be writing the token when the
  // runtime decides that it no longer wants it (the user has abandoned the
  // session, for example).
  //
  // If we were to let the two operations proceed independently, then we
  // could end up removing the file only to have the earlier save replace
  // it a little later. As far as the runtime is concerned the credentials
  // would have been removed, yet on the next start we would try to sign
  // in with them again.
  //
  // To prevent this, we perform the modifications in the order in which
  // they are requested. Initially there is nothing to wait for.
  //
  #last: Promise<void> = Promise.resolve ();

  constructor (path: string,
               enc: encryptor,
               log: logger,
               ops: atomic_ops = node_atomic_ops)
  {
    this.#path = path;
    this.#enc  = enc;
    this.#log  = log;
    this.#ops  = ops;
  }

  async load (): Promise<credentials_load>
  {
    let text: string;

    // See if we have anything saved from a previous run before consulting
    // the encryptor. In the common case of a first run there won't be a
    // credentials file yet and there is nothing for us to decrypt.
    //
    // Note that we distinguish the absence of the file from the failure
    // to read it. If the file exists but we cannot read it (say, the
    // permissions on the application's directory have changed), then the
    // caller should know about the underlying file system problem.
    //
    try
    {
      text = await readFile (this.#path, "utf8");
    }
    catch (e)
    {
      return not_found (e) ? {kind: "none"} : {kind: "failed", error: e};
    }

    // We may have been able to encrypt the token on the previous run but
    // may no longer have access to the secret store. For example, on
    // Linux the user could be running the application in a different
    // desktop environment where the previously used keyring is
    // unavailable.
    //
    // In this case there isn't much we can do with the file for now.
    // Proceed as if we didn't have any saved credentials. Note that we
    // leave the file alone since the secret store may become available
    // again on a subsequent run.
    //
    if (!await this.#enc.available ())
    {
      this.#log.info ("no secret store for the saved token");
      return {kind: "none"};
    }

    // Before attempting to decrypt anything, make sure we recognize the
    // file format and have the encrypted representation of the token that
    // the encryptor expects.
    //
    // There is little point in failing the load over a malformed file
    // since the only useful course of action for the user would be to
    // sign in again. A successful sign-in should eventually give us a
    // new token with which we can replace this file.
    //
    const f = try_parse_credentials (text);

    if (f === null)
    {
      this.#log.warn ("ignoring an invalid credentials file");
      return {kind: "none"};
    }

    try
    {
      // The fact that we have access to a secret store doesn't necessarily
      // mean it is the same one that was used to encrypt the token. The
      // file could have come from a different machine, for example.
      //
      // If we manage to decrypt it, put the resulting token back into a
      // secret before handing it to the caller. The clear text should
      // only be exposed where it is actually needed (when passing it to
      // Steam, for example).
      //
      // Note that at this point all we know is that we have recovered the
      // token. Whether Steam still accepts it is something we will find
      // out when we try to establish the session.
      //
      const token = new secret (await this.#enc.decrypt (f.data));
      return {kind: "saved", account: f.account, token};
    }
    catch (e)
    {
      // Presumably the key with which the token was encrypted is no longer
      // available to us or there is something wrong with the ciphertext.
      // Either way, there is no usable token to return to the caller.
      //
      // Keep the underlying error in the log since otherwise it would be
      // difficult to tell why we keep asking the user to sign in on every
      // start.
      //
      this.#log.error ("unable to decrypt the saved token", e);
      return {kind: "none"};
    }
  }

  save (account: string, token: secret): Promise<commit_result>
  {
    // The save proper may have to wait for an earlier modification of the
    // file. Capture the credentials belonging to this particular request
    // so that we can perform it in its entirety when its turn comes.
    //
    // Note that this includes the encryption of the token. We want the
    // whole save to be ordered with respect to remove(), including any
    // time we spend waiting for the secret store.
    //
    return this.#queue (() => this.#save (account, token));
  }

  remove (): Promise<commit_result>
  {
    // Wait for any outstanding saves before removing the file (see
    // #last above). By the time this removal has completed successfully,
    // none of the saves requested before it can write the token back.
    //
    return this.#queue (() => this.#remove ());
  }

  // Arrange for a modification of the file to run once all the preceding
  // modifications have completed.
  //
  // Each invocation gets its own result. Internally all we need to retain
  // is a promise that tells the next invocation when it can proceed.
  //
  #queue (f: () => Promise<commit_result>): Promise<commit_result>
  {
    // At this point #last represents the end of the queue. Append our
    // operation to it without starting the operation itself just yet.
    // Note that we update #last below before returning control to the
    // caller, so another invocation will see our operation as part of
    // the queue even if f() has yet to be called.
    //
    const r = this.#last.then (f);

    // All that matters to the next operation is that this one has stopped
    // modifying the file. A failed save, for example, shouldn't prevent
    // us from attempting to remove whatever credentials are still on
    // disk.
    //
    // So make the promise used for sequencing resolve in either case.
    // Without the rejection handler, an exception escaping one operation
    // would cause all subsequent operations to be skipped by then().
    //
    // Note that we return r itself to the caller so that it still sees
    // the actual outcome of its operation.
    //
    this.#last = r.then (() => {}, () => {});
    return r;
  }

  async #save (account: string, token: secret): Promise<commit_result>
  {
    // See if we can persist the token securely on this system. It is quite
    // possible to establish a Steam session on a system where there is
    // no usable secret store (a minimal Linux installation, for example).
    //
    // We consider the save in this case to have completed successfully
    // without writing anything. There is no persistent credential the
    // rest of the application depends on having at this point and the
    // current Steam session can proceed as usual.
    //
    // @@ If there is already a credentials file from an earlier run, we
    //    leave it in place. Should we perhaps remove it here, especially
    //    if the user has since signed in with a different account?
    //
    if (!await this.#enc.available ())
    {
      this.#log.info ("no secret store, so the token isn't saved");
      return {kind: "done"};
    }

    try
    {
      // This is where we need access to the clear text of the token.
      // Pass it directly to the encryptor so that everything we deal
      // with from this point on is its encrypted representation.
      //
      const data = await this.#enc.encrypt (token.reveal ());

      // The encryptor gives us an arbitrary sequence of bytes which we
      // need to represent in JSON without losing any of them. Use base64
      // for this purpose.
      //
      // The account name itself is kept in clear text. It belongs to
      // the token in the sense that it tells the caller which account
      // the token was obtained for.
      //
      // We keep a version in the file so that if we ever change the way
      // we represent the saved credentials, we can recognize the files
      // written by earlier versions of the application (and potentially
      // recover the credentials from them).
      //
      const text = JSON.stringify ({
        version: 1,
        account,
        token:   Buffer.from (data).toString ("base64"),
      }) + "\n";

      // We will normally be replacing the previous token here. Since the
      // file is small, it may be tempting to simply open it for writing
      // and write out the new contents. The trouble with that is that
      // we would truncate the existing file before we know that we can
      // write the new one in its entirety.
      //
      // Use the atomic file replacement machinery so that, for example,
      // running out of disk space during the write doesn't leave us with
      // half a credentials file in place of the previously usable one.
      // The durability guarantees are those provided by replace_file()
      // on the underlying platform.
      //
      await replace_file (this.#path, text, this.#ops);
      return {kind: "done"};
    }
    catch (e)
    {
      // At this point we established that we should be able to save the
      // token and then failed somewhere in the process of doing so.
      // Report the failure to the caller, which can decide what to do
      // about the fact that the new token hasn't been saved successfully.
      //
      return {kind: "failed", error: e};
    }
  }

  async #remove (): Promise<commit_result>
  {
    // By the time we get here, all the preceding modifications of the
    // credentials file have completed. So there is no earlier save still
    // in progress that could recreate the file after we unlink it.
    //
    try
    {
      await unlink (this.#path);
    }
    catch (e)
    {
      // It is quite normal for there to be no credentials file here.
      // Perhaps we never managed to save the token in the first place
      // or we are retrying an operation that has already removed it.
      //
      // What we are trying to establish here is the absence of the file,
      // which in this case is already the state of affairs. Any other
      // error leaves us without that assurance and must be reported to
      // the caller.
      //
      if (!not_found (e))
        return {kind: "failed", error: e};
    }

    return {kind: "done"};
  }
}

// The in-memory representation of the credentials file after decoding
// its JSON representation. Note that the token is still encrypted at
// this point. Decoding the file doesn't require access to the secret
// store.
//
interface credentials_file
{
  readonly account: string;
  readonly data:    Uint8Array;
}

// Try to interpret the contents of a credentials file using the file
// format we currently write. Return null if we cannot make sense of it.
//
function
try_parse_credentials (text: string): credentials_file | null
{
  let v: unknown;

  // The contents come from disk and could be pretty much anything. In
  // particular, there is no guarantee that the file was written by this
  // application (or that the application managed to finish writing it
  // if it predates the atomic replacement machinery).
  //
  // Treat the inability to parse it as JSON the same way we treat an
  // unrecognized credentials file further below.
  //
  try
  {
    v = JSON.parse (text);
  }
  catch
  {
    return null;
  }

  // Having successfully parsed the JSON doesn't tell us much about the
  // actual structure of the file yet. See if we have an object with the
  // set of members that we recognize.
  //
  // For now we only support the file format we write ourselves. If we
  // introduce another version, then presumably we will want to dispatch
  // on the version before checking the rest of the object's members.
  //
  const o = try_plain (v);

  if (o === null || !exact (o, ["version", "account", "token"]))
    return null;

  const account = try_text (o["account"]);
  const token   = try_text (o["token"]);

  // Make sure this is a version of the file we know how to read and that
  // its members have the expected types.
  //
  // Note that Buffer.from() is quite liberal in what it accepts as
  // base64. In particular, it can silently skip characters that don't
  // belong to the alphabet, leaving us with a sequence of bytes from
  // what was ostensibly a malformed string.
  //
  // Since we know precisely which alphabet we use when writing the file,
  // we can at least check that the string consists of characters from
  // that alphabet followed by at most two padding characters.
  //
  // @@ This is only a superficial check of the base64 representation.
  //    For example, we don't check the relationship between its length
  //    and the number of padding characters. We leave it to the
  //    encryptor to deal with any unusable ciphertext that results.
  //
  if (o["version"] !== 1                          ||
      account === null                            ||
      token === null                              ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test (token))
    return null;

  // Recover the bytes originally returned by the encryptor. Whether
  // these bytes actually represent a token that we can decrypt on this
  // machine is something for load() to establish.
  //
  return {account, data: Buffer.from (token, "base64")};
}
