import {
  is_directory_path,
  try_parse_array,
  try_parse_digest,
  try_parse_file_path,
  try_parse_link_target,
  try_parse_removal,
} from "../../shared/content";

import {
  exact,
  try_flag,
  try_plain,
} from "../../shared/decode";

import type {
  directory_path,
  file_path,
  link_target,
  manifest_link,
  sha256_digest,
} from "../../shared/content";

// The two files that the IW4x content engine keeps in the .xi directory.
//
// The content.json file describes the files that we consider to belong to
// the IW4x installation. In particular, the fact that a file happens to be
// under the installation directory doesn't mean that we own it. The user
// may have put something there themselves and we need to be able to tell
// the difference when bringing the installation to another version.
//
// The commit.json file describes a change to this content that we have
// started making and may have to finish the next time we run. Note that
// during the commit the content record may still describe the installation
// as it was prior to the commit.
//
// We use pretty much the same decoding semantics here as for the
// installation record. Either we can make sense of the entire document
// according to the format we know about or we return null. There would be
// little point in recovering the parts of a journal that we happen to
// recognize since we could no longer say what the resulting installation
// would look like.
//
// Note that all we establish here is that the document conforms to the
// format. Whether it makes sense in the context of a particular installation
// is something that has to be established by the code using it.
//

// A file that we own as recorded on completion of a commit.
//
// We keep the size and modification time of the file so that on a subsequent
// survey we can, in the common case, establish that the file hasn't changed
// without having to read its contents again. This makes quite a difference
// for an installation where most of the content consists of large fastfiles
// that seldom change.
//
// The digest is the one corresponding to the content that we installed.
//
export interface owned_file
{
  readonly path:     file_path;
  readonly size:     number;
  readonly sha256:   sha256_digest;
  readonly mtime_ms: number;
}

// A file that will belong to us once the commit is complete.
//
// At the time we prepare the commit we already know what content the file
// is supposed to have. What we don't necessarily know yet is the modification
// time that the resulting file will have on the file system. This may, for
// example, be a file that we haven't placed in the installation yet.
//
// So we keep just this much information in the journal and obtain the
// remaining information when preparing the new ownership record.
//
export interface content_file
{
  readonly path:   file_path;
  readonly size:   number;
  readonly sha256: sha256_digest;
}

// An individual change to the installation tree as recorded in the journal.
//
// The idea here is that once we have decided what needs to be done to the
// installation, we can write down that decision in a form that will still
// be meaningful the next time Xi runs. In particular, the description of
// an operation must contain enough information for the commit machinery
// to perform it without having to reconstruct the original content plan.
//
export type step =

  // Relocate a file already present in the installation. This is useful,
  // for example, if the publisher changes the name of a file whose content
  // we already have.
  //
  | {readonly kind: "move"; readonly from: file_path; readonly to: file_path}

  // Remove an individual file from the installation.
  //
  | {readonly kind: "remove_file"; readonly path: file_path}
  | {readonly kind: "remove_link"; readonly path: file_path}

  // Remove a directory. Note that we preserve the distinction between a
  // file and a directory in the journal since the removal of the latter
  // has quite different implications for the installation tree.
  //
  | {readonly kind: "remove_directory"; readonly path: directory_path}

  // Place the content identified by the digest at the specified path.
  //
  // We record the digest since this is how we identify the object that is
  // to be placed. The location from which the engine obtains the object
  // is an implementation detail of the commit machinery.
  //
  // Note that we need to record whether the resulting file is to be
  // executable since this information is not implied by its content.
  //
  | {readonly kind:       "place";
     readonly sha256:     sha256_digest;
     readonly to:         file_path;
     readonly executable: boolean}

  // Make a copy of a file already available at another path.
  //
  // As with place, the executable flag describes the resulting file. In
  // particular, we don't have to assume that the permissions of the source
  // file are appropriate for the use we are going to make of its copy.
  //
  | {readonly kind:       "copy";
     readonly from:       file_path;
     readonly to:         file_path;
     readonly executable: boolean}

  | {readonly kind:       "mode";
     readonly to:         file_path;
     readonly executable: boolean}
  | {readonly kind:   "link";
     readonly to:     file_path;
     readonly target: link_target};

// The description of a commit that is in progress.
//
export interface journal
{
  // The number of steps recorded as having been completed, starting from
  // the beginning of the steps array. In other words, if this is zero then
  // we have yet to record the completion of the first step and if it is
  // equal to the number of steps then we have recorded the completion of
  // all the changes to the installation tree.
  //
  // Note that this doesn't necessarily tell us everything about what has
  // happened to the file system. In particular, we could have been
  // interrupted after making a change and before recording its completion
  // in the journal. It is up to the commit machinery to deal with this
  // possibility when resuming the commit.
  //
  readonly done: number;

  // The entire sequence of changes, including those that have already
  // been recorded as completed.
  //
  // We keep the sequence intact and advance done as we go so that the
  // meaning of a particular position in the journal remains the same
  // throughout the commit.
  //
  readonly steps: readonly step[];

  // The content that we expect to own on completion of the commit.
  //
  // Note that this describes the resulting ownership record in its
  // entirety. Some of these files may have already been present in the
  // installation and there may be no corresponding step for them.
  //
  readonly content: readonly content_file[];

  readonly links: readonly manifest_link[];
}

export interface owned_content
{
  readonly files: readonly owned_file[];
  readonly links: readonly manifest_link[];
}

// The version of the on-disk format understood by this implementation.
//
// For now the content record and the journal use the same version number.
// We check it explicitly even though there is currently only one version
// so that a journal written by a future version of Xi cannot accidentally
// be interpreted according to today's semantics.
//
// @@ If the two formats start evolving independently, then we will probably
//    want to have a separate version number for each.
//
const version          = 2;
const linkless_version = 1;

function
try_count (v: unknown): number | null
{
  // We use this for a byte count and for a count of completed steps. In
  // either case the value must be representable exactly as a JavaScript
  // number and must be greater than or equal to zero.
  //
  // Note that checking for an integer would not quite be sufficient here.
  // JSON.parse() can give us a number outside the range in which consecutive
  // integers are distinguishable. If we accepted such a value, then we could
  // end up using a count other than the one actually written in the file.
  //
  return typeof v === "number" && Number.isSafeInteger (v) && v >= 0
    ? v
    : null;
}

function
try_content_file (v: unknown): content_file | null
{
  // Bail out if this is something other than the object we expect for a
  // content entry.
  //
  // In particular, an entry with an additional member is considered
  // malformed even if we could otherwise decode it. If we ever introduce
  // another member with some bearing on how the file is to be installed,
  // then we will want the older implementation to reject such an entry.
  //
  const o = try_plain (v);

  if (o === null || !exact (o, ["path", "size", "sha256"]))
    return null;

  // We use the same interpretation of a file path and a digest as we do
  // when reading a manifest from the CDN. A file described by the local
  // content record should have the same representation as it had when we
  // originally obtained its description from the publisher.
  //
  const path   = try_parse_file_path (o["path"]);
  const size   = try_count (o["size"]);
  const sha256 = try_parse_digest (o["sha256"]);

  // Note that a zero-sized file is perfectly legitimate. In particular,
  // the count's null value has to be tested explicitly.
  //
  return path === null || size === null || sha256 === null
    ? null
    : {path, size, sha256};
}

function
try_owned_file (v: unknown): owned_file | null
{
  // An owned file is essentially a content file for which we have obtained
  // the modification time from the file system. We still check the shape
  // of the entire object here before passing the content part to the
  // common decoder.
  //
  const o = try_plain (v);

  if (o === null || !exact (o, ["path", "size", "sha256", "mtime_ms"]))
    return null;

  // There is little point in having two implementations of the rules for
  // decoding what is, for the most part, the same information. So make up
  // a content file object from the corresponding members and decode that.
  //
  // Note that we cannot pass o directly to try_content_file() since it
  // checks that the object has precisely the members of a content file.
  //
  const f        = try_content_file ({path:   o["path"],
                                      size:   o["size"],
                                      sha256: o["sha256"]});
  const mtime_ms = o["mtime_ms"];

  // A modification time is somewhat different from the other numbers we
  // keep in the record. For example, depending on the file system and what
  // Node gives us for stat.mtimeMs, we may have a fractional number of
  // milliseconds. A time prior to the Unix epoch is representable as a
  // negative number and is of no particular concern to us here either.
  //
  // All we require of this value is that it be a finite number which we can
  // write out again and compare to the time obtained on a subsequent survey.
  //
  // @@ The usefulness of this comparison is subject to the modification
  //    time resolution of the underlying file system. The policy for when
  //    we are prepared to reuse the digest belongs in the survey code.
  //
  return f === null || typeof mtime_ms !== "number" ||
         !Number.isFinite (mtime_ms)
    ? null
    : {...f, mtime_ms};
}

// Try to decode the ownership information for a single symbolic link
// from the contents of content.json. Return null if the entry cannot
// be decoded.
//
function
try_link (v: unknown): manifest_link | null
{
  // We retain pretty much the same information about a link in the
  // content record as we have in the manifest. In particular, we want
  // to know what was installed at the path the last time around, which
  // includes the target of the link as it was supplied at the time.
  //
  const o = try_plain (v);

  if (o === null || !exact (o, ["path", "target"]))
    return null;

  // Since these values will eventually be used when dealing with entries
  // in the installation tree, subject them to the same restrictions as
  // their counterparts in the manifest.
  //
  // Note that there is no attempt here to establish whether the target
  // actually resolves to something in the installation. The content
  // record is our recollection of what we've installed and the state
  // of the installation may have changed quite considerably since then.
  // We still want to be able to recover the ownership information in
  // such cases.
  //
  const path   = try_parse_file_path (o["path"]);
  const target = try_parse_link_target (o["target"]);

  return path === null || target === null ? null : {path, target};
}

// Decode the link ownership information according to the version of
// the content record. The fields argument describes the members common
// to both versions, excluding links.
//
// Return an empty array for a valid record predating link support and
// null if the record cannot be decoded.
//
function
try_links (o: Readonly<Record<string, unknown>>,
           fields: readonly string[]): manifest_link[] | null
{
  // We may be reading a content record written by a version of the
  // installer that had no notion of link ownership. There may still
  // be quite a bit of useful ownership information in such a record,
  // so we want to be able to carry it forward without requiring the
  // user to start with a new installation.
  //
  // From the point of view of the rest of the code, this amounts to
  // having an installation in which we don't currently own any links.
  // Represent this with an empty array so that the distinction between
  // the two versions doesn't have to propagate beyond the decoding
  // of the record.
  //
  // Note that we still expect the object to conform to the older
  // representation. In particular, a links member in a record claiming
  // to be of this version is grounds for failing to decode it.
  //
  if (o["version"] === linkless_version)
    return exact (o, fields) ? [] : null;

  // For the current version we expect the link ownership information
  // to be present in the record. Say we install an update that removes
  // the last link owned by the installation. We may now have no links
  // to record, but this is still a perfectly legitimate content record
  // of the current version with an empty links array.
  //
  // @@ If we end up accumulating more versions of the content record,
  //    it will probably make sense to deal with their conversion in
  //    one place before attempting to decode the individual members.
  //    For now the differences are small enough to accommodate here.
  //
  if (o["version"] !== version || !exact (o, [...fields, "links"]))
    return null;

  return try_parse_array (o["links"], try_link);
}

export function
try_parse_content (text: string): owned_content | null
{
  // There is a possibility that we find a content record whose contents
  // aren't valid JSON (for example, the user may have tried to edit it by
  // hand). Treat this in the same way as a document whose JSON
  // representation we cannot make sense of.
  //
  let v: unknown;

  try
  {
    v = JSON.parse (text);
  }
  catch
  {
    return null;
  }

  // Before attempting to interpret any of the entries, establish that
  // this is a content record in the version of the format we know about.
  //
  // It is quite conceivable that a later version will have a files member
  // that looks much like today's but for which the rules of ownership have
  // changed. So don't be tempted to accept a newer version on the grounds
  // that we can still decode its individual entries.
  //
  const o = try_plain (v);

  if (o === null)
    return null;

  const links = try_links (o, ["version", "files"]);

  if (links === null)
    return null;

  // Either we get back a complete description of the owned content or we
  // get nothing. In particular, we don't want to silently lose an entry
  // that we couldn't decode and have the next content plan proceed on the
  // assumption that we no longer own the corresponding file.
  //
  // Note that an empty array is a valid description of owned content.
  //
  const files = try_parse_array (o["files"], try_owned_file);

  return files === null ? null : {files, links};
}

export function
format_content (c: owned_content): string
{
  // Spell out the members of the file entry that make up the on-disk
  // representation.
  //
  // Note that TypeScript permits us to pass an object with additional
  // members where an owned_file is expected. If we were to serialize such
  // an object directly, then we could end up writing something that the
  // decoder above would subsequently refuse to read.
  //
  // This way the addition of some information to an in-memory
  // representation of a file doesn't inadvertently change the format of
  // content.json.
  //
  return JSON.stringify ({
    version,
    files: c.files.map ((f) => ({path:     f.path,
                                 size:     f.size,
                                 sha256:   f.sha256,
                                 mtime_ms: f.mtime_ms})),
    links: c.links.map ((l) => ({path: l.path, target: l.target})),
  }) + "\n";
}

function
try_step (v: unknown): step | null
{
  // At this point we have a value obtained from reading the journal
  // and have yet to establish that it represents an operation that
  // we know how to perform.
  //
  // The representation of a step depends on the kind of operation
  // it describes. What these representations have in common is that
  // they are all plain objects with a member identifying the kind of
  // step. So before examining any of the members, establish that we
  // have such an object.
  //
  const o = try_plain (v);

  if (o === null)
    return null;

  // A fair number of the members we examine below have the same
  // interpretation as far as their decoding is concerned. For
  // example, both from and to in a move step must satisfy the same
  // requirements that we impose on a file path elsewhere in the
  // installation engine.
  //
  // Factor out this bit of decoding. The directory removal case is
  // somewhat special in this respect (see below).
  //
  const path = (k: string): file_path | null => try_parse_file_path (o[k]);

  // With the kind of step established, we know what constitutes its
  // complete representation and can proceed with decoding it.
  //
  // Note that in each case we check that the object has exactly the
  // members that we expect. Consider a journal produced by a newer
  // version of Xi which introduces an additional member changing the
  // semantics of an existing operation. If we were to accept such a
  // step by simply decoding the members familiar to us, we could end
  // up carrying out an operation different from the one intended by
  // the version of Xi that prepared the journal.
  //
  // We want to be fairly conservative here since a successfully decoded
  // step may subsequently be used to make changes to the installation.
  //
  switch (o["kind"])
  {
    case "move":
    {
      // Both paths in a move step refer to individual files within
      // the installation tree. At this point we are concerned with
      // whether they are suitable for identifying those files.
      //
      // It would be premature to try to establish whether the source
      // file exists. For example, the journal may describe a sequence
      // of moves in which the source of this move is the destination
      // of a preceding one. The file may itself have been moved by
      // the time we get around to reading the journal.
      //
      // The interpretation of these paths in the context of the
      // current state of the installation belongs to the code that
      // carries out the step.
      //
      const from = path ("from");
      const to   = path ("to");

      return exact (o, ["kind", "from", "to"]) && from !== null && to !== null
        ? {kind: "move", from, to}
        : null;
    }

    case "remove_file":
    {
      // Recall that the planner has already decided what kind of
      // removal is appropriate for this path. What we need to
      // establish here is that the path in the journal agrees with
      // the kind of operation that was recorded.
      //
      // In particular, we should be able to decode this step just
      // as successfully after the file has been removed as we
      // could before its removal.
      //
      const p = path ("path");

      return exact (o, ["kind", "path"]) && p !== null
        ? {kind: "remove_file", path: p}
        : null;
    }

    case "remove_link":
    {
      const p = path ("path");

      return exact (o, ["kind", "path"]) && p !== null
        ? {kind: "remove_link", path: p}
        : null;
    }

    case "remove_directory":
    {
      // This is the one kind of step for which we expect to find
      // a directory path in the journal.
      //
      // The manifest has a somewhat different representation of a
      // removal in that the kind of removal is implicit in its path.
      // This distinction is resolved by the planner when producing
      // the corresponding step. By the time the step makes it into
      // the journal, both its kind and its path indicate that it
      // concerns a directory.
      //
      // We can reuse the decoder for manifest removal paths here,
      // provided we make sure that the path we end up with is in
      // fact a directory path.
      //
      // Note that is_directory_path() examines the representation
      // of the decoded path. There need not be a directory at that
      // location anymore for this to be a well-formed step.
      //
      const p = try_parse_removal (o["path"]);

      return exact (o, ["kind", "path"]) && p !== null &&
             is_directory_path (p)
        ? {kind: "remove_directory", path: p}
        : null;
    }

    case "place":
    {
      // In a placement step the content to be placed is identified
      // by its digest. Part of the reason for describing the content
      // this way is that the journal needn't concern itself with the
      // physical location of the corresponding object in the staging
      // area. The engine knows how to locate it given its digest.
      //
      // Note that the object may have already been consumed by a
      // previous attempt to carry out this step. The ability to
      // locate the object at the time of decoding is consequently
      // immaterial to the validity of the step.
      //
      // The executable member describes a property that the resulting
      // file is expected to have. We retain this part of the description
      // on Windows, too, so that the representation and interpretation
      // of a step in the journal remains independent of the platform
      // on which we happen to be carrying it out.
      //
      const sha256     = try_parse_digest (o["sha256"]);
      const to         = path ("to");
      const executable = try_flag (o["executable"]);

      // A value of false for executable is quite legitimate. In
      // particular, the step may require us to clear the executable
      // bit of the resulting file.
      //
      // It is the null value returned by the decoder that indicates
      // our inability to establish what the value of this member
      // was meant to be.
      //
      return exact (o, ["kind", "sha256", "to", "executable"]) &&
             sha256 !== null && to !== null && executable !== null
        ? {kind: "place", sha256, to, executable}
        : null;
    }

    case "copy":
    {
      // Much like a placement step, a copy describes the contents
      // that should end up at a particular path along with the
      // executable property that the resulting file should have.
      //
      // In this case we identify the content by referring to another
      // file in the installation tree. There is an implicit dependency
      // on the steps preceding this one having arranged for the
      // appropriate content to be available at the source path.
      //
      // For example, the planner could have arranged for an object to
      // be placed at one location and then copied to several other
      // locations. At the time we first read the journal, none of
      // these files may exist.
      //
      // As with the move case, establishing the validity of this
      // dependency is beyond what we can do by examining the
      // representation of an individual step.
      //
      const from       = path ("from");
      const to         = path ("to");
      const executable = try_flag (o["executable"]);

      return exact (o, ["kind", "from", "to", "executable"]) &&
             from !== null && to !== null && executable !== null
        ? {kind: "copy", from, to, executable}
        : null;
    }

    case "mode":
    {
      // A mode step describes a change to the executable property
      // of a file whose contents we expect to be correct by the time
      // we get around to carrying out the step.
      //
      // Note that the flag specifies the state we want the executable
      // bit to end up in. This is significant for replaying the step
      // since setting the bit to a particular value any number of
      // times will produce the same result.
      //
      const to         = path ("to");
      const executable = try_flag (o["executable"]);

      return exact (o, ["kind", "to", "executable"]) &&
             to !== null && executable !== null
        ? {kind: "mode", to, executable}
        : null;
    }

    case "link":
    {
      const to     = path ("to");
      const target = try_parse_link_target (o["target"]);

      return exact (o, ["kind", "to", "target"]) &&
             to !== null && target !== null
        ? {kind: "link", to, target}
        : null;
    }

    default:
    {
      // We have no way of establishing what changes this step is
      // meant to make to the installation.
      //
      // In particular, some of the subsequent steps in the journal
      // may rely on the state that carrying out this step would have
      // established. Skipping it could invalidate a good portion of
      // the remainder of the plan.
      //
      // The caller will have to consider the journal undecodable
      // and refrain from attempting to replay it.
      //
      return null;
    }
  }
}

// Return the journal from the contents of commit.json or null if we cannot
// decode it.
//
export function
try_parse_journal (text: string): journal | null
{
  // Much like try_parse_content() above, we treat malformed JSON as a
  // failure to decode the document.
  //
  // Note that what the caller can do about such a journal is quite a
  // different matter from what it can do about a malformed content record.
  // Here we may be looking at an installation to which we have already
  // made some of the changes described by the journal.
  //
  // We leave the decision as to what can be recovered to the caller.
  //
  let v: unknown;

  try
  {
    v = JSON.parse (text);
  }
  catch
  {
    return null;
  }

  // Establish that we know which journal format we are dealing with
  // before attempting to interpret any of its steps.
  //
  // In particular, the fact that a newer journal contains operations that
  // we recognize doesn't imply that we can safely resume its execution.
  // The semantics of these operations are part of the versioned format.
  //
  const o = try_plain (v);

  if (o === null)
    return null;

  const links = try_links (o, ["version", "done", "steps", "content"]);

  if (links === null)
    return null;

  // Decode the entire sequence of steps, including the ones that the
  // journal says have already been completed.
  //
  // We want to establish that the entire journal was written according
  // to the format we know about. There is little to be gained by making
  // an exception for the completed portion of the journal, particularly
  // since we haven't yet established that done is a meaningful position
  // in the sequence.
  //
  // We need the resulting content here as well since it is the information
  // from which the next ownership record will be prepared. Getting to the
  // end of the steps without being able to account for the resulting files
  // would leave us with an installation whose ownership we cannot record.
  //
  const done    = try_count (o["done"]);
  const steps   = try_parse_array (o["steps"], try_step);
  const content = try_parse_array (o["content"], try_content_file);

  // The individual members may all be valid and still describe something
  // that cannot be a journal. For example, we could have a count of ten
  // completed steps in a journal that contains only five.
  //
  // Note that done being equal to steps.length is legitimate. We may have
  // recorded the completion of the last step and then been interrupted
  // before writing out the new ownership record. We still need to be able
  // to read the journal in this case.
  //
  // @@ This is currently the only relationship between members of the
  //    journal that we check here. For example, we don't check for two
  //    entries in content describing the same path. Presumably a journal
  //    produced from a valid content plan won't have this problem. Should
  //    we establish this again when reading it back?
  //
  return done === null || steps === null || content === null ||
         done > steps.length ||
         (o["version"] === linkless_version &&
          steps.some ((s) => s.kind === "link"))
    ? null
    : {done, steps, content, links};
}

export function
format_journal (j: journal): string
{
  // Write out the complete description of the commit, including its
  // current position in the sequence of steps.
  //
  // In particular, advancing done doesn't change the sequence of steps
  // that we write out. The description of the commit remains the same
  // from the time we first write the journal until we no longer need it.
  //
  // Note that we merely produce the representation of the journal here.
  // Making sure that an interrupted write leaves something that can be
  // used for recovery is the responsibility of the code writing this
  // representation to the file system.
  //
  // @@ Unlike format_content(), here we rely on the nested objects having
  //    precisely the members of their respective types. Perhaps we should
  //    be consistent in this respect and spell out their on-disk
  //    representations as well?
  //
  return JSON.stringify ({version,
                          done:    j.done,
                          steps:   j.steps,
                          content: j.content,
                          links:   j.links}) + "\n";
}
