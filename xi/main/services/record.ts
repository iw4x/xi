import {
  try_parse_array,
  try_parse_build,
  try_parse_component,
} from "../../shared/content";

import {
  exact,
  try_flag,
  try_plain,
  try_text,
} from "../../shared/decode";

import {
  try_channel,
} from "../../shared/intent";

import type {
  history_entry,
} from "../../shared/content";

import type {
  shortcut_choice,
} from "../../shared/view";

import type {
  depot_plan,
  installation,
  installation_shortcuts,
  record,
  target,
  target_build,
} from "../core/contract";

// The installation record as kept in state.json.
//
// The file is effectively the installer's memory across runs. In particular,
// if we stopped partway through an installation, then what we read here is
// what we have to go on when deciding how to proceed the next time around.
//
// We keep the representation on disk the same as that of the record in
// memory. This saves us having to maintain a separate set of types for what
// is, at least for now, the same information.
//
// The decoding is much like that of the renderer's messages. We start with
// a value about which we know nothing and only construct a record once we
// have established that the whole document conforms to the schema.
//
// Note that we require the set of fields to match exactly at every level.
// If we were to accept a field we don't know about, then the next time we
// write the record we would lose whatever information was kept in that
// field. This could be particularly unfortunate if the file was written
// by a newer version of the installer.
//

// The schema version we currently read and write.
//
// Note that with the exact decoding below, adding a field to the record
// constitutes a change to the schema, even if the field can be null.
//
// @@ At some point we will presumably have to arrange for migrating records
//    of older schemas. For now we only deal with this one.
//
const version = 2;

// Return the record as JSON.
//
export function
format_record (r: record): string
{
  // There is little reason to try and save space here. The record is small
  // enough and having a reasonably readable file is quite useful when
  // trying to figure out what happened to someone's installation.
  //
  // Note that we simply write the record as given. By the time it gets here
  // it is expected to have been constructed according to the current
  // schema.
  //
  return JSON.stringify (r, null, 2) + "\n";
}

// Return true if the document purports to be a record of a newer schema
// than the one we know about.
//
export function
newer_record (v: unknown): boolean
{
  const o = try_plain (v);

  // All we need for this determination is an object with a version field
  // of its own. In particular, we cannot expect the rest of the object to
  // have the same shape as our record since it may have been written by
  // an installer which has since changed the format considerably.
  //
  if (o === null || !Object.hasOwn (o, "version"))
    return false;

  // The distinction we are interested in here is whether we have a schema
  // that we are too old to read. The caller can then treat the file as
  // such without having to make any assumptions about its contents.
  //
  // We do, of course, require the version itself to be a sensible number.
  // For example, a string containing a number is insufficient grounds
  // for concluding that the file came from a newer installer.
  //
  const n = o["version"];
  return Number.isSafeInteger (n) && typeof n === "number" && n > version;
}

// Try to decode a record, returning null if the document does not conform
// to the current schema.
//
export function
try_parse_record (v: unknown): record | null
{
  const o = try_plain (v);

  // Before looking at the contents of the record, establish that we have
  // the document envelope we expect. Any change to this envelope would
  // have to be dealt with as a change to the schema.
  //
  if (o === null || !exact (o, ["version", "installation"]))
    return null;

  if (o["version"] !== version)
    return null;

  const i = o["installation"];

  // There are two quite different reasons why we may end up without an
  // installation here. One is that the record was written at a point
  // where there was no installation. The other is that we could not make
  // sense of the installation that was recorded.
  //
  // In the former case we have successfully read the record and know
  // something about the state of the installer. In the latter case we
  // know very little about what may actually be on disk.
  //
  if (i === null)
    return {version, installation: null};

  // Once we know there is supposed to be an installation, we have to be
  // able to read the whole thing. In particular, don't turn an installation
  // we failed to decode into an absent installation since this would give
  // the caller a rather different picture of the state we are in.
  //
  const r = try_parse_installation (i);
  return r === null ? null : {version, installation: r};
}

function
try_parse_installation (v: unknown): installation | null
{
  const o = try_plain (v);

  if (o === null ||
      !exact (o, ["root", "target", "depots", "phase", "retry_at_ms",
                  "installed", "shortcuts"]))
    return null;

  // Note that this is a description of an installation at some point in
  // its lifetime. It need not describe a completed installation. For
  // example, we may have written the record before starting to download
  // anything and then been interrupted shortly afterwards.
  //
  // This is why we keep the target separate from the installed release.
  // The target tells us what we were trying to arrive at, which may still
  // be some ways off. The installed release, if any, tells us what we had
  // previously recorded as having installed.
  //
  // Note also that the presence of an installed release here is a statement
  // made by the record. Establishing that the corresponding files are
  // still there and are usable is something that has to happen elsewhere.
  //
  const root        = try_text (o["root"]);
  const tg          = try_parse_target (o["target"]);
  const depots      = try_parse_array (o["depots"], try_parse_depot);
  const phase       = o["phase"];
  const retry_at_ms = o["retry_at_ms"] === null
    ? null
    : try_count (o["retry_at_ms"]);
  const installed   = o["installed"] === null
    ? null
    : try_parse_target (o["installed"]);
  const shortcuts   = try_parse_shortcuts (o["shortcuts"]);

  // Some of the fields above are allowed to have no value. This poses a
  // small problem for us since null is what the individual decoders return
  // on failure.
  //
  // For such fields we have to go back to the original value to establish
  // what the null means. If the original value was null, then there was
  // nothing to decode and we are fine. If there was a value and we ended
  // up with null, then we have to reject the installation.
  //
  // Consider, for example, what would happen if we silently discarded a
  // retry time we couldn't decode. As far as the rest of the installer
  // would be concerned, there would no longer be any recorded reason to
  // defer the retry.
  //
  if (root === null                                     ||
      tg === null                                       ||
      depots === null                                   ||
      (phase !== "installing" && phase !== "installed") ||
      (o["retry_at_ms"] !== null && retry_at_ms === null) ||
      (o["installed"] !== null && installed === null)   ||
      shortcuts === null)
    return null;

  // At this point we have established that each field has a representation
  // we know how to deal with. We can now construct the installation without
  // passing any of the unexamined objects from the document along to the
  // caller.
  //
  // Note that this doesn't establish that every possible combination of
  // these values makes sense. For example, we haven't established that
  // the phase agrees with the presence of an installed release.
  //
  // @@ Should we check the invariants between fields here as well? We would
  //    need to be careful to account for the intermediate states that can
  //    legitimately end up in the file during an interrupted operation.
  //
  return {root, target: tg, depots, phase, retry_at_ms, installed, shortcuts};
}

function
try_parse_target (v: unknown): target | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["channel", "hold", "builds", "version"]))
    return null;

  // The target is the result of having resolved what is to be installed.
  // Once we have made that determination, we keep the actual builds in
  // the record since resolving the same channel again at some later point
  // may well give us a different set of builds.
  //
  // This is particularly relevant if we are resuming an installation.
  // Some of the files on disk may already correspond to the builds that
  // we resolved the first time around.
  //
  // We keep the channel information since it remains part of the user's
  // installation choice after we have resolved it. If the user has held
  // a release, then we keep the corresponding history entry here as well
  // so that we don't lose that choice across runs.
  //
  const channel = try_channel (o["channel"]);
  const hold    = o["hold"] === null ? null : try_parse_held (o["hold"]);
  const builds  = try_parse_array (o["builds"], try_parse_target_build);
  const ver     = try_text (o["version"]);

  // As with the installed release above, the absence of a hold is a
  // perfectly legitimate state which we must be able to distinguish
  // from a hold we failed to read.
  //
  // In particular, if we were to accept the latter as an absent hold,
  // then the installation could appear to be following the channel
  // again without the user having asked for this.
  //
  // Note that a failure to decode any one of the builds makes the entire
  // target invalid. The set of builds is what was resolved as a whole and
  // we have no way of telling what dropping one of them would leave us
  // with.
  //
  if (channel === null                        ||
      (o["hold"] !== null && hold === null)   ||
      builds === null                         ||
      ver === null)
    return null;

  // There is nothing to resolve here. What we want back is the target as
  // it was determined at the time the record was written, irrespective
  // of what is currently available on the CDN.
  //
  // @@ We don't check for multiple builds of the same component here.
  //    Perhaps this should be part of a more thorough check of the target
  //    before it is used.
  //
  return {channel, hold, builds, version: ver};
}

function
try_parse_target_build (v: unknown): target_build | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["component", "build"]))
    return null;

  // These names are the same ones we get from the CDN. In particular,
  // they will eventually be used to refer to a particular component's
  // build when we fetch its manifest.
  //
  // So use the same decoders as we use for the CDN's data. This way a
  // component or build name that we wouldn't accept when resolving the
  // target cannot subsequently find its way into one through state.json.
  //
  const component = try_parse_component (o["component"]);
  const build     = try_parse_build (o["build"]);

  return component === null || build === null ? null : {component, build};
}

// A held release, as we got it from the history.
//
function
try_parse_held (v: unknown): history_entry | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["build", "version", "date_ms", "commit"]))
    return null;

  // We keep the history entry with the hold so that we have the information
  // associated with the release the user selected, without having to go
  // back to the history every time we read the installation record.
  //
  // For example, the version as it appeared in the history at the time
  // the release was selected is part of what we know about the hold.
  // There is no need to try and derive it again from the build id.
  //
  const build   = try_parse_build (o["build"]);
  const ver     = try_text (o["version"]);
  const date_ms = try_count (o["date_ms"]);
  const commit  = o["commit"] === null ? null : try_text (o["commit"]);

  // Note that there need not be a commit associated with the build. We
  // represent this in the record in the same way as it is represented in
  // the history.
  //
  // If there is a commit in the document, then we expect to be able to
  // read it. There is no reason to discard it as part of decoding an
  // otherwise valid history entry.
  //
  if (build === null                          ||
      ver === null                            ||
      date_ms === null                        ||
      (o["commit"] !== null && commit === null))
    return null;

  // @@ This is effectively another decoder for a history entry. If we
  //    change the representation of an entry in the history, then we
  //    should probably revisit the representation we keep here as well.
  //
  return {build, version: ver, date_ms, commit};
}

function
try_parse_depot (v: unknown): depot_plan | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["depot", "manifest", "size"]))
    return null;

  // Much like the component builds above, the depots have already been
  // resolved by the time we write them to the record. What we are reading
  // here is the plan we were going to carry out (and may have carried out
  // in part already).
  //
  // Note the different representations of the depot and manifest ids.
  // The former is a number which we can represent exactly in JavaScript.
  // The latter can be a 64-bit number and we keep its textual representation
  // throughout. Converting it to a number here could give us a different
  // manifest id from the one we originally obtained from Steam.
  //
  const depot    = try_count (o["depot"]);
  const manifest = try_text (o["manifest"]);
  const size     = try_count (o["size"]);

  // Note that the size is taken from the plan. It tells us nothing about
  // how much of the depot, if any, we have managed to get onto the user's
  // machine since the plan was written.
  //
  // We have no useful interpretation of a partially decoded depot plan.
  // In particular, we shouldn't have to resolve a new manifest just to
  // make up for information missing from the record.
  //
  return depot === null || manifest === null || size === null
    ? null
    : {depot, manifest, size};
}

function
try_parse_shortcuts (v: unknown): installation_shortcuts | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["wanted", "pending"]))
    return null;

  // There are really two things we need to know about the shortcuts when
  // we come back to an installation. We need to know what the user wanted
  // and whether we still have some work to do to bring about that state.
  //
  // Consider an interruption after we have recorded a change to the
  // shortcut choice but before we have managed to make the corresponding
  // change to the Steam library. We still need the new choice the next
  // time around in order to finish what we started.
  //
  // This is why the pending flag accompanies the choice. We can preserve
  // the user's intent independently of how far we got with carrying it
  // out.
  //
  const wanted  = try_parse_choice (o["wanted"]);
  const pending = try_flag (o["pending"]);

  // Note that a clear pending flag doesn't establish that the shortcuts
  // are still present. The user could have removed one of them outside
  // the installer since we last wrote the record.
  //
  // All we are establishing here is what the installer knew at the time
  // it wrote the record.
  //
  return wanted === null || pending === null ? null : {wanted, pending};
}

function
try_parse_choice (v: unknown): shortcut_choice | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["desktop", "menu", "steam"]))
    return null;

  // Each of these is a choice the user has already made. In particular,
  // false has a meaning here: the user doesn't want the corresponding
  // shortcut to be part of the installation.
  //
  // We therefore need an actual boolean for each of the choices. We
  // cannot reasonably supply a default for something we couldn't read
  // without potentially changing what the user had asked for.
  //
  const desktop = try_flag (o["desktop"]);
  const menu    = try_flag (o["menu"]);
  const steam   = try_flag (o["steam"]);

  // Note that having no shortcuts at all is a perfectly valid choice.
  // The only reason to fail here is that we couldn't establish what one
  // of the choices was.
  //
  return desktop === null || menu === null || steam === null
    ? null
    : {desktop, menu, steam};
}

// Return the value if it is a non-negative safe integer and null otherwise.
//
function
try_count (v: unknown): number | null
{
  // The numbers we keep in the record through this decoder represent
  // discrete quantities. We expect to be able to use them in subsequent
  // arithmetic without having already lost precision in reading them.
  //
  // Note that checking for an integer alone would be insufficient. A
  // JavaScript number can represent an integer whose neighbouring
  // integers are no longer individually representable. For example,
  // incrementing such a number by one need not change its value.
  //
  // Zero is fine. In particular, there is no reason for a size recorded
  // in bytes to be positive.
  //
  // If we ever have to represent quantities beyond the safe integer
  // range, then we will need to change their representation in the
  // record (much like the manifest ids above).
  //
  return typeof v === "number" && Number.isSafeInteger (v) && v >= 0
    ? v
    : null;
}
