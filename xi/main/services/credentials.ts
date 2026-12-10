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

// The saved Steam refresh token: credentials.json in the directory given,
// with the token encrypted by the encryptor (safeStorage).
//
// The token is a convenience: without it the user signs in again. So a file
// that we can't make sense of is no token, and a save without a secret store
// writes nothing and succeeds.
//
export class file_credential_store implements credential_store
{
  readonly #path: string;
  readonly #enc:  encryptor;
  readonly #log:  logger;
  readonly #ops:  atomic_ops;

  // The last save and removal asked for, settled either way. The runtime
  // doesn't wait for a save, so one can still run when a removal is asked
  // for, and the removal must not finish first only to have the save write
  // the token back.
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

    try
    {
      text = await readFile (this.#path, "utf8");
    }
    catch (e)
    {
      return not_found (e) ? {kind: "none"} : {kind: "failed", error: e};
    }

    if (!await this.#enc.available ())
    {
      this.#log.info ("no secret store for the saved token");
      return {kind: "none"};
    }

    const f = try_parse_credentials (text);

    if (f === null)
    {
      this.#log.warn ("ignoring an invalid credentials file");
      return {kind: "none"};
    }

    try
    {
      const token = new secret (await this.#enc.decrypt (f.data));
      return {kind: "saved", account: f.account, token};
    }
    catch (e)
    {
      this.#log.error ("unable to decrypt the saved token", e);
      return {kind: "none"};
    }
  }

  save (account: string, token: secret): Promise<commit_result>
  {
    return this.#queue (() => this.#save (account, token));
  }

  remove (): Promise<commit_result>
  {
    return this.#queue (() => this.#remove ());
  }

  // Run f once everything asked for before it has settled.
  //
  #queue (f: () => Promise<commit_result>): Promise<commit_result>
  {
    const r = this.#last.then (f);

    this.#last = r.then (() => {}, () => {});
    return r;
  }

  async #save (account: string, token: secret): Promise<commit_result>
  {
    if (!await this.#enc.available ())
    {
      this.#log.info ("no secret store, so the token isn't saved");
      return {kind: "done"};
    }

    try
    {
      const data = await this.#enc.encrypt (token.reveal ());
      const text = JSON.stringify ({
        version: 1,
        account,
        token:   Buffer.from (data).toString ("base64"),
      }) + "\n";

      await replace_file (this.#path, text, this.#ops);
      return {kind: "done"};
    }
    catch (e)
    {
      return {kind: "failed", error: e};
    }
  }

  async #remove (): Promise<commit_result>
  {
    try
    {
      await unlink (this.#path);
    }
    catch (e)
    {
      if (!not_found (e))
        return {kind: "failed", error: e};
    }

    return {kind: "done"};
  }
}

// The decoded file: the account, and the token's ciphertext.
//
interface credentials_file
{
  readonly account: string;
  readonly data:    Uint8Array;
}

function
try_parse_credentials (text: string): credentials_file | null
{
  let v: unknown;

  try
  {
    v = JSON.parse (text);
  }
  catch
  {
    return null;
  }

  const o = try_plain (v);

  if (o === null || !exact (o, ["version", "account", "token"]))
    return null;

  const account = try_text (o["account"]);
  const token   = try_text (o["token"]);

  // Buffer's decoder skips what isn't base64, so check the alphabet first.
  //
  if (o["version"] !== 1                          ||
      account === null                            ||
      token === null                              ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test (token))
    return null;

  return {account, data: Buffer.from (token, "base64")};
}
