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

// Operations on an existing IW4x installation.
//
// There are two somewhat independent notions of the installation's state
// that we have to deal with here. The installation record tells us which
// release we believe is installed and which release we intend to follow.
// The content engine keeps track of the files that actually make up the
// installation, including any changes to them that we haven't finished
// making yet.
//
// The content engine can recover its state independently of the installation
// record. Once we have done that, we can bring the files to whatever target
// is appropriate for the operation at hand and, if necessary, update the
// installation record to reflect the result.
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
    // At this point we may have a partially applied content commit left
    // behind by an earlier invocation of Xi. Before doing anything else
    // with the installation's files, we need to finish what that invocation
    // started.
    //
    // Note that we don't need to resolve the installation's target here.
    // The content engine has enough information in its journal to finish
    // the commit, and the channel may have moved since we originally
    // prepared it. We want to finish exactly that commit regardless of
    // what the CDN would resolve the channel to now.
    //
    // We intentionally don't pass an abort signal to the recovery. Once
    // we have started putting the installation's files back into a
    // consistent state, we let the content engine finish doing so.
    //
    const r = await recover (deps.make_tree (i.root));

    // There is nothing to change in the installation record here. In
    // particular, the fact that we have successfully recovered a content
    // commit doesn't necessarily mean that the installed target recorded
    // in it describes the files we now have on disk.
    //
    // We leave the record as is and let the subsequent verification
    // establish which target the installation should converge to.
    //
    return r.kind === "done" ? {kind: "done", value: i} : r;
  };
}

// Return true if converging to either target would involve the same set
// of component builds.
//
// Note that a target contains some information about how we arrived at
// these builds. For example, two channels may currently resolve to the
// very same client build. From the content engine's point of view these
// are equivalent targets, even though changing from one to the other
// may have implications for subsequent updates.
//
function
same_builds (a: target, b: target): boolean
{
  // The component build lists are expected to be in the same order, as
  // produced by the resolver. This allows us to compare them directly
  // without having to arrange them into some canonical order every time
  // we check whether a release has changed.
  //
  // @@ Perhaps we should make this ordering a property of target itself
  //    if we ever start constructing targets outside the resolver.
  //
  return a.builds.length === b.builds.length &&
         a.builds.every ((x, n) =>
         {
           const y = b.builds[n];

           // A build identifies the content of a particular component.
           // We have to compare the component here as we have no reason
           // to assume that build identifiers are unique across all the
           // components published on the CDN.
           //
           return y !== undefined && x.component === y.component &&
                  x.build === y.build;
         });
}

// Bring the installation to a target selected by the caller.
//
// Both verifying an existing installation and explicitly updating it
// involve essentially the same work. We resolve the requested release
// and let the content engine bring the installation's files to the
// appropriate set of manifests.
//
// The one decision that differs between the two operations is whether
// the newly resolved target is worth adopting. We leave this decision
// to the caller in the form of the follow predicate. Once we have made
// it, the rest of the operation can proceed without knowing how we got
// here.
//
async function
go_to (deps: update_deps,
       i: installation,
       to: resolve_input,
       follow: (resolved: target, installed: target) => boolean,
       sig: AbortSignal,
       report: (p: download_progress) => void): Promise<result>
{
  // Resolve the requested release before touching the installation's
  // files. For an ordinary verification this amounts to resolving the
  // channel that the installation is already following (possibly with
  // a hold on a particular release).
  //
  // The result of the resolution gives us a concrete set of builds.
  // From here on we can work with those builds without having to look
  // at the channel again. In particular, the channel can be promoted
  // to another release during the download without affecting the
  // target of this operation.
  //
  // There is no progress to report to the caller from the resolution
  // itself.
  //
  const resolved = await make_resolve (deps) (to, sig, () => {});

  // Bail out if we couldn't establish which release the request refers
  // to. We haven't made any changes to the installation yet, so both a
  // failure and a cancellation can be returned as they are.
  //
  // @@ This does mean that verifying an installation currently requires
  //    a successful resolution against the CDN, even if all we wanted
  //    to do was check the files of the already installed release.
  //    Perhaps at some point we will want a way to do the latter with
  //    whatever manifest information we have locally.
  //
  if (resolved.kind !== "done")
    return resolved;

  // Normally we have a record of the target that was last successfully
  // installed. If we don't, then use the installation's requested target
  // as the baseline for this operation.
  //
  // Note that we are dealing with the installation record's notion of
  // what is installed here. The files on disk may well be missing or
  // contain the remains of a more recent update whose installation
  // record we didn't get around to committing. The content engine will
  // establish the actual state of these files later.
  //
  const installed = i.installed ?? i.target;

  // Ask the caller whether we should adopt the newly resolved target.
  // If there is no reason to do so, then we can carry on with the
  // installed target, using the very same object that we got from the
  // installation record.
  //
  // We deliberately retain that object here. Further down, once the
  // files are in place, we use its identity to determine whether we
  // have anything to commit to the installation record.
  //
  const t = follow (resolved.value.target, installed)
    ? resolved.value.target
    : installed;

  // Now that we have settled on a target, fetch the manifests of its
  // component builds. These are the manifests of the release we are
  // actually going to install, which may be different from the one
  // we have just resolved.
  //
  // Note that the manifest information is needed even if we have elected
  // to stay on the installed release. Knowing which builds are supposed
  // to be installed tells us very little about whether their files are
  // still present and have the expected contents.
  //
  const ms = await fetch_manifests (deps.cdn, t, sig);

  // At this point we still haven't asked the content engine to change
  // anything in the installation. The manifest fetch either gives us
  // the complete input to the convergence or we abandon the operation.
  //
  if (!Array.isArray (ms))
    return ms.kind === "failed" ? ms : {kind: "cancelled"};

  // Let the content engine establish what needs doing to the installation
  // in order to arrive at this particular set of manifests.
  //
  // From our point of view, it makes little difference whether we are
  // updating to a newer release or repairing the files of the existing
  // one. In either case the manifests describe the state we want the
  // installation to be in at the end of the operation. The content
  // engine is in a position to work out how much of that state is
  // already present on disk and what needs to change.
  //
  // The progress reported by the content engine pertains to IW4x
  // content. We supply the corresponding phase here since the same
  // progress interface is used during the initial installation, where
  // we can have a Steam depot download preceding this one.
  //
  const c = await converge (
    deps, deps.make_tree (i.root), ms, sig,
    (done, total) => {report ({phase: "iw4x", done, total});});

  // We can only record the target as installed once the content engine
  // has successfully finished converging to it.
  //
  // In case of cancellation we may have already done some useful work
  // on disk. There is no need to account for that in the installation
  // record. The content engine maintains the information it needs to
  // deal with this state the next time we come through here.
  //
  if (c.kind !== "done")
    return c;

  // If we elected to stay on the installed target, then all the work
  // that needed doing was confined to the installation's files.
  //
  // Note that this is an object identity comparison. The choice we made
  // above preserves the installed target object for precisely this case.
  // There is no need to repeat the comparison that the caller has already
  // performed.
  //
  // In particular, we don't need to rewrite the installation record
  // every time we verify the installation successfully.
  //
  if (t === installed)
    return {kind: "done", value: i};

  // At this point the installation's files describe the newly resolved
  // target and we can make the installation record agree with them.
  //
  // We set both targets here since we have now fulfilled the request
  // represented by the new target. The next verification can use this
  // as its baseline and resolve whatever channel the installation is
  // supposed to follow from now on.
  //
  // There is a small window between the content commit and the record
  // commit during which the two can disagree. For example, Xi could
  // have finished updating all the files and then fail to write the
  // installation record.
  //
  // In this case the record will still describe the old installation.
  // This is something we can deal with during the next verification,
  // since the content engine determines what needs doing from the
  // actual state of the installation. If we end up selecting the same
  // target again, much of the work, and quite possibly all of it, will
  // have already been done.
  //
  // Note that we don't consult the abort signal at this point. We have
  // successfully arrived at the selected target on disk and should now
  // finish recording that fact.
  //
  const next: installation = {...i, target: t, installed: t};
  const r = await deps.store.commit ({version: 2, installation: next});

  // Only give the caller the new installation once we have successfully
  // committed it. Otherwise the caller would proceed with an installation
  // that we would have no record of the next time Xi starts.
  //
  return r.kind === "done"
    ? {kind: "done", value: next}
    : {kind: "failed", failure: classify_error (r.error)};
}

export function
make_verify (
  deps: update_deps
): operation<installation, installation, download_progress, failure>
{
  return (i, sig, report) =>
  {
    // The interesting question during verification is whether the release
    // that the installation is supposed to follow has changed since we
    // last installed it.
    //
    // Resolve using the installation's requested target here. In
    // particular, we must carry over the hold, if any, since otherwise
    // verifying an installation held at a particular release would
    // bring it up to the current release of the channel.
    //
    // If the resolution gives us a different set of builds, then we
    // have an update to perform as part of the verification. Otherwise
    // we can verify the files against the installed target and keep the
    // existing installation record.
    //
    // Note that a change in the published release information which
    // leaves the component builds unchanged is currently of no interest
    // to us here.
    //
    // @@ Perhaps we should still adopt the newly resolved target if, for
    //    example, the version under which the same build is published
    //    has changed. Otherwise the installation may continue to show
    //    the old version until the builds themselves change.
    //
    return go_to (
      deps, i,
      {channel: i.target.channel, hold: i.target.hold},
      (r, installed) => !same_builds (r, installed),
      sig, report);
  };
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
  return (x, sig, report) =>
  {
    // An explicit update is a little different from verification in
    // that the user may be asking us to change which release we follow
    // without there being any immediate change to the installed files.
    //
    // Consider switching from nightly to stable just after the nightly
    // build has been promoted to stable. The two channels may resolve
    // to exactly the same builds. We still need to record the change
    // of channel, since it determines what we will resolve the next
    // time we verify the installation.
    //
    // Much the same applies to placing a hold on the currently installed
    // release. There may be nothing to download at the time we place
    // the hold, but the effect of the request will become apparent when
    // the channel moves to another release. Removing the hold is a
    // change for the same reason.
    //
    // So here we ask go_to() to adopt the resolved target if there is
    // either a change to the content or a change to how the installation
    // is supposed to follow subsequent releases.
    //
    // Note that we still go through the content engine in the latter
    // case. The fact that the two targets describe the same builds
    // doesn't establish that all their files are in place. We let the
    // usual convergence take care of that before committing the new
    // installation record.
    //
    return go_to (
      deps, x.installation, x.to,
      (r, installed) => !same_builds (r, installed) ||
                        r.channel !== installed.channel ||
                        r.hold?.build !== installed.hold?.build,
      sig, report);
  };
}
