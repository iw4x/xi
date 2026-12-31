import {
  mkdir,
  mkdtemp,
  readdir,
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
  expect,
  test,
} from "vitest";

import {
  make_remove,
} from "../../../../xi/main/operations/remove";

import {
  file_tree,
} from "../../../../xi/main/services/tree";

import {
  installed,
} from "../core/fixtures";

import type {
  remove_deps,
} from "../../../../xi/main/operations/remove";

import type {
  commit_result,
  library_result,
  outcome,
} from "../../../../xi/main/core/contract";

import type {
  failure,
} from "../../../../xi/shared/view";

let base = "";
let root = "";

beforeEach (async () =>
{
  base = await mkdtemp (join (tmpdir (), "xi-remove-"));
  root = join (base, "root");

  await mkdir (join (root, ".xi"), {recursive: true});
  await writeFile (join (root, "iw4x.exe"), "x");
  await mkdir (join (base, "icons"));
});

afterEach (async () =>
{
  await rm (base, {recursive: true, force: true});
});

interface fake
{
  readonly deps:  remove_deps;
  readonly calls: string[];
}

function
make_fake (library: library_result = {kind: "done"},
           commit: commit_result = {kind: "done"}): fake
{
  const calls: string[] = [];

  return {
    calls,
    deps: {
      icons:     join (base, "icons"),
      make_tree: (r) => new file_tree (r, join (base, "home")),
      shortcuts: {
        make:    () => Promise.reject (new Error ("no make")),
        missing: () => Promise.reject (new Error ("no missing")),
        remove:  (p): Promise<void> =>
        {
          calls.push (`remove ${String (p.desktop)} ${String (p.menu)}`);
          return Promise.resolve ();
        },
      },
      library: {
        add:     () => Promise.reject (new Error ("no add")),
        missing: () => Promise.reject (new Error ("no missing")),
        remove:  (r): Promise<library_result> =>
        {
          calls.push (`remove library ${r}`);
          return Promise.resolve (library);
        },
      },
      store: {
        load:   () => Promise.reject (new Error ("no load")),
        commit: (r): Promise<commit_result> =>
        {
          calls.push (`commit ${r.installation === null ? "none" : "some"}`);
          return Promise.resolve (commit);
        },
      },
      credentials: {
        load:   () => Promise.reject (new Error ("no load")),
        save:   () => Promise.reject (new Error ("no save")),
        remove: (): Promise<commit_result> =>
        {
          calls.push ("remove token");
          return Promise.resolve ({kind: "done"});
        },
      },
    },
  };
}

function
settled (o: outcome<null, failure>): null | failure | "cancelled"
{
  switch (o.kind)
  {
    case "done":      return null;
    case "cancelled": return "cancelled";
    case "failed":    return "kind" in o.failure
      ? {code: "XI-0002", class: "other"}
      : o.failure;
  }
}

const sig = new AbortController ().signal;

test ("everything goes, the token with the settings", async () =>
{
  const f = make_fake ();

  expect (settled (await make_remove (f.deps) (
    {installation: {...installed, root}, settings: true}, sig, () => {})))
    .toBeNull ();

  expect (await readdir (base)).toEqual ([]);
  expect (f.calls).toEqual (["remove true true", `remove library ${root}`,
                             "commit none", "remove token"]);
});

test ("without the settings the token stays", async () =>
{
  const f = make_fake ();

  const x = {installation: {...installed, root}, settings: false};

  await make_remove (f.deps) (x, sig, () => {});

  expect (f.calls).not.toContain ("remove token");
});

test ("a directory that isn't an installation is refused", async () =>
{
  await rm (join (root, ".xi"), {recursive: true});

  const f = make_fake ();

  expect (settled (await make_remove (f.deps) (
    {installation: {...installed, root}, settings: true}, sig, () => {})))
    .toEqual ({code: "XI-3005", class: "other"});
  expect (await readdir (root)).toEqual (["iw4x.exe"]);
  expect (f.calls).not.toContain ("commit none");
});

test ("a commit that fails is classified, the token kept", async () =>
{
  const e = Object.assign (new Error ("x"), {code: "EACCES"});
  const f = make_fake ({kind: "done"}, {kind: "failed", error: e});

  expect (settled (await make_remove (f.deps) (
    {installation: {...installed, root}, settings: true}, sig, () => {})))
    .toEqual ({code: "XI-3001", class: "other"});
  expect (f.calls).not.toContain ("remove token");
});

test ("refused access stops before the installation", async () =>
{
  const f = make_fake ({kind: "access_refused"});

  expect (settled (await make_remove (f.deps) (
    {installation: {...installed, root}, settings: true}, sig, () => {})))
    .toEqual ({code: "XI-6002", class: "other"});
  expect ((await readdir (root)).sort ()).toEqual ([".xi", "iw4x.exe"]);
});

test ("a Steam that won't exit stops before the installation", async () =>
{
  const f = make_fake ({kind: "steam_running"});

  expect (settled (await make_remove (f.deps) (
    {installation: {...installed, root}, settings: true}, sig, () => {})))
    .toEqual ({code: "XI-6001", class: "other"});
  expect ((await readdir (root)).sort ()).toEqual ([".xi", "iw4x.exe"]);
});
