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

// Resolve what is effectively a moving target (a channel) into something
// that we can subsequently install and, if necessary, resume installing
// without having to resolve it again.
//
// The interesting bit here is that a channel's manifest doesn't actually
// tell us which build it belongs to. We could fetch the channel's manifest
// directly but then what would we record as the build of this component?
// So we go via the channel's history, which gives us the build, and fetch
// the manifest for that build. The latter is immutable, which is the
// property we rely on when installing the resolved target.
//
// There is another complication in that what the user thinks of as an
// IW4x release is actually made up of several independently published
// components. We have to resolve all of them before we can tell whether
// we have something that can be installed.
//
// Note that nothing we do here changes the installation. We can abandon
// resolution at any point and there is nothing to undo.
//
export interface resolve_deps
{
  readonly cdn:      cdn;
  readonly platform: NodeJS.Platform;
}

// The components that constitute an installation are currently a property
// of Xi. The component index published on the CDN tells us what is there
// but it doesn't tell us what an IW4x installation should consist of.
//
// In particular, a component appearing in the index doesn't mean that we
// should start installing it. Conversely, a component that we expect to
// install disappearing from the index renders the target unresolvable.
//
// The steam-helper component is needed on Linux where we start IW4x via
// Steam's Proton. On Windows we can start the client directly.
//
// The launcher component is a bit of a special case. Its purpose is to
// describe the removal of files belonging to the old launcher. Since we
// don't install the launcher in the first place, there is nothing for
// this component to do in an installation managed by Xi.
//
// Keep client first. It is the component whose history the user sees
// when selecting a release and whose version we use to describe the
// installation as a whole.
//
// @@ At some point we may want the composition of an installation to be
//    described by the CDN. We would then need to think about how to retain
//    the composition of an older release (especially a held one).
//
const component_table: readonly (readonly [string, boolean, boolean])[] = [
// name                   Windows  Linux
//
  ["client",                true,    true],
  ["rawfiles",              true,    true],
  ["assets",                true,    true],
  ["client-x64",            true,    true],
  ["assets-x64",            true,    true],
  ["dlc",                   true,    true],
  ["steam-helper",          false,   true],
  ["umu-proton",            false,   true],
  ["steam-runtime-sniper",  false,   true],
  ["launcher",              false,   false],
];

function
component_of (s: string): component_name
{
  // We use the same representation of a component name here as we do for
  // names that come from the CDN. This saves us from having two slightly
  // different notions of what constitutes a valid component name.
  //
  // Note that the strings we pass here come from this file. A failure to
  // parse one is a programming error, presumably a typo in the table
  // above, which we want to find out about when running Xi.
  //
  const c = try_parse_component (s);
  expect (c !== null, `valid component name ${s}`);
  return c;
}

// The component whose release identifies the installation to the user.
// Keep the parsed name around since we use it in several places below
// and elsewhere in the operations.
//
export const client = component_of ("client");

const unheld: ReadonlySet<component_name> = new Set ([
  component_of ("umu-proton"),
  component_of ("steam-runtime-sniper"),
]);

// Return the components that make up an installation on this platform,
// preserving their order in the table.
//
export function
components_of (platform: NodeJS.Platform): component_name[]
{
  // We currently get here on one of two platforms, so the non-Windows
  // case is effectively Linux.
  //
  // @@ Should we ever get as far as resolving on another platform, this
  //    would quietly give us the Linux set of components. For now we
  //    rely on the unsupported platform check having happened before
  //    we get here.
  //
  return component_table
    .filter (([, windows, linux]) => platform === "win32" ? windows : linux)
    .map (([n]) => component_of (n));
}

// A component resolution can end prematurely. The result in this case
// is in the same form as the result of the operation, which allows us
// to propagate it without having to interpret it again at every level.
//
type halt =
  | {readonly kind: "cancelled"}
  | {readonly kind: "failed"; readonly failure: failure};

// What we know about a component once we have resolved it.
//
// We keep the history entry around since some of the information we
// need to construct the target (in particular, the build and version)
// is only available there. The manifest is what we will use to check
// whether this component can be installed together with the others.
//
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
  // These failures arise from the interpretation of what the CDN gave
  // us. The requests themselves may have completed successfully, in
  // which case there is no CDN error to classify.
  //
  return {kind: "failed", failure: {code, class: "other"}};
}

function
halt_of (e: cdn_error): halt
{
  // Note that an aborted request doesn't necessarily mean that the
  // operation as a whole has been cancelled. It could have been aborted
  // by us on account of another component having failed to resolve
  // (see make_resolve() below).
  //
  // We leave it to the caller that has the results of all the component
  // resolutions to figure out how the operation actually ended.
  //
  return e.kind === "aborted"
    ? {kind: "cancelled"}
    : {kind: "failed", failure: classify_cdn (e)};
}

// Pick an entry from a component's channel history.
//
// Without a hold we install whatever was last published to the channel.
// With a hold we have to reconstruct, as best we can from the histories
// available to us, what the installation would have looked like at the
// time the held client release was published.
//
export function
pick_entry (entries: readonly history_entry[],
            c: component_name,
            hold: history_entry | null): history_entry | null
{
  const qualifies = (e: history_entry): boolean =>
  {
    // The usual case is that the user is following the channel, in which
    // case any entry will do as far as this predicate is concerned. We
    // will pick the last such entry below.
    //
    if (hold === null || unheld.has (c))
      return true;

    // A hold is expressed in terms of a client release. For client we
    // know exactly which build we are after and can look it up directly.
    //
    // For the other components there is no corresponding build recorded
    // in the hold. Consider, for example, a rawfiles release published
    // a day after the client release that the user is holding. Installing
    // it would bring into the held installation something that didn't
    // exist when that client release was published.
    //
    // So for most of these components we use the date of the held entry
    // as the cutoff. Note that an entry published at the same time qualifies
    // as well.
    //
    // @@ This is an approximation of what constituted the release at
    //    the time. If we ever need to reproduce a release exactly, we
    //    will probably need the client release to record the builds of
    //    the other components that went into it.
    //
    return c === client ? e.build === hold.build : e.date_ms <= hold.date_ms;
  };

  // There is a subtle distinction between the order in which entries
  // occur in the history and the order suggested by their dates. For
  // example, the publisher's clock could have been corrected between
  // two publications, resulting in the second entry having an earlier
  // date than the first.
  //
  // The position in the history tells us which publication superseded
  // which. The date only enters into deciding whether a publication
  // qualifies for the held release.
  //
  // Thus, having found an entry that qualifies starting from the end
  // of the history, we have the one we need. In particular, there is no
  // need to sort the entries by date.
  //
  return entries.findLast (qualifies) ?? null;
}

export function
make_resolve (
  deps: resolve_deps
): operation<resolve_input, resolve_value, never, failure>
{
  return async (x, sig) =>
  {
    // Before going off and fetching a potentially substantial amount of
    // information, establish whether the CDN has all the components
    // that we will need.
    //
    // Strictly speaking, we could dispense with fetching the index and
    // simply try to resolve each component. But then a component that
    // is no longer published would manifest itself as a failure to
    // retrieve its history.
    //
    // The index gives us a convenient place to establish that the
    // installation we are about to resolve is still described by the
    // CDN at all.
    //
    const index = await deps.cdn.index (sig);

    if (index.kind === "failed")
      return halt_of (index.error);

    // Note that we derive the set of components from the platform and
    // check it against the index. In particular, the order of the
    // components in the index has no effect on the resolved target.
    //
    const cs = components_of (deps.platform);

    if (!cs.every ((c) => index.value.components.includes (c)))
      return fail ("XI-4005");

    // Now resolve each component independently. There is no reason for
    // one component to wait for another here: all the information needed
    // to pick its build is already in the input to this operation.
    //
    // What we do need is a way to tell the remaining requests to stop
    // if one of the components fails to resolve. For example, there is
    // little point in continuing to fetch the assets manifest once we
    // have established that the held client build is no longer available.
    //
    // We cannot use the operation's abort controller for this (we only
    // have its signal anyway). The distinction is significant since the
    // operation should still report the failure that caused us to stop.
    //
    // So give this group of requests an abort controller of its own and
    // arrange for either signal to abort them. Later on we will still
    // be able to consult sig to establish whether the operation itself
    // was cancelled.
    //
    const local = new AbortController ();
    const both  = AbortSignal.any ([sig, local.signal]);

    const pick = async (c: component_name): Promise<picked | halt> =>
    {
      // Start with the history since this is where we establish the
      // identity of the build that we are going to install.
      //
      // Consider what would happen if we fetched the history and the
      // current channel manifest independently. A publication taking
      // place between the two requests could leave us with a history
      // entry describing one build and a manifest describing the next.
      //
      // Fetching the manifest by the build obtained from the history
      // avoids this particular race.
      //
      const h = await deps.cdn.history (c, x.channel, both);

      if (h.kind === "failed")
        return halt_of (h.error);

      const entry = pick_entry (h.value.entries, c, x.hold);

      // We distinguish the case where we couldn't find a suitable client
      // release from the case where we couldn't find something to go
      // with it.
      //
      // In the former case we couldn't resolve the release that the user
      // asked for. In the latter we have established what to install for
      // client (or will do so independently) but cannot put together a
      // complete installation from the available component histories.
      //
      // Note that this can happen with a perfectly valid history. For
      // example, a component may have been introduced after the date
      // of a held release, leaving us without a qualifying entry.
      //
      if (entry === null)
        return fail (c === client ? "XI-4004" : "XI-4005");

      // From this point on we know which build we are after and a change
      // to the channel shouldn't affect us. In particular, it is fine
      // for another build to be published in the time it takes us to
      // retrieve this manifest.
      //
      const m = await deps.cdn.manifest (c, entry.build, both);

      if (m.kind === "failed")
        return halt_of (m.error);

      // There is a bit of redundancy between the history entry and the
      // manifest in that both can carry the commit from which the build
      // was produced. Use this to catch a manifest that is inconsistent
      // with the history entry we have selected.
      //
      // The commit is optional in both places, so we can only perform
      // this check if both happen to have it.
      //
      // Note that the commit alone doesn't identify the build. We could
      // conceivably have several builds of a component produced from
      // the same commit. The identity of the manifest still comes from
      // fetching it by entry.build above.
      //
      // @@ Should we eventually have the manifest carry the build
      //    identifier? This would allow us to check the association
      //    directly and would make a misplaced manifest easier to
      //    diagnose.
      //
      if (m.value.commit !== null && entry.commit !== null &&
          m.value.commit !== entry.commit)
        return fail ("XI-4005");

      // Keep the entry together with the manifest so that we don't have
      // to recover their association when constructing the target below.
      //
      return {kind: "picked", component: c, entry, manifest: m.value};
    };

    // Start resolving all the components and wait for all the resolutions
    // to finish.
    //
    // If one fails, ask the rest to stop. Note that by the time we get
    // around to doing this some of them may already have finished and
    // some may be about to report a failure themselves. This is fine
    // since we are going to examine all the results anyway.
    //
    // In particular, we want to wait for the requests that we have asked
    // to stop before returning from the operation. We don't want this
    // operation to be considered finished with some of its requests
    // potentially still running.
    //
    const rs = await Promise.all (cs.map (async (c) =>
    {
      const r = await pick (c);

      if (r.kind === "failed")
        local.abort ();

      return r;
    }));

    // If the operation itself was cancelled, we are done. This includes
    // the case where we happened to finish resolving all the components
    // just as the cancellation came in.
    //
    // There is nothing to preserve from this attempt at resolution and
    // a subsequent attempt will resolve the target afresh.
    //
    if (sig.aborted)
      return {kind: "cancelled"};

    // Here we have to be a little careful about how we interpret the
    // results.
    //
    // Suppose resolving rawfiles failed and, as a result, we aborted
    // the request for client's manifest. Since Promise.all() gives us
    // the results in the order of the input, the first result we look
    // at would say that resolving client was cancelled. Returning that
    // result would lose the rawfiles failure that caused the cancellation
    // in the first place.
    //
    // So first see if there is a failure anywhere among the results.
    // The cancellations resulting from local.abort() are incidental to
    // this failure.
    //
    // Note that if several components failed, we report the first
    // failure in component order. This may be a different failure from
    // the one that originally caused us to abort the outstanding
    // requests.
    //
    const f = rs.find ((r) => r.kind === "failed");

    if (f !== undefined)
      return f;

    // At this point we expect to have resolved all the components.
    // Collect the successful results, preserving the order in which
    // the components were specified.
    //
    // If we do encounter a cancellation here, there is no failure
    // among the results to account for it and we have no complete
    // target to return. Treat the whole resolution as cancelled.
    //
    const ps: picked[] = [];

    for (const r of rs)
    {
      if (r.kind !== "picked")
        return {kind: "cancelled"};

      ps.push (r);
    }

    // So far we have been dealing with each component in isolation.
    // The fact that every component has a valid manifest doesn't mean
    // that we can install the contents of all these manifests into the
    // same directory.
    //
    // For example, two components could have acquired the same file
    // independently. Each manifest would be perfectly valid on its own,
    // but we would have a problem establishing which component owns
    // the installed file.
    //
    // Check the manifests together before handing the target to the
    // rest of the machine. We can work out how much space its files
    // account for in the process.
    //
    const size = check (ps.map ((p) => p.manifest));

    if (size === null ||
        (deps.platform === "win32" &&
         ps.some ((p) => p.manifest.links.length !== 0)))
      return fail ("XI-4005");

    // What we retain in the target is the identity of every build that
    // we have resolved. With this information the installation operation
    // can retrieve the same manifests at a later time without consulting
    // the channel histories again.
    //
    // This is particularly significant for a download that is resumed
    // after Xi has been restarted. The contents of the channel may have
    // changed considerably since we originally resolved it.
    //
    const builds: target_build[] = ps.map (
      (p) => ({component: p.component, build: p.entry.build}));

    // The version of the installation is the version of its client
    // release. It comes from the history entry we picked, which is
    // the same entry the user would have seen in the release history.
    //
    // We know client is among the resolved components since it is
    // unconditionally included by components_of() and we have already
    // established that every component was resolved successfully.
    //
    const c = ps.find ((p) => p.component === client);
    expect (c !== undefined, "client among the components");

    // Retain the channel and the hold as well. They describe how we
    // arrived at this target and will be needed the next time the
    // installation is resolved. The builds describe the particular
    // result of this resolution.
    //
    // Note that the hold only identifies the release the user asked to
    // stay on. It is the resolved set of builds that identifies what
    // we are actually going to install.
    //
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

// Check whether the manifests can describe the contents of a single
// installation and, if so, return the combined size of their files.
//
// This is the part of manifest validation that we couldn't perform
// when decoding an individual manifest, since at that point we didn't
// know what other manifests it would be installed together with.
//
export function
check (ms: readonly manifest[]): number | null
{
  // From the file system's point of view the components cease to be
  // separate entities once their files are installed. We can therefore
  // treat all their file entries as if they came from one manifest for
  // the purposes of the checks below.
  //
  const files = ms.flatMap ((m) => m.files);
  const links = ms.flatMap ((m) => m.links);

  // Make sure every file has an unambiguous place in the installation.
  //
  // Apart from the obvious case of two components installing a file at
  // the same path, consider one component installing a file called foo
  // and another installing foo/bar. There is no way to represent both
  // in the same directory tree.
  //
  // Note that we don't make an exception for two files that happen to
  // have the same digest. We still need to be able to establish who owns
  // the installed file when one of the components ceases to provide it.
  //
  if (collides ([...files, ...links].map ((f) => f.path)))
    return null;

  // There is another, somewhat less obvious, property that the paths in
  // the manifests must have. Consider one component installing something
  // under main/iw4x/ and another referring to Main/iw4x/ in a move.
  //
  // Depending on the file system, these may refer to the same directory
  // or to two different directories. We want the manifests to describe
  // the same directory tree on either kind of file system.
  //
  // For this check we have to look beyond the files being installed.
  // A move refers to the file system through both its source and
  // destination and a removal may refer to a directory that still has
  // files installed by another component.
  //
  // Note that we only collect these additional paths for the spelling
  // check. It is perfectly reasonable for a move or a removal to refer
  // to a path that occurs elsewhere in the manifests. In fact, this is
  // often precisely what we want when describing a change to an existing
  // installation.
  //
  // The interpretation of such changes is left to the content planner.
  //
  const paths: removal_path[] = [
    ...files.map ((f) => f.path),
    ...links.map ((l) => l.path),
    ...ms.flatMap ((m) => m.moves.flatMap ((v) => [v.from, v.to])),
    ...ms.flatMap ((m) => m.removes),
  ];

  if (!spells_alike (paths))
    return null;

  // As we go through the files to calculate their combined size, there
  // is one more cross-manifest consistency check we can perform.
  //
  // The CDN addresses an object by its SHA-256 digest. Several files
  // can refer to the same object, including files that belong to
  // different components. If they do, they must agree on the size of
  // that object.
  //
  // Keep track of the size associated with each digest as we encounter
  // it so that we can check subsequent references to the same object.
  //
  const sizes = new Map<string, number> ();
  let n       = 0;

  for (const f of files)
  {
    // We only need to check the size if we have seen this digest before.
    // Note that zero is a perfectly valid size, so check explicitly for
    // the absence of an entry in the map.
    //
    // A discrepancy here means we have two descriptions of what is
    // supposed to be the same object. At least one of them must be
    // wrong and there is little we can do to establish which without
    // actually fetching the object.
    //
    const s = sizes.get (f.sha256);

    if (s !== undefined && s !== f.size)
      return null;

    sizes.set (f.sha256, f.size);

    // Note that we account for the size of every file regardless of
    // whether we have already seen its digest.
    //
    // For example, we may have two files with identical contents that
    // can be downloaded as a single object. Once installed, we still
    // have two files at two different paths. The size we are calculating
    // here is that of the installed content.
    //
    // Any savings from having an object already available locally will
    // be accounted for when planning the actual download.
    //
    n += f.size;

    // Each individual file size having been validated when decoding
    // its manifest doesn't guarantee that their sum is representable
    // as a safe integer.
    //
    // We use this value later to establish how much space is needed
    // for the installation, so we need to be able to rely on integer
    // arithmetic involving it. Bail out as soon as the sum ceases to
    // be a safe integer.
    //
    // In practice we are unlikely to have an installation anywhere
    // near this size. Still, the values we are adding come from the
    // manifests and there is no particular reason to trust their sum.
    //
    if (!Number.isSafeInteger (n))
      return null;
  }

  // Note that this is the size of the files described by the manifests.
  // The space occupied by the installation during convergence can be
  // greater (we may, for example, still have the old contents of a file
  // around when obtaining its replacement).
  //
  return n;
}
