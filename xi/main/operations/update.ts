import {
  classify_error,
  classify_tree,
} from "./classify";

import {
  is_directory_path,
} from "../../shared/content";

import {
  contract_error,
} from "../../shared/contract-error";

import {
  manifest_state,
  try_parse_kept_manifest,
} from "./depot-state";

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
  manifest,
} from "../../shared/content";

import type {
  cdn,
  credential_store,
  depot_plan,
  download_progress,
  installation,
  logger,
  operation,
  outcome,
  resolve_input,
  store,
  target,
  tree,
  verify_result,
} from "../core/contract";

// Operations on an existing IW4x installation.
//
// Note that there are two places where we keep information about the state
// of an installation. The installation record tells us what we have last
// installed and what the user wants to be installed from now on. The
// content engine keeps its own record of the work it is doing to the
// installation directory.
//
// The two may disagree for a time. For example, we may have finished
// installing a newer release but haven't yet got around to recording this
// fact in the installation record.
//
// The way we deal with this is to first let the content engine finish
// whatever commit we left it with (if any). We can then decide which
// release we want and let the engine establish what needs doing to the
// files that we now have. Once this is done, we can commit the installation
// record if there is anything to change in it.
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

// In addition to the usual outcome of an update operation, go_to() may
// establish that we need to go through Steam before we can complete the
// installation. This can only happen if we ask it to check the game's
// files.
//
type go_result = result | {readonly kind: "steam"};

// Check that we still have the game's files according to the depot
// manifests we kept when downloading the game.
//
// For now it seems sufficient to check that each file is in place and
// has the expected size. Hashing all the files would mean reading pretty
// much the entire game every time Xi starts.
//
// Note that some of the files described by these manifests are dealt
// with by IW4x. We need the IW4x manifests to tell which ones these are
// (see below).
//
async function
game_complete (t: tree,
               ds: readonly depot_plan[],
               ms: readonly manifest[]): Promise<outcome<boolean, failure>>
{
  // Establish which of the paths mentioned in the depot manifests are
  // taken care of by IW4x.
  //
  // Consider a file shipped by Steam for which we provide a replacement
  // in one of the IW4x components. The file we have on disk will quite
  // legitimately differ in size from the one described by the depot
  // manifest. Downloading it from Steam again would be a waste of time
  // since we would simply replace it again when installing IW4x.
  //
  // Much the same applies to a file that an IW4x manifest instructs us
  // to move somewhere else. In this case we can expect the source to
  // be missing and the destination, if it happens to be a depot file,
  // to contain something different from what Steam put there.
  //
  // Keep the directories that we remove separately since in this case
  // we have to exclude everything underneath them.
  //
  // Note that we do all this ignoring case. The paths in the two sets
  // of manifests may differ in case and still refer to what is meant
  // to be the same file in the installation (see make_download() for
  // the corresponding arrangement during the initial download).
  //
  const files = new Set<string> ();
  const dirs: string[] = [];

  for (const m of ms)
  {
    for (const f of [...m.files, ...m.links])
      files.add (f.path.toLowerCase ());

    for (const v of m.moves)
    {
      files.add (v.from.toLowerCase ());
      files.add (v.to.toLowerCase ());
    }

    for (const r of m.removes)
    {
      if (is_directory_path (r))
        dirs.push (r.toLowerCase ());
      else
        files.add (r.toLowerCase ());
    }
  }

  // Note that a directory path in a manifest includes the trailing
  // separator (see is_directory_path()). So the prefix comparison below
  // will, for example, match a file under players/ without matching a
  // file called players.txt.
  //
  const iw4x = (p: string): boolean =>
  {
    const l = p.toLowerCase ();

    return files.has (l) || dirs.some ((d) => l.startsWith (d));
  };

  for (const d of ds)
  {
    // Obtain the manifest that we used when downloading this depot.
    // We specifically keep a copy of it in the installation so that
    // we can do this check without having to obtain it from Steam
    // (we haven't signed in at this point).
    //
    const kept = await t.read_state (manifest_state (d.depot, d.manifest));

    if (kept.kind === "failed")
      return {kind: "failed", failure: classify_tree (kept.error)};

    const m = kept.value === null
      ? null
      : try_parse_kept_manifest (kept.value, d.depot, d.manifest);

    // If we no longer have the manifest, then we have no way of telling
    // what remains of this depot. One way we can end up here is if the
    // user has deleted the installation directory altogether, leaving
    // us with only the installation record.
    //
    // Treat an unusable copy of the manifest the same way. We will
    // obtain another copy as part of downloading the depot.
    //
    // Note that an error reading the manifest is dealt with above. We
    // should report such an error since another attempt to download the
    // depot may well run into the same problem accessing the directory.
    //
    if (m === null)
      return {kind: "done", value: false};

    for (const f of m.files)
    {
      // Leave the files that IW4x deals with to the subsequent content
      // convergence. As far as this check is concerned, they needn't
      // even be present.
      //
      if (iw4x (f.path))
        continue;

      const s = await t.stat (f.path);

      if (s.kind === "failed")
        return {kind: "failed", failure: classify_tree (s.error)};

      // It is sufficient to find one file that needs to come from
      // Steam. The download operation will go through the depots
      // itself and establish how much of the game we still have, so
      // there is little point in continuing the check here.
      //
      if (s.value.kind !== "file" || s.value.size !== f.size)
        return {kind: "done", value: false};
    }
  }

  return {kind: "done", value: true};
}

export function
make_recover (
  deps: update_deps
): operation<installation, installation, never, failure>
{
  return async (i) =>
  {
    // We may have stopped Xi partway through committing a change to the
    // installation's files. Before we start working on the installation
    // again, give the content engine a chance to finish that commit.
    //
    // Note that there is no need to resolve anything here. The engine
    // has all the information it needs to finish the commit in its
    // journal. In fact, the channel may have moved on to another release
    // since we prepared the commit, which is of no interest to us until
    // we have finished applying this one.
    //
    // We don't make recovery cancellable. Once we have got as far as
    // committing a change to the files, we want to get them into a
    // consistent state before relinquishing the installation.
    //
    const r = await recover (deps.make_tree (i.root));

    // Leave the installation record alone. We may have just finished
    // installing a release that the record has yet to hear about.
    //
    // There will be another operation following this one which will
    // decide what we want installed and bring the installation into
    // agreement with that decision (see make_verify()).
    //
    return r.kind === "done" ? {kind: "done", value: i} : r;
  };
}

// Return true if the two targets describe the same component builds.
//
// For example, immediately after promoting a nightly release to stable,
// resolving either channel may give us the same set of builds. As far
// as the contents of the installation are concerned, these are the same
// target.
//
function
same_builds (a: target, b: target): boolean
{
  // We rely on the resolver arranging the components in a particular
  // order. This way we can simply compare the corresponding entries
  // in the two targets.
  //
  // @@ Perhaps we should make this ordering a requirement of target
  //    itself? At the moment it is something we get by virtue of all
  //    the targets having originated in the resolver.
  //
  return a.builds.length === b.builds.length &&
         a.builds.every ((x, n) =>
         {
           const y = b.builds[n];

           // Note that the build identifier is in the context of a
           // component. There is no reason why two components couldn't
           // have builds published under the same identifier.
           //
           return y !== undefined && x.component === y.component &&
                  x.build === y.build;
         });
}

// Bring the installation to the specified target.
//
// We use this for checking the installation at startup and for changes
// to the installation explicitly requested by the user. In either case
// we start by resolving a release, at which point the caller gets to
// decide whether we should adopt it (see the follow predicate).
//
// The check argument indicates whether we should check that we still
// have the game's files. We normally do this at startup, before we are
// in a position to ask Steam for anything we may be missing.
//
async function
go_to (deps: update_deps,
       i: installation,
       to: resolve_input,
       follow: (resolved: target, installed: target) => boolean,
       check: boolean,
       sig: AbortSignal,
       report: (p: download_progress) => void): Promise<go_result>
{
  // Resolve the release we have been asked to go to. In the case of
  // verification, this will normally be whatever release is currently
  // published on the channel the installation follows.
  //
  // Once we have the result of the resolution, we know which particular
  // build of each component we are dealing with. From this point on we
  // can let the channel move as it pleases. For example, there is nothing
  // preventing someone from promoting another release to stable by the
  // time we get around to downloading its files.
  //
  // There is currently nothing of interest to report as progress during
  // the resolution.
  //
  const resolved = await make_resolve (deps) (to, sig, () => {});

  // Bail out if we couldn't resolve the release. So far we haven't
  // done anything to the installation directory and can simply return
  // the outcome of the resolution to the caller.
  //
  // @@ This means that we currently need access to the CDN to check an
  //    existing installation. Perhaps we should provide for checking an
  //    installation offline using the manifests of the installed builds
  //    (assuming we arrange to keep them locally)?
  //
  if (resolved.kind !== "done")
    return resolved;

  // Establish what we consider to be installed for the purposes of
  // deciding whether there is an update to perform.
  //
  // Note that we get this information from the installation record.
  // We may well find later on that very little of this release is
  // actually present in the installation directory. Or we may find
  // ourselves with the files of a newer release that we haven't yet
  // recorded as installed.
  //
  // If we have no separately recorded installed target, use the target
  // that we were supposed to have installed.
  //
  const installed = i.installed ?? i.target;

  // Ask the caller whether there is any reason to adopt the target
  // we have just resolved.
  //
  // For example, when verifying the installation, we may find that
  // the channel still resolves to the builds we already have. In
  // this case we can proceed with checking the installed release
  // without having anything new to say in the installation record.
  //
  // Note that in this case we keep the actual target object from the
  // record. We use its identity below to tell whether the caller
  // wanted us to adopt the resolved target.
  //
  const t = follow (resolved.value.target, installed)
    ? resolved.value.target
    : installed;

  // Now that we know which release we are going to end up with, obtain
  // the manifests for its builds.
  //
  // Note that the fact that we have elected to stay with the installed
  // release is no reason to dispense with this step. We still need to
  // know what files we are supposed to have if we are to establish
  // whether the installation is complete.
  //
  const ms = await fetch_manifests (deps.cdn, t, sig);

  // We need the manifests for all the components of the target before
  // we can do anything useful with them.
  //
  if (!Array.isArray (ms))
    return ms.kind === "failed" ? ms : {kind: "cancelled"};

  // If we are checking the installation at startup, establish whether
  // we can complete the operation without involving Steam.
  //
  // Suppose the user has deleted some of the game's fastfiles. We could
  // go ahead and put back whatever is missing of IW4x's files, but we
  // would still have an installation that we cannot use. We would then
  // have to go through Steam, after which the download operation would
  // take care of converging to the IW4x target anyway.
  //
  // So do this check before asking the content engine to do any work.
  // We have the manifests at this point and can account for the files
  // that IW4x deals with (see game_complete()).
  //
  // @@ We use the manifests of the target we are going to install for
  //    this check. What happens if the currently installed release
  //    removes a depot file which the new release no longer removes?
  //    Presumably we will have to obtain that file from Steam again.
  //
  if (check)
  {
    const g = await game_complete (deps.make_tree (i.root), i.depots, ms);

    if (g.kind !== "done")
      return g;

    if (!g.value)
      return {kind: "steam"};
  }

  // Let the content engine bring the installation to the selected
  // target.
  //
  // Note that we do this irrespective of whether we have adopted a
  // new target. For example, we may have resolved the same release
  // we already have recorded as installed but find that the user has
  // deleted iw4x.exe in the meantime. The engine will establish what
  // it can use of the files it finds in the installation directory
  // and obtain whatever else it needs.
  //
  // We distinguish the two cases when reporting progress to the
  // caller. If we kept the installed target, then whatever we are
  // downloading belongs to the release the user already had. If we
  // adopted the resolved target, then as far as the caller is
  // concerned we are performing an update.
  //
  // Note that the latter can involve no downloading at all (for
  // example, switching between two channels which currently resolve
  // to the same builds).
  //
  const phase = t === installed ? "iw4x" : "update";
  const c     = await converge (
    deps, deps.make_tree (i.root), ms, sig,
    (done, total) => {report ({phase, done, total});});

  // Bail out if we haven't managed to get the installation's files
  // into the state described by the target. We can only record a
  // release as installed once we have done that.
  //
  // In particular, if the operation was cancelled, then some of the
  // work it did may still be useful the next time we come through
  // here (think of pausing an update). The content engine keeps the
  // information necessary to make use of that work.
  //
  if (c.kind !== "done")
    return c;

  // If we stayed with the installed target, then there is nothing
  // to change in the installation record. This is the usual case
  // when starting Xi with an up-to-date installation.
  //
  // Note that we compare the target objects here. We have already
  // asked the caller whether there is anything of interest in the
  // newly resolved target and kept the installed object if there
  // wasn't.
  //
  if (t === installed)
    return {kind: "done", value: i};

  // We have now successfully installed the selected release and can
  // record this fact.
  //
  // Set both target and installed since we have fulfilled the request
  // represented by this target. In particular, if the user asked to
  // switch channels, then it is the new channel that we should resolve
  // the next time we check the installation.
  //
  // There is a window between the content engine committing its
  // changes and us committing the installation record. Suppose Xi
  // stops after the former but before the latter. The next time we
  // start we will still have the record of the old release and,
  // assuming the channel hasn't moved again, we will decide that we
  // need to install the same release we have just installed.
  //
  // This is fine since the content engine will establish what needs
  // doing by examining the installation. Presumably there will be
  // very little for it to do in this case, and we will get another
  // chance to commit the record.
  //
  // Note that at this point we no longer pay attention to cancellation.
  // The installation of the release has succeeded and we want to
  // finish recording it as such.
  //
  const next: installation = {...i, target: t, installed: t};
  const r = await deps.store.commit ({version: 2, installation: next});

  // Only give the caller the new installation if we have managed to
  // commit it. Otherwise the state machine would be working with an
  // installation that differs from the one we would load the next
  // time Xi starts.
  //
  return r.kind === "done"
    ? {kind: "done", value: next}
    : {kind: "failed", failure: classify_error (r.error)};
}

export function
make_verify (
  deps: verify_deps
): operation<installation, verify_result, download_progress, failure>
{
  return async (i, sig, report) =>
  {
    // As part of checking the installation, see if there is a newer
    // release of IW4x for us to install.
    //
    // Note that we resolve the installation's requested target. In
    // particular, if the user has placed a hold on a release, then
    // that is the release we should be resolving here. We don't want
    // the installation to be updated past the hold simply by starting
    // Xi again.
    //
    // For the purposes of this operation, a change of release is
    // interesting to us if it results in a different set of component
    // builds. If it doesn't, we can carry on with the installed target
    // and check that we still have its files.
    //
    // @@ There is one case where we may want to adopt the resolved
    //    target without any of the builds having changed. We can, for
    //    example, promote a build under a different version. As things
    //    stand, the installation will continue to report the version
    //    it had when we first installed that build.
    //
    const r = await go_to (
      deps, i,
      {channel: i.target.channel, hold: i.target.hold},
      (r, installed) => !same_builds (r, installed),
      true, sig, report);

    // The usual outcome is that we have managed to bring the
    // installation up to date and can give it back to the state
    // machine ready for use.
    //
    if (r.kind !== "steam")
      return r.kind === "done"
        ? {kind: "done", value: {kind: "verified", installation: r.value}}
        : r;

    // We found that there is something missing of the game itself.
    // At this point we effectively have an incomplete installation
    // and need to go through the installation procedure again.
    //
    // We need to record this before telling the state machine about
    // it. Consider what would happen if the user were to close Xi
    // after we presented them with the Steam sign-in page. The next
    // time they started Xi we would go through the motions of checking
    // an ostensibly complete installation again, only to arrive at
    // the same page.
    //
    // By committing the installation back to installing here, we
    // arrange for the next invocation of Xi to carry on directly
    // with completing the installation.
    //
    // As with the commit in go_to(), the state machine can only
    // proceed with the new installation once we have recorded it.
    //
    const next: installation = {...i, phase: "installing"};
    const c    = await deps.store.commit ({version: 2, installation: next});

    if (c.kind !== "done")
      return {kind: "failed", failure: classify_error (c.error)};

    // We may already have a saved token for a Steam account, in which
    // case the state machine can attempt to sign in without involving
    // the user. Give it the name of that account if we have one.
    //
    // Note that at this point we are only interested in whether there
    // is a token we can attempt to use. It will be up to the sign-in
    // operation to establish whether Steam will still accept it.
    //
    // Treat a token that we couldn't load as if we had none (see
    // load() for the corresponding logic at startup).
    //
    const t = await deps.credentials.load ();

    return {kind:  "done",
            value: {kind:         "steam",
                    installation: next,
                    account:      t.kind === "saved" ? t.account : null}};
  };
}

// Verification needs access to the credential store for the case where
// we find that the game's files need to be downloaded from Steam again
// (see verify_result).
//
export interface verify_deps extends update_deps
{
  readonly credentials: credential_store;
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
  return async (x, sig, report) =>
  {
    // Here we are dealing with a change to the installation explicitly
    // requested by the user. There may be something to change in the
    // installation record without there being any immediate change
    // to the files.
    //
    // Consider switching from nightly to stable just after promoting
    // the nightly release to stable. The two channels resolve to the
    // same builds and presumably there is nothing to download. We
    // still need to record that the installation is now following
    // stable so that this is what we resolve the next time around.
    //
    // Much the same applies to placing a hold on the currently
    // installed release. There will probably be nothing for us to
    // do to the files until the user removes the hold. The change
    // we are making here is to what the next verification will
    // resolve.
    //
    // So tell go_to() to adopt the resolved target if the builds
    // differ or if we have changed which release the installation
    // is supposed to follow.
    //
    // Note that we still go through the content engine if all that
    // has changed is the channel. We may find that some of the files
    // of the installed release need putting back, which we can take
    // care of as part of this operation.
    //
    // We leave checking the game's own files to make_verify(). The
    // operation the user has asked us to perform here concerns the
    // IW4x content and we should be able to complete it without
    // involving Steam.
    //
    const r = await go_to (
      deps, x.installation, x.to,
      (r, installed) => !same_builds (r, installed) ||
                        r.channel !== installed.channel ||
                        r.hold?.build !== installed.hold?.build,
      false, sig, report);

    // We didn't ask go_to() to check the game's files, so there
    // should be no way for us to get this outcome here.
    //
    if (r.kind === "steam")
      throw new contract_error ("update checked the game's files");

    return r;
  };
}
