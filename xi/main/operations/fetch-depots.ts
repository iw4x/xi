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

// The depot phase of the download: MW2's depots, chunk by chunk, into
// pre-sized files, with a journal of what is done.
//
// It comes in two steps, since the download checks the free space against
// what remains between them: preparing (the manifests and what the journal
// and the files on disk already have) and fetching. Every depot is
// requested through the multiplayer app, the one being installed.
//

export interface depot_deps
{
  readonly steam: steam;
}

export type depot_end =
  | {readonly kind: "cancelled"}
  | {readonly kind: "rate_limited"}
  | {readonly kind: "failed"; readonly failure: failure};

// What a depot has done: its manifest's gid, the finished files with their
// sizes, and the finished chunks of the others, by path.
//
interface depot_done
{
  readonly gid:      string;
  readonly finished: Map<file_path, number>;
  readonly partial:  Map<file_path, Set<number>>;
}

export interface prepared
{
  readonly manifests: readonly depot_manifest[];
  readonly journal:   Map<number, depot_done>;

  // The bytes of all the files, and of what is done.
  //
  readonly total: number;
  readonly done:  number;
}

// Steam's EResult for an explicit rate limit, the only failure we take for
// one.
//
const rate_limit_exceeded = 84;

// How many chunks of a file are fetched at once, how many times a chunk is
// fetched again, and after how many chunks the journal is written.
//
const parallel_chunks = 8;
const chunk_retries   = 2;
const journal_every   = 64;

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
  if (r.kind === "failed")
    throw new stop ({kind: "failed", failure: classify_tree (r.error)});

  return r.value;
}

function
steam_value_of<value> (r: steam_result<value>): value
{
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
  return e.kind === "eresult" && e.eresult === rate_limit_exceeded
    ? {kind: "rate_limited"}
    : {kind: "failed", failure: classify_steam (e)};
}

async function
ended<value> (f: () => Promise<value>): Promise<value | depot_end>
{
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
  return createHash ("sha1").update (data).digest ("hex");
}

function
format (j: ReadonlyMap<number, depot_done>): string
{
  const ds: depot_progress[] = [...j].map (([depot, d]) => ({
    depot,
    gid:      d.gid,
    finished: [...d.finished].map (([path, size]) => ({path, size})),
    partial:  [...d.partial].map (([path, cs]) => ({path, chunks: [...cs]})),
  }));

  return format_depot_journal (ds);
}

// Return the depot's manifest: the one we keep, and otherwise Steam's,
// which we keep before using it.
//
async function
manifest_of (deps: depot_deps,
             t: tree,
             ss: session_id,
             p: depot_plan,
             sig: AbortSignal): Promise<depot_manifest>
{
  const n    = manifest_state (p.depot, p.manifest);
  const kept = value_of (await t.read_state (n));

  if (kept !== null)
  {
    const m = try_parse_kept_manifest (kept, p.depot, p.manifest);

    if (m !== null)
      return m;
  }

  const v = steam_value_of (await deps.steam.manifest (
    ss, multiplayer_app, p.depot, p.manifest, sig));
  const m = try_parse_steam_manifest (v, p.depot, p.manifest);

  if (m === null)
    throw new stop ({kind:    "failed",
                     failure: {code: "XI-2003", class: "other"}});

  value_of (await t.write_state (n, format_kept_manifest (m)));
  return m;
}

// Return the chunks of the file that it already has, by reading each one
// and comparing it with its SHA-1, and null if the file isn't there at its
// size.
//
async function
check_file (t: tree,
            f: depot_file,
            sig: AbortSignal): Promise<Set<number> | null>
{
  const s = value_of (await t.stat (f.path));

  if (s.kind !== "file" || s.size !== f.size)
    return null;

  const h  = value_of (await t.open (f.path, f.size));
  const ok = new Set<number> ();

  try
  {
    for (const [i, c] of f.chunks.entries ())
    {
      if (sig.aborted)
        throw new stop ({kind: "cancelled"});

      if (sha1 (value_of (await h.read (c.offset, c.size))) === c.sha)
        ok.add (i);
    }
  }
  finally
  {
    await h.close ();
  }

  return ok;
}

// Prepare the depots: their manifests, without the files left to IW4x (by
// path without case), and what is done of them, from the journal and from
// the files on disk.
//
export function
prepare_depots (deps: depot_deps,
                t: tree,
                ss: session_id,
                depots: readonly depot_plan[],
                skip: ReadonlySet<string>,
                sig: AbortSignal): Promise<prepared | depot_end>
{
  return ended (async () =>
  {
    const text = value_of (await t.read_state ("journal.json"));
    const kept = text === null ? [] : try_parse_depot_journal (text) ?? [];

    const manifests: depot_manifest[] = [];
    const journal = new Map<number, depot_done> ();
    let total = 0;
    let done  = 0;

    for (const p of depots)
    {
      const full = await manifest_of (deps, t, ss, p, sig);
      const m: depot_manifest = {
        ...full,
        files: full.files.filter ((f) => !skip.has (f.path.toLowerCase ())),
      };

      manifests.push (m);

      // Take what the journal has for this manifest, and otherwise check
      // the files that are there.
      //
      const k = kept.find ((d) => d.depot === p.depot);
      const d: depot_done = {gid:      p.manifest,
                             finished: new Map (),
                             partial:  new Map ()};

      for (const f of m.files)
      {
        total += f.size;

        if (k !== undefined && k.gid === p.manifest)
        {
          const fin = k.finished.find ((x) => x.path === f.path);
          const par = k.partial.find ((x) => x.path === f.path);

          if (fin !== undefined && fin.size === f.size)
          {
            const s = value_of (await t.stat (f.path));

            if (s.kind === "file" && s.size === f.size)
            {
              d.finished.set (f.path, f.size);
              done += f.size;
              continue;
            }
          }

          if (par !== undefined && fin === undefined)
          {
            const cs = new Set (par.chunks.filter ((i) => i < f.chunks.length));
            d.partial.set (f.path, cs);
            done += chunk_bytes (f.chunks, cs);
          }

          continue;
        }

        const ok = await check_file (t, f, sig);

        if (ok === null)
          continue;

        if (ok.size === f.chunks.length)
        {
          d.finished.set (f.path, f.size);
          done += f.size;
        }
        else if (ok.size !== 0)
        {
          d.partial.set (f.path, ok);
          done += chunk_bytes (f.chunks, ok);
        }
      }

      journal.set (p.depot, d);
    }

    return {manifests, journal, total, done};
  });
}

function
chunk_bytes (cs: readonly depot_chunk[], done: ReadonlySet<number>): number
{
  return cs.reduce ((n, c, i) => n + (done.has (i) ? c.size : 0), 0);
}

// Fetch what remains of the prepared depots, reporting the bytes done of
// the total.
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
  let done    = p.done;
  let pending = 0;
  let writing = Promise.resolve ();

  // Write the journal, one write at a time.
  //
  const save = (): Promise<void> =>
  {
    const text = format (p.journal);

    writing = writing.then (async () =>
    {
      value_of (await t.write_state ("journal.json", text));
    });

    return writing;
  };

  const work = async (): Promise<{readonly kind: "done"}> =>
  {
    report (done, p.total);

    for (const m of p.manifests)
    {
      const d = p.journal.get (m.depot);

      if (d === undefined)
        throw new Error (`depot ${String (m.depot)} not prepared`);

      for (const f of m.files)
      {
        if (d.finished.has (f.path))
          continue;

        const cs = d.partial.get (f.path) ?? new Set<number> ();
        d.partial.set (f.path, cs);

        const h = value_of (await t.open (f.path, f.size));

        try
        {
          await fetch_file (deps, ss, m.depot, f, cs, h, sig, async (c) =>
          {
            done += c.size;
            report (done, p.total);

            if (++pending % journal_every === 0)
              await save ();
          });
        }
        finally
        {
          await h.close ();
        }

        d.partial.delete (f.path);
        d.finished.set (f.path, f.size);
        await save ();
      }
    }

    return {kind: "done"};
  };

  // Whatever the end, write the journal with what finished.
  //
  return ended (async () =>
  {
    try
    {
      return await work ();
    }
    finally
    {
      await save ().catch (() => {});
    }
  });
}

// Fetch the file's chunks that aren't done, a few at once, writing each at
// its offset and adding it to done.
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
  const queue = [...f.chunks.keys ()].filter ((i) => !done.has (i));
  const first: {failed: Error | null} = {failed: null};

  const worker = async (): Promise<void> =>
  {
    for (let i = queue.shift (); i !== undefined; i = queue.shift ())
    {
      if (first.failed !== null)
        return;

      const c = f.chunks[i];

      if (c === undefined)
        continue;

      try
      {
        const data = await fetch_chunk (deps, ss, depot, c, sig);

        value_of (await h.write (c.offset, data));
        done.add (i);
        await fetched (c);
      }
      catch (e)
      {
        first.failed ??= e instanceof Error ? e : new Error (String (e));
        return;
      }
    }
  };

  await Promise.all (Array.from ({length: parallel_chunks}, worker));

  if (first.failed !== null)
    throw first.failed;
}

async function
fetch_chunk (deps: depot_deps,
             ss: session_id,
             depot: number,
             c: depot_chunk,
             sig: AbortSignal): Promise<Uint8Array>
{
  for (let n = 0; ; n++)
  {
    const r = await deps.steam.chunk (ss, multiplayer_app, depot, c.sha, sig);

    // Fetch again what didn't come, unless Steam refused it, and the chunk
    // that steam-user's check refused, whose data was damaged on the way.
    //
    if (r.kind === "failed" && r.error.kind !== "eresult" &&
        n < chunk_retries)
      continue;

    return steam_value_of (r);
  }
}
