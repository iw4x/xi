import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";

import {
  tmpdir,
} from "node:os";

import {
  join,
} from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import {
  secret,
} from "../../../../xi/shared/secret";

import {
  node_atomic_ops,
} from "../../../../xi/main/platform/atomic-file";

import {
  file_credential_store,
} from "../../../../xi/main/services/credentials";

import type {
  credentials_load,
  encryptor,
  logger,
} from "../../../../xi/main/core/contract";

let dir  = "";
let path = "";

beforeEach (async () =>
{
  dir  = await mkdtemp (join (tmpdir (), "xi-credentials-"));
  path = join (dir, "credentials.json");
});

afterEach (async () =>
{
  await rm (dir, {recursive: true, force: true});
});

const token = "a-refresh-token";

// An encryptor that reverses the bytes, which is enough to tell ciphertext
// from plaintext, and one that can't decrypt.
//
function
make_encryptor (available = true, decrypts = true): encryptor
{
  return {
    available: () => Promise.resolve (available),
    encrypt:   (text) => Promise.resolve (Buffer.from (text).reverse ()),
    decrypt:   (data) => decrypts
      ? Promise.resolve (Buffer.from (data).reverse ().toString ())
      : Promise.reject (new Error ("the keyring changed")),
  };
}

interface records
{
  readonly log:   logger;
  readonly whats: string[];
}

function
make_log (): records
{
  const whats: string[] = [];
  const push  = (what: string): void => {whats.push (what);};

  return {
    log:   {debug: push, info: push, warn: push, error: push},
    whats,
  };
}

function
make_store (enc: encryptor = make_encryptor (),
            r: records = make_log ()): file_credential_store
{
  return new file_credential_store (path, enc, r.log);
}

// Return the account and the token's value of a load, null for none, and
// the kind otherwise.
//
function
saved (l: credentials_load): [string, string] | null | string
{
  switch (l.kind)
  {
    case "saved":  return [l.account, l.token.reveal ()];
    case "none":   return null;
    case "failed": return l.kind;
  }
}

describe ("save and load", () =>
{
  test ("no file is no token", async () =>
  {
    expect (saved (await make_store ().load ())).toBeNull ();
  });

  test ("a saved token loads, and only its ciphertext is kept", async () =>
  {
    expect (await make_store ().save ("user", new secret (token))).toEqual (
      {kind: "done"});

    expect (saved (await make_store ().load ())).toEqual (["user", token]);
    expect (await readFile (path, "utf8")).not.toContain (token);
  });

  test ("without a secret store a save writes nothing", async () =>
  {
    const r = make_log ();
    const s = make_store (make_encryptor (false), r);

    expect (await s.save ("user", new secret (token))).toEqual (
      {kind: "done"});
    expect (await readdir (dir)).toEqual ([]);
    expect (r.whats).toEqual (["no secret store, so the token isn't saved"]);
  });

  test ("without a secret store a saved file is no token", async () =>
  {
    await make_store ().save ("user", new secret (token));

    expect (saved (await make_store (make_encryptor (false)).load ()))
      .toBeNull ();
  });

  test ("a token that doesn't decrypt is no token, and logged", async () =>
  {
    const r = make_log ();

    await make_store ().save ("user", new secret (token));

    expect (saved (await make_store (make_encryptor (true, false), r).load ()))
      .toBeNull ();
    expect (r.whats).toEqual (["unable to decrypt the saved token"]);
  });

  test.each ([
    {what: "not JSON",        text: "{nope"},
    {what: "another version", text: '{"version": 2, "account": "u", ' +
                                    '"token": "YQ=="}'},
    {what: "no account",      text: '{"version": 1, "account": "", ' +
                                    '"token": "YQ=="}'},
    {what: "not base64",      text: '{"version": 1, "account": "u", ' +
                                    '"token": "a b"}'},
    {what: "an extra field",  text: '{"version": 1, "account": "u", ' +
                                    '"token": "YQ==", "x": 1}'},
  ]) ("$what is no token", async ({text}) =>
  {
    await writeFile (path, text);

    expect (saved (await make_store ().load ())).toBeNull ();
  });

  test ("a file that can't be read is a failure", async () =>
  {
    await mkdir (path);

    expect (saved (await make_store ().load ())).toBe ("failed");
  });

  test ("a failed write is a failure", async () =>
  {
    const s = new file_credential_store (
      path, make_encryptor (), make_log ().log, {
        ...node_atomic_ops,
        rename: (): Promise<void> => Promise.reject (new Error ("full")),
      });

    expect ((await s.save ("user", new secret (token))).kind).toBe ("failed");
  });
});

describe ("remove", () =>
{
  test ("removes the saved token", async () =>
  {
    await make_store ().save ("user", new secret (token));

    expect (await make_store ().remove ()).toEqual ({kind: "done"});
    expect (await readdir (dir)).toEqual ([]);
  });

  test ("nothing to remove is done", async () =>
  {
    expect (await make_store ().remove ()).toEqual ({kind: "done"});
  });

  test ("a failure to remove is a failure", async () =>
  {
    await mkdir (path);
    await writeFile (join (path, "x"), "");

    expect ((await make_store ().remove ()).kind).toBe ("failed");
  });
  // The runtime doesn't wait for a save, so a removal can be asked for
  // while one is still encrypting.
  //
  test ("a removal waits for the save asked for before it", async () =>
  {
    const d = Promise.withResolvers<Uint8Array> ();
    const s = make_store ({...make_encryptor (), encrypt: () => d.promise});

    const saving   = s.save ("user", new secret (token));
    const removing = s.remove ();

    d.resolve (Buffer.from (token).reverse ());

    expect (await saving).toEqual ({kind: "done"});
    expect (await removing).toEqual ({kind: "done"});
    expect (await readdir (dir)).toEqual ([]);
  });

  test ("a save that throws doesn't hold up the removal after it", async () =>
  {
    const s = make_store ({
      ...make_encryptor (),
      available: () => Promise.reject (new Error ("no keyring")),
    });

    await expect (s.save ("user", new secret (token))).rejects.toThrow ();
    expect (await s.remove ()).toEqual ({kind: "done"});
  });
});
