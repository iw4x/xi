import {
  is_directory_path,
  try_parse_removal,
} from "../../shared/content";

import type {
  directory_path,
  file_path,
  manifest_file,
  manifest_move,
  removal_path,
  sha256_digest,
} from "../../shared/content";

import type {
  content_file,
  owned_file,
  step,
} from "./content-state";

// Plan bringing an installation's IW4x files to a target: a pure function
// of the target's manifests, what Xi owns, and what the survey found.
//
// We go in the content format's order over a model of the disk: the moves
// (each only when Xi owns its source), then the removals (only of what Xi
// owns), then the files, each placed from a staged object unless the model
// already holds its digest there. Paths compare ignoring case, the way the
// content format makes them unique.
//

export interface plan_input
{
  readonly files:   readonly manifest_file[];
  readonly moves:   readonly manifest_move[];
  readonly removes: readonly removal_path[];
  readonly owned:   readonly owned_file[];

  // The digest of the file at each surveyed path, null when there is no
  // file there.
  //
  readonly disk: ReadonlyMap<file_path, sha256_digest | null>;
}

export interface plan
{
  readonly steps:   readonly step[];
  readonly objects: readonly {readonly sha256: sha256_digest;
                              readonly size:   number}[];
  readonly content: readonly content_file[];
}

function
key (p: string): string
{
  return p.toLowerCase ();
}

export function
plan_content (x: plan_input): plan
{
  const steps: step[] = [];

  // The model: what Xi owns, and the digest at each path we know of, by
  // their keys.
  //
  const owned = new Map<string, content_file> (
    x.owned.map ((f) => [key (f.path),
                         {path: f.path, size: f.size, sha256: f.sha256}]));

  const disk = new Map<string, sha256_digest | null> (
    [...x.disk].map (([p, d]) => [key (p), d]));

  // Apply the moves whose source Xi owns and that is on disk. The file
  // keeps what it has, so its digest moves with it.
  //
  for (const m of x.moves)
  {
    const o = owned.get (key (m.from));
    const d = disk.get (key (m.from));

    if (o === undefined || d === undefined || d === null)
      continue;

    steps.push ({kind: "move", from: o.path, to: m.to});

    owned.delete (key (m.from));
    owned.set (key (m.to), {path: m.to, size: o.size, sha256: d});
    disk.set (key (m.from), null);
    disk.set (key (m.to), d);
  }

  // Apply the removals, of the files Xi owns. A directory goes with the
  // files Xi owns under it, then its directories that are left empty,
  // deepest first, then itself, which the tree leaves alone unless empty.
  //
  for (const r of x.removes)
  {
    if (!is_directory_path (r))
    {
      const o = owned.get (key (r));

      if (o !== undefined)
      {
        steps.push ({kind: "remove_file", path: o.path});
        owned.delete (key (r));
        disk.set (key (r), null);
      }

      continue;
    }

    const prefix = key (r);
    const under  = [...owned.values ()].filter (
      (o) => key (o.path).startsWith (prefix));

    const dirs = new Set<string> ();

    for (const o of under)
    {
      steps.push ({kind: "remove_file", path: o.path});
      owned.delete (key (o.path));
      disk.set (key (o.path), null);

      // The file's directories inside the removed one.
      //
      const ss = o.path.split ("/");

      for (let n = ss.length - 1; n > 0; n--)
      {
        const d = `${ss.slice (0, n).join ("/")}/`;

        if (d.length <= r.length)
          break;

        dirs.add (d);
      }
    }

    const deepest = [...dirs].sort (
      (a, b) => b.split ("/").length - a.split ("/").length);

    for (const d of [...deepest, r])
    {
      const p = directory_of (d);

      if (p !== null)
        steps.push ({kind: "remove_directory", path: p});
    }
  }

  // Place the files whose digest isn't where it belongs. A digest that
  // some file already has right is copied from it, and otherwise the first
  // path of a digest gets the object and the others copy from it.
  //
  const sources = new Map<sha256_digest, file_path> ();

  for (const f of x.files)
  {
    if (disk.get (key (f.path)) === f.sha256 && !sources.has (f.sha256))
      sources.set (f.sha256, f.path);
  }

  const objects = new Map<sha256_digest, number> ();

  for (const f of x.files)
  {
    owned.set (key (f.path), {path: f.path, size: f.size, sha256: f.sha256});

    if (disk.get (key (f.path)) === f.sha256)
      continue;

    const from = sources.get (f.sha256);

    if (from !== undefined)
      steps.push ({kind:       "copy",
                   from,
                   to:         f.path,
                   executable: f.executable});
    else
    {
      steps.push ({kind:       "place",
                   sha256:     f.sha256,
                   to:         f.path,
                   executable: f.executable});

      objects.set (f.sha256, f.size);
      sources.set (f.sha256, f.path);
    }
  }

  return {
    steps,
    objects: [...objects].map (([sha256, size]) => ({sha256, size})),
    content: [...owned.values ()],
  };
}

// Return the directory path, which a directory built from valid segments
// always is.
//
function
directory_of (d: string): directory_path | null
{
  const p = try_parse_removal (d);
  return p !== null && is_directory_path (p) ? p : null;
}
