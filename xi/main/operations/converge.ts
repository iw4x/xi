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
  plan_content,
} from "./plan-content";

import type {
  file_path,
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
  owned_file,
  step,
} from "./content-state";

// The IW4x engine: bring an installation's IW4x files to a target, and
// finish a commit that was cut short.
//
// Survey, plan, stage, commit. The plan is a pure function (see
// plan-content.ts), the staging can be cancelled and resumed, and the
// commit is journaled in .xi/commit.json, each step idempotent, so that
// recovery can carry on from the last one marked done.
//

export interface converge_deps
{
  readonly cdn: cdn;
  readonly log: logger;
}

export type converge_result =
  | {readonly kind: "done"}
  | {readonly kind: "cancelled"}
  | {readonly kind: "failed"; readonly failure: failure};

// What stops the engine, thrown inside this module and returned as its
// result.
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

function
value_of<value> (r: tree_result<value>): value
{
  if (r.kind === "failed")
    throw new stop ({kind: "failed", failure: classify_tree (r.error)});

  return r.value;
}

async function
run (f: () => Promise<void>): Promise<converge_result>
{
  try
  {
    await f ();
    return {kind: "done"};
  }
  catch (e)
  {
    if (e instanceof stop)
      return e.result;

    throw e;
  }
}

// Return the manifests of the target's builds, which never change.
//
export async function
fetch_manifests (c: cdn,
                 t: target,
                 sig: AbortSignal): Promise<manifest[] | converge_result>
{
  const r: manifest[] = [];

  for (const b of t.builds)
  {
    const m = await c.manifest (b.component, b.build, sig);

    if (m.kind === "failed")
    {
      return m.error.kind === "aborted"
        ? {kind: "cancelled"}
        : {kind: "failed", failure: classify_cdn (m.error)};
    }

    r.push (m.value);
  }

  return r;
}

// Return what Xi owns. A record that doesn't decode owns nothing, which
// only costs hashing every file, and never removes one.
//
async function
read_owned (t: tree, log: logger): Promise<owned_file[]>
{
  const text = value_of (await t.read_state ("content.json"));

  if (text === null)
    return [];

  const fs = try_parse_content (text);

  if (fs === null)
  {
    log.warn ("unable to decode the installation's content record");
    return [];
  }

  return fs;
}

// Return the digest of the file at each path, null when there is no file,
// trusting the record's digest when the size and time match.
//
async function
survey (t: tree,
        paths: readonly file_path[],
        owned: readonly owned_file[])
  : Promise<Map<file_path, sha256_digest | null>>
{
  const r = new Map<file_path, sha256_digest | null> ();
  const records = new Map (owned.map ((o) => [o.path, o]));

  for (const p of paths)
  {
    if (r.has (p))
      continue;

    const s = value_of (await t.stat (p));

    if (s.kind !== "file")
    {
      r.set (p, null);
      continue;
    }

    const o = records.get (p);

    const trusted = o !== undefined && o.size === s.size &&
                    o.mtime_ms === s.mtime_ms;

    r.set (p, trusted ? o.sha256 : value_of (await t.hash (p)));
  }

  return r;
}

// Bring the files at the tree to the manifests, reporting the bytes staged.
//
export function
converge (deps: converge_deps,
          t: tree,
          ms: readonly manifest[],
          sig: AbortSignal,
          report: (done: number, total: number) => void)
  : Promise<converge_result>
{
  return run (async () =>
  {
    // Survey the target's files and the sources of the moves, which only
    // matter when Xi owns them.
    //
    const owned = await read_owned (t, deps.log);
    const files = ms.flatMap ((m) => m.files);
    const moves = ms.flatMap ((m) => m.moves);
    const mine  = new Set (owned.map ((o) => o.path.toLowerCase ()));

    const sources = moves
      .map ((m) => m.from)
      .filter ((p) => mine.has (p.toLowerCase ()));

    const disk = await survey (t,
                               [...files.map ((f) => f.path), ...sources],
                               owned);

    const p = plan_content ({files,
                             moves,
                             removes: ms.flatMap ((m) => m.removes),
                             owned,
                             disk});

    // Stage every object the plan needs, which the CDN client resumes.
    //
    const total = p.objects.reduce ((n, o) => n + o.size, 0);
    let done    = 0;

    report (done, total);

    for (const o of p.objects)
    {
      const path = value_of (await t.staging (o.sha256));
      const r    = await deps.cdn.object (o.sha256, o.size, path, sig,
                                          (n) => {report (done + n, total);});

      if (r.kind === "failed")
      {
        throw new stop (r.error.kind === "aborted"
          ? {kind: "cancelled"}
          : {kind: "failed", failure: classify_cdn (r.error)});
      }

      done += o.size;
    }

    // Commit, which is no longer cancellable.
    //
    await commit (t, {done: 0, steps: p.steps, content: p.content});
  });
}

// Finish the commit of the journal in the tree, if there is one.
//
export function
recover (t: tree): Promise<converge_result>
{
  return run (async () =>
  {
    const text = value_of (await t.read_state ("commit.json"));

    if (text === null)
      return;

    const j = try_parse_journal (text);

    if (j === null)
      throw new stop ({kind:    "failed",
                       failure: {code: "XI-3002", class: "other"}});

    await commit (t, j);
  });
}

// Carry out the journal's steps from the one after the last done, marking
// each, then record the content and forget the journal and the staging.
//
async function
commit (t: tree, j: journal): Promise<void>
{
  value_of (await t.write_state ("commit.json", format_journal (j)));

  for (let i = j.done; i < j.steps.length; i++)
  {
    const s = j.steps[i];

    if (s !== undefined)
      await carry_out (t, s);

    value_of (await t.write_state ("commit.json",
                                   format_journal ({...j, done: i + 1})));
  }

  // Record the content with each file's time now, dropping a file that's
  // gone (one the user removed, that the target no longer lists).
  //
  const content: owned_file[] = [];

  for (const f of j.content)
  {
    const s = value_of (await t.stat (f.path));

    if (s.kind === "file")
      content.push ({...f, mtime_ms: s.mtime_ms});
  }

  value_of (await t.write_state ("content.json", format_content (content)));
  value_of (await t.remove_state ("commit.json"));
  value_of (await t.clear_staging ());
}

// Carry out one step, idempotently: a step done before its mark was
// written is done again, or found done.
//
async function
carry_out (t: tree, s: step): Promise<void>
{
  switch (s.kind)
  {
    case "move":
    {
      // A move whose source is gone and whose destination is there was
      // done.
      //
      const from = value_of (await t.stat (s.from));

      if (from.kind !== "file")
      {
        const to = value_of (await t.stat (s.to));

        if (to.kind === "file")
          return;
      }

      value_of (await t.move (s.from, s.to));
      return;
    }

    case "remove_file":
      value_of (await t.remove_file (s.path));
      return;

    case "remove_directory":
      value_of (await t.remove_directory (s.path));
      return;

    case "place":
    {
      // A place whose object is gone from the staging was done if the
      // destination has its digest.
      //
      const r = await t.place (s.sha256, s.to, s.executable);

      if (r.kind === "failed" && r.error.kind === "io" &&
          r.error.code === "ENOENT" &&
          value_of (await t.hash (s.to)) === s.sha256)
        return;

      value_of (r);
      return;
    }

    case "copy":
      value_of (await t.copy (s.from, s.to, s.executable));
      return;
  }
}
