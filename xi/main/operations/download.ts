import {
  classify_error,
} from "./classify";

import {
  converge,
  fetch_manifests,
} from "./converge";

import {
  fetch_depots,
  prepare_depots,
} from "./fetch-depots";

import type {
  depot_end,
} from "./fetch-depots";

import type {
  failure,
} from "../../shared/view";

import type {
  cdn,
  credential_store,
  download_input,
  download_progress,
  download_value,
  installation,
  logger,
  operation,
  steam,
  store,
  tree,
} from "../core/contract";

// Install MW2's depots, then IW4x, and commit the installation finished.
// Once the depots are complete, the session ends and the saved token goes:
// nothing needs Steam after that. Cancelling stops at a chunk's boundary
// with the journal written, and in the IW4x phase where the engine does.
//

export interface download_deps
{
  readonly steam:       steam;
  readonly cdn:         cdn;
  readonly store:       store;
  readonly credentials: credential_store;
  readonly log:         logger;
  readonly make_tree:   (root: string) => tree;

  // Return the free bytes of the drive the path is on, which needn't
  // exist yet, throwing the file system's error.
  //
  readonly free_space: (path: string) => Promise<number>;
}

type download =
  operation<download_input, download_value, download_progress, failure>;

export function
make_download (deps: download_deps): download
{
  return async (x, sig, report) =>
  {
    const i = x.installation;
    const t = deps.make_tree (i.root);

    // Get the target's manifests. Their files are IW4x's, which the
    // depots leave to it.
    //
    const ms = await fetch_manifests (deps.cdn, i.target, sig);

    if (!Array.isArray (ms))
      return ms.kind === "failed" ? ms : {kind: "cancelled"};

    const files = ms.flatMap ((m) => m.files);
    const skip  = new Set (files.map ((f) => f.path.toLowerCase ()));

    // See what remains of the depots, and whether it fits with IW4x.
    //
    const p = await prepare_depots (deps, t, x.session, i.depots, skip, sig);

    if (!("manifests" in p))
      return ended (p);

    const required = p.total - p.done +
                     files.reduce ((n, f) => n + f.size, 0);
    let free: number;

    try
    {
      free = await deps.free_space (i.root);
    }
    catch (e)
    {
      return {kind: "failed", failure: classify_error (e)};
    }

    if (free < required)
      return {kind:  "done",
              value: {kind:          "no_space",
                      location:      i.root,
                      free_size:     free,
                      required_size: required}};

    // Fetch the depots.
    //
    const d = await fetch_depots (
      deps, t, x.session, p, sig,
      (done, total) => {report ({phase: "depots", done, total});});

    if (d.kind !== "done")
      return ended (d);

    // The depots are complete: end the session and remove the token.
    //
    deps.steam.disconnect (x.session);

    const r = await deps.credentials.remove ();

    if (r.kind === "failed")
      return {kind: "failed", failure: classify_error (r.error)};

    // Install IW4x.
    //
    const c = await converge (
      deps, t, ms, sig,
      (done, total) => {report ({phase: "iw4x", done, total});});

    if (c.kind !== "done")
      return c;

    // Commit the installation finished.
    //
    const next: installation = {...i,
                                phase:       "installed",
                                installed:   i.target,
                                retry_at_ms: null};
    const s = await deps.store.commit ({version: 2, installation: next});

    return s.kind === "done"
      ? {kind: "done", value: {kind: "done", installation: next}}
      : {kind: "failed", failure: classify_error (s.error)};
  };
}

// Return the download's outcome for how the depot phase ended. Steam gives
// no deadline with a rate limit.
//
function
ended (e: depot_end): Awaited<ReturnType<download>>
{
  switch (e.kind)
  {
    case "rate_limited":
      return {kind: "done", value: {kind: "rate_limited", retry_at_ms: null}};
    case "cancelled":
      return {kind: "cancelled"};
    case "failed":
      return {kind: "failed", failure: e.failure};
  }
}
