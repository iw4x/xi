import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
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
  expect,
  test,
} from "vitest";

import {
  secret,
} from "../../../../xi/shared/secret";

import {
  make_load,
} from "../../../../xi/main/operations/load";

import {
  file_tree,
} from "../../../../xi/main/services/tree";

import {
  installed,
} from "../core/fixtures";

import type {
  credentials_load,
  load_value,
  record,
  store_load,
} from "../../../../xi/main/core/contract";

import type {
  failure,
} from "../../../../xi/shared/view";

let base = "";
let root = "";

beforeEach (async () =>
{
  base = await mkdtemp (join (tmpdir (), "xi-load-"));
  root = join (base, "root");
  await mkdir (root);
});

afterEach (async () =>
{
  await rm (base, {recursive: true, force: true});
});

const sig = new AbortController ().signal;

// Return the outcome of a load from the store's and the credential store's
// answers, with the tree on the test's directories.
//
async function
load (s: store_load,
      c: credentials_load = {kind: "none"}): Promise<load_value | failure>
{
  const f = make_load ({
    store:       {
      load:   () => Promise.resolve (s),
      commit: () => Promise.reject (new Error ("no commit in a load")),
    },
    credentials: {
      load:   () => Promise.resolve (c),
      save:   () => Promise.reject (new Error ("no save in a load")),
      remove: () => Promise.reject (new Error ("no remove in a load")),
    },
    make_tree: (r) => new file_tree (r, join (base, "home")),
  });

  const o = await f (null, sig, () => {});

  switch (o.kind)
  {
    case "done":      return o.value;
    case "failed":    return "kind" in o.failure
      ? {code: "XI-0002", class: "other"}
      : o.failure;
    case "cancelled": throw new Error ("a load is never cancelled");
  }
}

function
loaded (): store_load
{
  const r: record = {version: 2, installation: {...installed, root}};
  return {kind: "loaded", record: r};
}

test ("no record is no installation, without a journal", async () =>
{
  expect (await load ({kind: "missing"})).toEqual (
    {record: {kind: "missing"}, token: null, journal: false});
});

test ("a record without an installation has no journal", async () =>
{
  const r: record = {version: 2, installation: null};

  expect (await load ({kind: "loaded", record: r})).toMatchObject (
    {journal: false});
});

test ("a saved token gives its account, never the token", async () =>
{
  const c: credentials_load = {kind:    "saved",
                               account: "user",
                               token:   new secret ("t")};
  const v = await load ({kind: "missing"}, c);

  expect (v).toMatchObject ({token: {account: "user"}});
  expect (JSON.stringify (v)).not.toContain ("redacted");
});

test ("a credential store that fails is no token", async () =>
{
  expect (await load ({kind: "missing"},
                      {kind: "failed", error: new Error ("x")}))
    .toMatchObject ({token: null});
});

test ("a store that fails fails the load, classified", async () =>
{
  const e = Object.assign (new Error ("x"), {code: "EACCES"});

  expect (await load ({kind: "failed", error: e})).toEqual (
    {code: "XI-3001", class: "other"});
});

test ("the commit journal is found", async () =>
{
  expect (await load (loaded ())).toMatchObject ({journal: false});

  await mkdir (join (root, ".xi"));
  await writeFile (join (root, ".xi/commit.json"), "{}");

  expect (await load (loaded ())).toMatchObject ({journal: true});
});

test ("a missing installation has no journal", async () =>
{
  await rm (root, {recursive: true});

  expect (await load (loaded ())).toMatchObject ({journal: false});
});

test ("a state directory that is a link fails the load", async () =>
{
  await mkdir (join (base, "elsewhere"));
  await symlink (join (base, "elsewhere"), join (root, ".xi"));

  expect (await load (loaded ())).toEqual (
    {code: "XI-3004", class: "other"});
});
