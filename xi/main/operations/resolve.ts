import {
  expect,
} from "../../shared/contract-error";

import {
  collides,
  spells_alike,
  try_parse_component,
} from "../../shared/content";

import {
  classify_cdn,
} from "./classify";

import type {
  component_name,
  history_entry,
  manifest,
  removal_path,
} from "../../shared/content";

import type {
  failure,
} from "../../shared/view";

import type {
  cdn,
  cdn_error,
  operation,
  resolve_input,
  resolve_value,
  target_build,
} from "../core/contract";

// Resolve a channel, with a hold, into a target: the build of each
// component that this platform installs, checked to make one installation
// together.
//
// A channel's manifest doesn't name its build, so we go through each
// channel's history, which does, and fetch the build's manifest, which
// never changes. Resolving changes nothing, so an abort is a cancellation
// at any point.
//

export interface resolve_deps
{
  readonly cdn:      cdn;
  readonly platform: NodeJS.Platform;
}

// The components that make an installation, by platform. The index only
// says what is available: a component missing from it fails resolution,
// and one that isn't here is ignored. steam-helper is the Steam probe that
// starts IW4x under Proton, and launcher only removes the old launcher's
// files, which we have no use for.
//
const component_table: readonly (readonly [string, boolean, boolean])[] = [
  // name           Windows  Linux
  //
  ["client",        true,    true],
  ["rawfiles",      true,    true],
  ["client-x64",    true,    true],
  ["assets-x64",    true,    true],
  ["dlc",           true,    true],
  ["steam-helper",  false,   true],
  ["launcher",      false,   false],
];

function
component_of (s: string): component_name
{
  const c = try_parse_component (s);
  expect (c !== null, `valid component name ${s}`);
  return c;
}

export const client = component_of ("client");

// Return the components this platform installs, client first.
//
export function
components_of (platform: NodeJS.Platform): component_name[]
{
  return component_table
    .filter (([, windows, linux]) => platform === "win32" ? windows : linux)
    .map (([n]) => component_of (n));
}

// What stops resolving: a cancellation and a failure.
//
type halt =
  | {readonly kind: "cancelled"}
  | {readonly kind: "failed"; readonly failure: failure};

interface picked
{
  readonly kind:      "picked";
  readonly component: component_name;
  readonly entry:     history_entry;
  readonly manifest:  manifest;
}

function
fail (code: "XI-4004" | "XI-4005"): halt
{
  return {kind: "failed", failure: {code, class: "other"}};
}

function
halt_of (e: cdn_error): halt
{
  return e.kind === "aborted"
    ? {kind: "cancelled"}
    : {kind: "failed", failure: classify_cdn (e)};
}

// Return the entry to install from the component's history: the last one
// without a hold, and with one, the held build for client and the last
// entry dated no later than the hold for the others. Return null if there
// is none.
//
// The order of the entries is authoritative and their dates informational
// (a publisher's clock can be corrected), so we take the last one in order
// that qualifies, not the latest by date.
//
export function
pick_entry (entries: readonly history_entry[],
            c: component_name,
            hold: history_entry | null): history_entry | null
{
  const qualifies = (e: history_entry): boolean =>
  {
    if (hold === null)
      return true;

    return c === client ? e.build === hold.build : e.date_ms <= hold.date_ms;
  };

  return entries.findLast (qualifies) ?? null;
}

export function
make_resolve (
  deps: resolve_deps
): operation<resolve_input, resolve_value, never, failure>
{
  return async (x, sig) =>
  {
    // Fetch the index and make sure it has every component we install.
    //
    const index = await deps.cdn.index (sig);

    if (index.kind === "failed")
      return halt_of (index.error);

    const cs = components_of (deps.platform);

    if (!cs.every ((c) => index.value.components.includes (c)))
      return fail ("XI-4005");

    // Pick each component's entry and fetch its manifest, all in parallel.
    // A failure aborts the others, which then report an abort that isn't
    // ours to return.
    //
    const local = new AbortController ();
    const both  = AbortSignal.any ([sig, local.signal]);

    const pick = async (c: component_name): Promise<picked | halt> =>
    {
      const h = await deps.cdn.history (c, x.channel, both);

      if (h.kind === "failed")
        return halt_of (h.error);

      const entry = pick_entry (h.value.entries, c, x.hold);

      if (entry === null)
        return fail (c === client ? "XI-4004" : "XI-4005");

      const m = await deps.cdn.manifest (c, entry.build, both);

      if (m.kind === "failed")
        return halt_of (m.error);

      // A manifest doesn't name its build, so its commit is what tells us
      // that it is the entry's.
      //
      if (m.value.commit !== null && entry.commit !== null &&
          m.value.commit !== entry.commit)
        return fail ("XI-4005");

      return {kind: "picked", component: c, entry, manifest: m.value};
    };

    const rs = await Promise.all (cs.map (async (c) =>
    {
      const r = await pick (c);

      if (r.kind === "failed")
        local.abort ();

      return r;
    }));

    if (sig.aborted)
      return {kind: "cancelled"};

    // A failure aborts the others, which then come back cancelled, in the
    // components' order and not the order they settled in. So the failure
    // is what this ends with, wherever it is among them.
    //
    const f = rs.find ((r) => r.kind === "failed");

    if (f !== undefined)
      return f;

    const ps: picked[] = [];

    for (const r of rs)
    {
      if (r.kind !== "picked")
        return {kind: "cancelled"};

      ps.push (r);
    }

    // Check that the manifests make one installation together, and work
    // out its size.
    //
    const size = check (ps.map ((p) => p.manifest));

    if (size === null)
      return fail ("XI-4005");

    const builds: target_build[] = ps.map (
      (p) => ({component: p.component, build: p.entry.build}));

    const c = ps.find ((p) => p.component === client);
    expect (c !== undefined, "client among the components");

    return {
      kind:  "done",
      value: {
        target: {channel: x.channel, hold: x.hold, builds,
                 version: c.entry.version},
        size,
      },
    };
  };
}

// Return the size of the files of the manifests together, null if they
// don't make one installation: their files collide, their directories are
// spelled differently, one digest has two sizes, and the sizes add up to
// more than a safe integer.
//
export function
check (ms: readonly manifest[]): number | null
{
  const files = ms.flatMap ((m) => m.files);

  if (collides (files.map ((f) => f.path)))
    return null;

  const paths: removal_path[] = [
    ...files.map ((f) => f.path),
    ...ms.flatMap ((m) => m.moves.flatMap ((v) => [v.from, v.to])),
    ...ms.flatMap ((m) => m.removes),
  ];

  if (!spells_alike (paths))
    return null;

  const sizes = new Map<string, number> ();
  let n       = 0;

  for (const f of files)
  {
    const s = sizes.get (f.sha256);

    if (s !== undefined && s !== f.size)
      return null;

    sizes.set (f.sha256, f.size);
    n += f.size;

    if (!Number.isSafeInteger (n))
      return null;
  }

  return n;
}
