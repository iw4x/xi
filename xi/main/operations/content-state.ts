import {
  is_directory_path,
  try_parse_array,
  try_parse_digest,
  try_parse_file_path,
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
     readonly executable: boolean};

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
const version = 1;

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

// Return the ownership record from the contents of content.json or null if
// we cannot decode it.
//
export function
try_parse_content (text: string): owned_file[] | null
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

  if (o === null || !exact (o, ["version", "files"]) ||
      o["version"] !== version)
    return null;

  // Either we get back a complete description of the owned content or we
  // get nothing. In particular, we don't want to silently lose an entry
  // that we couldn't decode and have the next content plan proceed on the
  // assumption that we no longer own the corresponding file.
  //
  // Note that an empty array is a valid description of owned content.
  //
  return try_parse_array (o["files"], try_owned_file);
}

export function
format_content (fs: readonly owned_file[]): string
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
    files: fs.map ((f) => ({path:     f.path,
                            size:     f.size,
                            sha256:   f.sha256,
                            mtime_ms: f.mtime_ms})),
  }) + "\n";
}

function
try_step (v: unknown): step | null
{
  // A step has a slightly different representation depending on what we
  // are going to do to the installation tree. For now all we can establish
  // is that we have an object whose members we can examine.
  //
  const o = try_plain (v);

  if (o === null)
    return null;

  // Most of the paths we are going to decode below are file paths and
  // several of the steps have more than one such path. Factor out the
  // decoding of a named member as a file path.
  //
  // Note that the directory removal case is somewhat special in this
  // respect (see below).
  //
  const path = (k: string): file_path | null => try_parse_file_path (o[k]);

  // Interpret the remaining members according to the kind of step.
  //
  // We check the shape of the object in each case since the set of members
  // that makes sense for one operation may not make sense for another.
  // In particular, a member that we don't recognize could describe some
  // aspect of the operation that we would otherwise fail to account for
  // when replaying it.
  //
  switch (o["kind"])
  {
    case "move":
    {
      // Both ends of a move are paths to individual files in the
      // installation tree. Use the normal file path decoder for each.
      //
      // Whether the source file is actually there by the time we get to
      // this step is another matter. It may, for example, be the result
      // of an earlier step in the same journal. We cannot establish that
      // from the representation of this step alone.
      //
      const from = path ("from");
      const to   = path ("to");

      return exact (o, ["kind", "from", "to"]) && from !== null && to !== null
        ? {kind: "move", from, to}
        : null;
    }

    case "remove_file":
    {
      // We have already made the decision that this is a file removal
      // when preparing the journal. So the path must decode as a file path
      // regardless of what might currently be found at that location in
      // the installation.
      //
      const p = path ("path");

      return exact (o, ["kind", "path"]) && p !== null
        ? {kind: "remove_file", path: p}
        : null;
    }

    case "remove_directory":
    {
      // This is the one case where we expect a directory path.
      //
      // The manifest's removal decoder can give us a path to either a
      // file or a directory. In the journal we have already resolved that
      // distinction into separate kinds of steps and need to make sure the
      // path agrees with the kind of removal that was recorded.
      //
      // Note that we don't try to infer the kind of removal from what is
      // currently on the file system. For all we know, the directory may
      // have already been removed by the time we get around to reading
      // this journal.
      //
      const p = try_parse_removal (o["path"]);

      return exact (o, ["kind", "path"]) && p !== null &&
             is_directory_path (p)
        ? {kind: "remove_directory", path: p}
        : null;
    }

    case "place":
    {
      // The digest identifies the content to be placed at the destination.
      // We don't need to know here where the engine keeps this content
      // or whether it is still available there. This is something the
      // engine has to deal with when carrying out the step.
      //
      // Note that the executable flag is part of the description of the
      // operation even on a platform where it may have no practical
      // effect. We want the journal to have the same interpretation on
      // either platform.
      //
      const sha256     = try_parse_digest (o["sha256"]);
      const to         = path ("to");
      const executable = try_flag (o["executable"]);

      // Note that false is a legitimate value for executable. An absent
      // executable member, on the other hand, means that we don't have
      // the complete description of the operation.
      //
      return exact (o, ["kind", "sha256", "to", "executable"]) &&
             sha256 !== null && to !== null && executable !== null
        ? {kind: "place", sha256, to, executable}
        : null;
    }

    case "copy":
    {
      // Much like place, except here we identify the source of the content
      // by its location in the installation tree.
      //
      // There is no digest in the description of the copy itself. The
      // expectation is that the plan has arranged for the appropriate
      // content to be available at from by the time we get to this step.
      //
      // In particular, the source need not have been present when we first
      // started the commit. It could be a file placed by an earlier step.
      //
      const from       = path ("from");
      const to         = path ("to");
      const executable = try_flag (o["executable"]);

      return exact (o, ["kind", "from", "to", "executable"]) &&
             from !== null && to !== null && executable !== null
        ? {kind: "copy", from, to, executable}
        : null;
    }

    default:
    {
      // We have no way of interpreting this step. In particular, we cannot
      // simply skip it and expect the subsequent steps to produce the
      // installation described by the journal's content.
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

  if (o === null || !exact (o, ["version", "done", "steps", "content"]) ||
      o["version"] !== version)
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
         done > steps.length
    ? null
    : {done, steps, content};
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
                          content: j.content}) + "\n";
}
