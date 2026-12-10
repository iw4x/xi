import {
  classify_error,
} from "./classify";

import {
  converge,
  fetch_manifests,
  recover,
} from "./converge";

import {
  make_resolve,
} from "./resolve";

import type {
  failure,
} from "../../shared/view";

import type {
  cdn,
  download_progress,
  installation,
  logger,
  operation,
  outcome,
  resolve_input,
  store,
  target,
  tree,
} from "../core/contract";

// The operations on an installed IW4x: finishing a commit cut short,
// verifying the files (and following the channel when it moved), and
// updating to another channel and release.
//

export interface update_deps
{
  readonly cdn:       cdn;
  readonly store:     store;
  readonly log:       logger;
  readonly platform:  NodeJS.Platform;
  readonly make_tree: (root: string) => tree;
}

type result = outcome<installation, failure>;

export function
make_recover (
  deps: update_deps
): operation<installation, installation, never, failure>
{
  return async (i) =>
  {
    const r = await recover (deps.make_tree (i.root));
    return r.kind === "done" ? {kind: "done", value: i} : r;
  };
}

// Return true if the targets install the same builds.
//
function
same_builds (a: target, b: target): boolean
{
  return a.builds.length === b.builds.length &&
         a.builds.every ((x, n) =>
         {
           const y = b.builds[n];

           return y !== undefined && x.component === y.component &&
                  x.build === y.build;
         });
}

// Resolve the input, converge the installation to the target (the resolved
// one when follow says so, the installed one otherwise), and commit the
// record when the target changed.
//
async function
go_to (deps: update_deps,
       i: installation,
       to: resolve_input,
       follow: (resolved: target, installed: target) => boolean,
       sig: AbortSignal,
       report: (p: download_progress) => void): Promise<result>
{
  const resolved = await make_resolve (deps) (to, sig, () => {});

  if (resolved.kind !== "done")
    return resolved;

  const installed = i.installed ?? i.target;
  const t = follow (resolved.value.target, installed)
    ? resolved.value.target
    : installed;

  const ms = await fetch_manifests (deps.cdn, t, sig);

  if (!Array.isArray (ms))
    return ms.kind === "failed" ? ms : {kind: "cancelled"};

  const c = await converge (
    deps, deps.make_tree (i.root), ms, sig,
    (done, total) => {report ({phase: "iw4x", done, total});});

  if (c.kind !== "done")
    return c;

  if (t === installed)
    return {kind: "done", value: i};

  // Commit the new target once its files are in place. If that fails, the
  // record keeps the old one, and the next check converges again.
  //
  const next: installation = {...i, target: t, installed: t};
  const r = await deps.store.commit ({version: 2, installation: next});

  return r.kind === "done"
    ? {kind: "done", value: next}
    : {kind: "failed", failure: classify_error (r.error)};
}

export function
make_verify (
  deps: update_deps
): operation<installation, installation, download_progress, failure>
{
  return (i, sig, report) => go_to (
    deps, i,
    {channel: i.target.channel, hold: i.target.hold},
    (r, installed) => !same_builds (r, installed),
    sig, report);
}

export interface update_input
{
  readonly installation: installation;
  readonly to:           resolve_input;
}

export function
make_update (
  deps: update_deps
): operation<update_input, installation, download_progress, failure>
{
  return (x, sig, report) => go_to (
    deps, x.installation, x.to,
    (r, installed) => !same_builds (r, installed) ||
                      r.channel !== installed.channel ||
                      r.hold?.build !== installed.hold?.build,
    sig, report);
}
