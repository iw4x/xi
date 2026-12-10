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

// Download and install MW2 followed by IW4x, committing the installation as
// finished once both are in place.
//
// Note that as far as Steam is concerned, we are done once we have the
// depots. At that point we disconnect the session (we still have the token
// in the credential store should we need to sign in again, for example,
// to repair the installation).
//
// The two engines take care of leaving the installation in a state from
// which we can resume. In particular, cancelling the depot download may
// entail finishing some work on the current chunk before returning. The
// IW4x engine has a similar arrangement with its commit journal.
//
export interface download_deps
{
  readonly steam:       steam;
  readonly cdn:         cdn;
  readonly store:       store;
  readonly log:         logger;
  readonly make_tree:   (root: string) => tree;

  // Return the number of bytes available on the file system on which the
  // specified path resides.
  //
  // Note that we may be asking about a path that we haven't created yet.
  // In this case the implementation will have to find an existing ancestor
  // from which it can obtain this information. Let the underlying file
  // system error propagate if we cannot establish how much space we have.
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

    // We need the IW4x manifests before we can do much with the Steam
    // depots. To see why, consider a file that is in one of the depots
    // and for which IW4x provides its own version (say, one of the stock
    // fastfiles).
    //
    // There is little point in downloading the Steam version of this file
    // only to replace it with the IW4x version a little later. So what we
    // are going to do is tell the depot engine about all the files that
    // IW4x will be putting in place and have it skip these files.
    //
    // Note that we fetch the manifests for the target recorded in the
    // installation. The channel may have moved on since we resolved the
    // installation, which should have no effect on what we install here.
    //
    const ms = await fetch_manifests (deps.cdn, i.target, sig);

    // Bail out if we couldn't get the manifests. In particular, we cannot
    // proceed with just the depots since we don't yet know which files we
    // ought to leave to IW4x.
    //
    if (!Array.isArray (ms))
      return ms.kind === "failed" ? ms : {kind: "cancelled"};

    // The paths in the two sets of manifests need not agree in case. Since
    // they describe files in what is effectively a Windows installation
    // (including when we install it on Linux), we want, for example, a
    // differently capitalized depot path to match its IW4x counterpart.
    //
    // Note that we only fold the case of the paths used for the lookup.
    // The IW4x engine still gets the manifests as published.
    //
    const files = ms.flatMap ((m) => m.files);
    const skip  = new Set (files.map ((f) => f.path.toLowerCase ()));

    // Next figure out how much of the depot download we still have to do.
    // Recall that we can get here with a partially downloaded installation
    // (for example, the user paused the download and exited Xi).
    //
    // We will have to consult the depot manifests to establish how much
    // there is to download in the first place, taking into account the
    // files that we have decided to leave to IW4x above. The depot engine
    // can then figure out how much of this work has already been done.
    //
    // Note that preparing the depots can involve talking to Steam and can
    // therefore end much like the actual download (for example, we can get
    // rate-limited before downloading a single chunk).
    //
    const p = await prepare_depots (
      deps, t, x.session, i.depots, skip, sig,
      (done, total) => {report ({phase: "depots", done, total});});

    if (!("manifests" in p))
      return ended (p);

    // Now that we know how much of the depot download remains, check if
    // we have enough space to finish the installation.
    //
    // The space requirement for the depot part excludes the work we have
    // already done. The space occupied by that work has presumably already
    // been accounted for by the file system when we ask it for the amount
    // of free space below.
    //
    // For the IW4x part we currently assume we will have to put every file
    // from the target manifests in place. This will overestimate the space
    // required if, for example, we are resuming an installation that got
    // as far as installing some of the IW4x files.
    //
    // @@ Perhaps at some point we should have the IW4x engine prepare its
    //    work here much like we do for the depots. It should then be able
    //    to tell us how much additional space it actually needs, including
    //    any space needed temporarily during the commit.
    //
    const required = p.total - p.done +
                     files.reduce ((n, f) => n + f.size, 0);

    let free: number;

    // Note that we check the space again here even if the user has only
    // just selected a drive with sufficient space. For one, the amount of
    // free space may have changed in the meantime. We can equally well be
    // resuming an installation from a previous run of Xi, in which case
    // the original space check may have been done days ago.
    //
    try
    {
      free = await deps.free_space (i.root);
    }
    catch (e)
    {
      // We couldn't establish how much space is available. Preserve the
      // actual file system failure since the user may, for example, have
      // disconnected the drive on which we were installing the game.
      //
      return {kind: "failed", failure: classify_error (e)};
    }

    // Insufficient space is something the machine knows how to deal with
    // explicitly. Give it the figures we arrived at so that it can present
    // them to the user and eventually retry the installation from here.
    //
    // Note that this check is only good for the instant at which we made
    // it. The individual engines still have to deal with running out of
    // space in the course of putting files in place.
    //
    if (free < required)
      return {kind:  "done",
              value: {kind:          "no_space",
                      location:      i.root,
                      free_size:     free,
                      required_size: required}};

    // We are now in a position to actually download the depots. Pass the
    // preparation result along so that we work with the same depot
    // manifests and the same accounting that we used above to establish
    // the space requirement.
    //
    // Note that the progress we report here pertains to the depot phase
    // only. In particular, reaching total bytes in this phase doesn't
    // mean we are done downloading the game: we still have the IW4x part
    // to do.
    //
    // If the operation is cancelled, the depot engine takes care of
    // stopping at a suitable point and recording the work it has done.
    // The next invocation will pick this up in prepare_depots() above.
    //
    const d = await fetch_depots (
      deps, t, x.session, p, sig,
      (done, total) => {report ({phase: "depots", done, total});});

    // Bail out if we couldn't finish the depots. Note that in this case
    // we haven't reached the point at which we are done with the Steam
    // session (we may still need it to resume the download).
    //
    if (d.kind !== "done")
      return ended (d);

    // At this point everything we needed from Steam is on disk and we can
    // let go of the session. There is little sense in keeping the account
    // signed in for what could still be a fairly lengthy IW4x download,
    // especially on a slow connection.
    //
    // Note that disconnecting the session has no effect on the credentials
    // we saved when authorizing the installation. If we subsequently find
    // ourselves needing Steam again, we can sign in with the saved token.
    //
    deps.steam.disconnect (x.session);

    // Now bring the IW4x part of the installation to the state described
    // by the manifests we fetched above.
    //
    // Recall that we deliberately left some of the depot files out of the
    // Steam download on the premise that this step would put the IW4x
    // versions in place. So the installation is still incomplete as far
    // as the rest of Xi is concerned, even if the depot engine reported
    // that it was done.
    //
    // We use the same engine here as when changing an existing IW4x
    // installation. From its point of view there is little special about
    // the initial installation: there is a tree of files on disk and a
    // set of manifests describing what IW4x should have in that tree.
    //
    // In particular, there may already be an IW4x commit in progress from
    // a previous invocation of this operation. It is up to converge() to
    // deal with that before reporting the target as installed.
    //
    const c = await converge (
      deps, t, ms, sig,
      (done, total) => {report ({phase: "iw4x", done, total});});

    if (c.kind !== "done")
      return c;

    // The files are now in place. What remains is to make this fact known
    // to the rest of Xi by committing the installation record.
    //
    // Up to this point the target in the record describes what we intend
    // to install. We can now record it as what is actually installed and
    // forget about any Steam retry deadline that may have been left over
    // from an earlier attempt at downloading the depots.
    //
    // Note that we don't check for cancellation between here and the
    // commit. There is no more download work to interrupt and we already
    // have the complete installation on disk. We might as well finish
    // recording it as such.
    //
    const next: installation = {...i,
                                phase:       "installed",
                                installed:   i.target,
                                retry_at_ms: null};

    const s = await deps.store.commit ({version: 2, installation: next});

    // The record is the commit point as far as the machine is concerned.
    // It can start treating the installation as installed once we have
    // successfully committed this record.
    //
    // If the commit fails, then we have the somewhat unfortunate situation
    // where the files are presumably all there but Xi still has a record
    // of an unfinished installation. This is recoverable in much the same
    // way as an interrupted download: the engines should discover that
    // there is little, if any, work left to do when we retry.
    //
    return s.kind === "done"
      ? {kind: "done", value: {kind: "done", installation: next}}
      : {kind: "failed", failure: classify_error (s.error)};
  };
}

// Translate an early end of the depot phase into the outcome of the
// download operation.
//
// Note that we can get here both from preparing the depots and from
// downloading them. As far as the machine is concerned, it makes little
// difference which of the two we were doing when, say, Steam rate-limited
// us.
//
function
ended (e: depot_end): Awaited<ReturnType<download>>
{
  switch (e.kind)
  {
    case "rate_limited":
      // The rate limit is something the machine deals with by entering
      // a corresponding state from which the user can retry the download.
      //
      // Unfortunately, Steam doesn't tell us when we can try again. So
      // leave the retry time unspecified (the machine will have to deal
      // with the fact that we don't know).
      //
      // @@ Can we establish a reasonable retry interval based on what
      //    Steam actually rate-limited us for? For now we have no such
      //    information in the depot result.
      //
      return {kind: "done", value: {kind: "rate_limited", retry_at_ms: null}};

    case "cancelled":
      // By the time the depot engine returns this outcome it should have
      // stopped doing work on the installation. The machine can now deal
      // with whatever prompted the cancellation (say, a request to pause
      // the download).
      //
      return {kind: "cancelled"};

    case "failed":
      // The depot engine has already classified the failure at the point
      // where it occurred and there is nothing we can add to it here.
      //
      return {kind: "failed", failure: e.failure};
  }
}
