import {
  exact,
  exact_optional,
  try_plain,
  try_text,
} from "./decode";

import type {
  channel,
} from "./intent";

// The format of the documents served by the IW4x CDN.
//
// Each component has a manifest for every published build. Once published,
// the manifest of a build stays as it is, and we can refer to it by the
// component's name and the build's id. A channel, on the other hand, can
// change over time. The publisher maintains a copy of the manifest of the
// build currently selected by the channel so that a client interested in
// the current release can get at its manifest directly.
//
// There is a subtle distinction between the version in the manifest of a
// build and the one in the manifest of a channel. The former is the version
// assigned to the build when it was published. When promoting a build we
// may assign another version to it (the tag under which it is promoted, for
// example). The publisher puts this version in the channel's copy of the
// manifest and in the corresponding history entry. The original manifest
// of the build remains as it was.
//
// This means that we can encounter the same build under several versions
// over the course of its lifetime. In particular, the version is unsuitable
// for establishing the identity of a build. We use the build id for that.
//
// The job of the decoding functions below is to establish that a document
// conforms to the format, including those properties of its contents that
// we can establish by looking at the document in isolation. Resolution
// establishes whether the documents selected for an installation make sense
// together.
//
// Note that we have no knowledge of the installation on disk at this point.
// For example, having established that a path conforms to the content path
// grammar, we still need to establish that we can use this path to access
// the installation. One of its directories may have been replaced with a
// symbolic link since the last time we accessed it. It is the responsibility
// of the operation performing the access to establish that it stays within
// the installation and leaves the files that we don't manage alone.
//
// The values we deal with here come from JSON.parse() (see decode.ts).
// In particular, by the time we get to look at an object, only the last
// occurrence of a field with a given name remains.
//
// @@ If we ever need to diagnose duplicate fields in the documents themselves,
//    then presumably we will need to do this at the JSON parsing level.
//
// For now there is only one format that we know how to interpret. We require
// the document to identify itself as being of this format and to contain
// exactly the fields that this format defines. A future format may assign
// meaning to a field that we would otherwise silently ignore.
//

// The name of a component and the id of one of its builds.
//
// Note that both of these end up as individual segments of paths used to
// access the CDN. Their grammar is chosen accordingly: a component name
// consists of words of lowercase ASCII letters and digits separated by
// single hyphens (this is what the publisher requires). A build id has
// somewhat more latitude to accommodate the schemes used by the different
// components to identify their builds.
//
// In both cases we limit the length to 128 characters.
//
// The brands allow the rest of the implementation to distinguish strings
// whose grammar has already been established from arbitrary strings. In
// particular, there should be no need to repeat these checks at every
// place where we construct a CDN path.
//
export type component_name = string & {readonly brand: "component_name"};
export type build_id       = string & {readonly brand: "build_id"};

// The digest of the contents of a file, which is how we identify an object
// on the CDN. There is a single spelling of a digest in the format: 64
// lowercase hexadecimal digits.
//
// Note that the digest identifies the contents of the file independently
// of the name under which it is installed. Two files with different paths
// can refer to the same object.
//
export type sha256_digest = string & {readonly brand: "sha256_digest"};

// A path relative to the root of the installation, with / as the directory
// separator.
//
// We use a common path grammar for all the platforms on which we install
// content. The idea is that a manifest should describe the same directory
// tree regardless of the platform on which it is interpreted.
//
// Each segment is limited to 255 printable ASCII characters and must be a
// valid name according to our restrictions on Windows file names. The
// entire path is limited to 4096 characters.
//
// The first segment cannot be .xi or players (in any case). We reserve
// these parts of the installation for files that have a lifetime independent
// of the content served by the CDN.
//
// A trailing / is significant in this grammar. It tells us that the path
// names a directory explicitly. Currently only a removal can name a
// directory in this way.
//
// One reason for restricting the names to ASCII is that we need to be able
// to compare them ignoring case. With Unicode names we would need to take
// into account the rules that a particular file system uses to establish
// the identity of a name. There is a further complication with strings
// containing malformed UTF-16: two such strings can end up being written
// by Node under the same file name.
//
// With ASCII we can at least establish the consistency of the directory
// tree described by the manifests without knowing anything about the file
// system on which it will be created.
//
// Note that this still leaves the possibility of two different paths
// referring to the same file on disk (via a short name on Windows, for
// example). The operation accessing the installation will have to account
// for this.
//
export type file_path      = string & {readonly brand: "file_path"};
export type directory_path = string & {readonly brand: "directory_path"};
export type removal_path   = file_path | directory_path;
export type link_target    = string & {readonly brand: "link_target"};

export interface content_index
{
  readonly components: readonly component_name[];
}

// A file as it should appear in the installation.
//
// The size is that of the uncompressed contents, in bytes. Together with
// the digest it describes the object that we expect to obtain from the CDN.
//
// Note that whether the file is executable is a property of the installed
// file. Several files can refer to the same object and have different
// executable flags.
//
export interface manifest_file
{
  readonly path:       file_path;
  readonly size:       number;
  readonly sha256:     sha256_digest;
  readonly executable: boolean;
}

// A symbolic link within the installation.
//
// The path is relative to the installation root. The target is the value
// to be stored in the link itself and, if relative, is interpreted
// relative to the directory containing the link.
//
export interface manifest_link
{
  readonly path:   file_path;
  readonly target: link_target;
}

// A move of a file within the installation.
//
// Both paths are relative to the same installation root. The source may
// belong to a previous build since we may have to rearrange some of the
// existing installation as part of updating it to this build.
//
export interface manifest_move
{
  readonly from: file_path;
  readonly to:   file_path;
}

// The description of a component at a particular build.
//
// Note that the presence of a move in the manifest doesn't mean that we
// will necessarily have anything to move when installing this build. The
// source may belong to a build that was installed some time ago and a
// subsequent update may already have moved it. We can have a similar
// situation with a removal.
//
// We preserve these instructions in the decoded manifest. It is during
// resolution, with knowledge of the installation we are coming from, that
// we establish which of them apply.
//
export interface manifest
{
  readonly component:  component_name;
  readonly version:    string;
  readonly created_ms: number;
  readonly commit:     string | null;
  readonly files:      readonly manifest_file[];
  readonly links:      readonly manifest_link[];
  readonly moves:      readonly manifest_move[];
  readonly removes:    readonly removal_path[];
}

// An occurrence of a build in the history of a channel.
//
// Note that this describes an event in the lifetime of a channel. The same
// build can occur in another entry with a different version and date. Its
// commit, if recorded, belongs to the build and should stay the same.
//
export interface history_entry
{
  readonly build:   build_id;
  readonly version: string;
  readonly date_ms: number;
  readonly commit:  string | null;
}

// The events of a channel moving to a build in the order they happened,
// with the last entry describing where the channel is currently at.
//
// We take the order of the entries as authoritative. The publisher's clock
// may have been corrected between two promotions, in which case the date
// of a later entry can precede that of an earlier one.
//
// Note that a build can appear several times in the history. For example,
// we can promote a build, promote another build, and then discover that we
// need to go back to the first one. We can promote the same build twice in
// succession if we wish to assign another version to it.
//
// A history is always non-empty since a channel for which we have a
// history must have been at some build at least once.
//
export interface history
{
  readonly component: component_name;
  readonly channel:   channel;
  readonly entries:   readonly [history_entry, ...history_entry[]];
}

// The format of the documents that we know how to interpret.
//
const format        = 1;
const linked_format = 2;

// The limits of the format.
//
// JavaScript measures the length of a string in UTF-16 code units. For
// component names, build ids, and content paths this is the same as the
// number of ASCII characters since their respective grammars only allow
// ASCII. For the labels we simply use the length as reported by JavaScript.
//
const max_component_length = 128;
const max_build_length     = 128;
const max_label_length     = 256;
const max_segment_length   = 255;
const max_path_length      = 4096;

// The names reserved for devices on Windows.
//
// Note that these names retain their special meaning when followed by an
// extension. For example, attempting to access a file called NUL.txt need
// not result in an access to a regular file called NUL.txt.
//
// We disallow such names on all platforms so that we can interpret a
// manifest independently of the platform on which it is being decoded.
//
// Windows recognizes COM and LPT followed by certain superscript digits as
// device names too. These are already taken care of by the restriction to
// ASCII in valid_segment().
//
const devices: ReadonlySet<string> = new Set ([
  "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
]);

// The names in the root of the installation that are outside the scope of
// content management.
//
// The files under .xi are used by the installer itself. The files under
// players belong to the game and its user. Neither directory should be
// named by a content path, including when the path names the directory
// itself (see valid_path()).
//
const reserved: ReadonlySet<string> = new Set ([".xi", "players"]);

// Return the component name if the value is one and null otherwise.
//
export function
try_parse_component (v: unknown): component_name | null
{
  // Since we use the name as a segment of a CDN path, we require the value
  // to have the spelling that the publisher would have used for it. In
  // particular, an uppercase letter in the name is an error. Converting
  // such a name to lowercase here could have us access a component other
  // than the one described by the document.
  //
  if (typeof v !== "string" ||
      v.length > max_component_length ||
      !/^[a-z0-9]+(-[a-z0-9]+)*$/.test (v))
    return null;

  // At this point we have established everything that the brand stands
  // for. The question of whether a component with this name exists is
  // left to the code that obtains its documents from the CDN.
  //
  return v as component_name;
}

export function
try_parse_build (v: unknown): build_id | null
{
  // We allow a little more latitude in the spelling of a build id since
  // the components may use different schemes to identify their builds.
  // We do require it to start with an alphanumeric character, which,
  // among other things, rules out the special path segments . and ...
  //
  // Note that we preserve the case of the id. It identifies a particular
  // build on the CDN and we need to use it verbatim when constructing the
  // path of that build's manifest.
  //
  if (typeof v !== "string" ||
      v.length > max_build_length ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test (v))
    return null;

  return v as build_id;
}

export function
try_parse_digest (v: unknown): sha256_digest | null
{
  // We will use these strings as keys when establishing which files refer
  // to the same object. Having a single spelling for a digest means that
  // ordinary string equality is sufficient for this purpose.
  //
  // This is only a check of the spelling of the digest. We establish that
  // the object has this digest when we obtain its contents.
  //
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test (v))
    return null;

  return v as sha256_digest;
}

// Return the time as Unix epoch milliseconds if the value is in the exact
// form written by the publisher (2026-12-08T16:20:37.613Z, for example).
// Return null if it is invalid.
//
function
try_parse_time (v: unknown): number | null
{
  // Date.parse() accepts quite a few representations of a date that we
  // have no reason to encounter in these documents. We require the
  // representation produced by the publisher, including the millisecond
  // part and the UTC suffix.
  //
  // Note that matching the expression only establishes the arrangement of
  // the characters. We can still have a date that doesn't exist.
  //
  if (typeof v !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test (v))
    return null;

  const ms = Date.parse (v);

  // There is a further complication with Date.parse(): it can make sense
  // of a date by carrying an out-of-range day into the following month.
  // For example, parsing February 30th can give us a perfectly usable
  // time in March.
  //
  // We can detect such cases by converting the result back to the form
  // in which we expected to receive it. If the parser had to make any
  // adjustments to the date, we will get a different string back.
  //
  // Check for NaN first since converting an invalid Date to its ISO
  // representation would throw.
  //
  if (Number.isNaN (ms) || new Date (ms).toISOString () !== v)
    return null;

  return ms;
}

// Return the label if the value is a valid one and null otherwise.
//
// We treat the version and commit fields as labels. Different components
// may have different conventions for assigning versions and identifying
// the source from which their builds were produced.
//
function
try_parse_label (v: unknown): string | null
{
  // All we need to establish here is that we have a non-empty string of a
  // reasonable length. In particular, there is no requirement for a version
  // to be something that we can parse as a semantic version.
  //
  // We preserve the label as supplied by the publisher.
  //
  const s = try_text (v);
  return s !== null && s.length <= max_label_length ? s : null;
}

// Decode an optional label.
//
// There are three possible outcomes here since the absence of the field
// is a perfectly valid situation. We use null to represent the absence
// in the decoded document and undefined to indicate that we were unable
// to decode a field that was present.
//
function
try_parse_optional_label (o: Readonly<Record<string, unknown>>,
                          field: string): string | null | undefined
{
  // Check whether the object has the field before attempting to decode
  // its value. In particular, a field whose value is null is different
  // from an absent field according to the wire format.
  //
  // The decoded representation uses null for the latter since it is
  // convenient for the users of the document to always have the property
  // available.
  //
  if (!Object.hasOwn (o, field))
    return null;

  // At this point the publisher has supplied a value for the field and
  // we expect it to be a valid label. Translate the failure indication
  // from try_parse_label() so that the caller can distinguish this case
  // from the valid absence of a label.
  //
  return try_parse_label (o[field]) ?? undefined;
}

function
try_parse_size (v: unknown): number | null
{
  // We will be doing arithmetic with the sizes decoded here. Among other
  // things, we will use them to establish whether an object we have
  // obtained has the expected number of bytes.
  //
  // As a result we need each individual size to be representable exactly
  // as a JavaScript integer. A number outside the safe integer range can
  // have the same representation as one of its neighbours.
  //
  // Note that zero is a valid size (we may need to install an empty
  // file). The representability of the sum of several sizes will have
  // to be established by the code doing the summation.
  //
  return typeof v === "number" && Number.isSafeInteger (v) && v >= 0
    ? v
    : null;
}

// Decode every element of the array with f, returning the resulting array
// if all its elements could be decoded and null otherwise.
//
export function
try_parse_array<value> (v: unknown,
                        f: (v: unknown) => value | null): value[] | null
{
  // The format calls for an array here. Objects with numeric property
  // names aren't a representation of an array in this format.
  //
  if (!Array.isArray (v))
    return null;

  const r: value[] = [];

  // Decode the elements in the order in which they occur in the document.
  // For some of the arrays we decode (the history entries, for example)
  // this order is part of the information conveyed by the document.
  //
  // A failure to decode any one element makes the entire array invalid.
  // Consider what would happen if we were to skip a file that we couldn't
  // decode: the resulting manifest would appear to describe a complete
  // installation and we would have no indication later that a file was
  // missing from it.
  //
  for (const i of v)
  {
    const y = f (i);

    if (y === null)
      return null;

    r.push (y);
  }

  return r;
}

// Return true if the segment is a valid name for a file or directory
// according to the content path grammar (see file_path).
//
function
valid_segment (s: string): boolean
{
  // The segment must name an immediate child of the directory we are
  // currently in. An empty segment is indicative of an extra separator
  // somewhere in the path. The special segments . and .. would give the
  // path a meaning that depends on its interpretation as a file system
  // path.
  //
  // In particular, every segment of a valid content path contributes one
  // level to the directory tree it describes.
  //
  if (s === "" || s === "." || s === ".." || s.length > max_segment_length)
    return false;

  // Restrict the name to printable ASCII (see the rationale in file_path).
  // From this set we exclude the characters which have a special meaning
  // in Windows file names.
  //
  // Note that allowing a backslash here would be particularly problematic
  // since we would consider it part of a single segment. On Windows it
  // would introduce another directory level when we came to use the path.
  // A colon could give us access to an alternate data stream of a file.
  //
  // The forward slash is taken care of by the caller which passes us the
  // individual segments after splitting the path.
  //
  if (!/^[\x20-\x7e]+$/.test (s) || /[\\:*?"<>|]/.test (s))
    return false;

  // There are names that Windows will accept when asked to create a file
  // but whose spelling on disk can differ from the spelling supplied to
  // the operation. Leading spaces and trailing spaces or periods are
  // problematic in this respect.
  //
  // For example, we could have foo and foo. in a manifest and the collision
  // checks below would consider them different names. We want the grammar
  // to rule out this situation before we get to those checks.
  //
  if (s.startsWith (" ") || s.endsWith (" ") || s.endsWith ("."))
    return false;

  // There is a little more to recognizing a reserved device name on
  // Windows than comparing the entire segment against the device names.
  // In particular, appending an extension to a device name doesn't make
  // it an ordinary file name.
  //
  // So look at the part preceding the first period and strip any spaces
  // at the end of this part. This takes care of such names as CON.txt
  // and CON .txt.
  //
  // Note that we only use this derived spelling to recognize a device
  // name. The spelling of the actual segment remains unchanged.
  //
  const p = s.indexOf (".");
  const n = (p === -1 ? s : s.slice (0, p)).replace (/ +$/, "");

  return !devices.has (n.toUpperCase ());
}

// Return true if the path conforms to the common grammar of file and
// directory paths.
//
// Whether the path can explicitly name a directory (with a trailing /)
// is left to the caller.
//
function
valid_path (p: string): boolean
{
  // Bound the length before we start allocating anything for the
  // individual segments.
  //
  // Apart from the practical limits of the file systems, a path is going
  // to give rise to an entry for each of its directories in some of the
  // checks below. It seems reasonable to put a limit on how much of such
  // work a single path can cause.
  //
  // Note that this limit applies to the relative content path. We know
  // nothing here about how long the path of the installation itself is.
  //
  if (p.length > max_path_length)
    return false;

  // A single trailing separator is part of the representation of a
  // directory path. Remove it for the purpose of examining the segments
  // so that we don't end up treating it as an empty final segment.
  //
  // Any other empty segment is still an error. In particular, a leading
  // separator (an absolute path) will give us an empty first segment.
  // Removing only one trailing separator takes care of a path ending in
  // several separators too.
  //
  const s = p.endsWith ("/") ? p.slice (0, -1) : p;

  if (!s.split ("/").every (valid_segment))
    return false;

  // We have established that this is a relative path consisting of valid
  // segments. We now need to establish that the part of the installation
  // it names is managed as content.
  //
  // It is sufficient to examine the first segment since the restriction
  // applies to the entire directory rooted at a reserved name. Note that
  // the path consisting of just this name must be refused as well (we
  // could otherwise end up with a removal of the reserved directory).
  //
  // We compare ignoring case so that this restriction has the same meaning
  // regardless of the file system on which the path will be used.
  //
  const i = s.indexOf ("/");

  return !reserved.has ((i === -1 ? s : s.slice (0, i)).toLowerCase ());
}

export function
try_parse_file_path (v: unknown): file_path | null
{
  // The common path grammar allows for a trailing separator. In this
  // particular context we are expecting the path of a file and can
  // establish this property from the spelling supplied by the publisher.
  //
  // Note that we preserve the trailing separator in a directory path when
  // decoding one elsewhere. The two sorts of paths must remain
  // distinguishable at runtime since their brands only exist at the type
  // level.
  //
  if (typeof v !== "string" || v.endsWith ("/") || !valid_path (v))
    return null;

  return v as file_path;
}

// Return the path of a removal if it is valid.
//
// A removal can name an entire directory, which is indicated by the
// trailing / in its representation.
//
export function
try_parse_removal (v: unknown): removal_path | null
{
  // Both sorts of paths are admissible here so all we need to establish
  // initially is that the value conforms to their common grammar.
  //
  if (typeof v !== "string" || !valid_path (v))
    return null;

  // Preserve the spelling, including the trailing separator in the case
  // of a directory. We will use this property of the string later to
  // establish what sort of removal the publisher intended.
  //
  return v.endsWith ("/") ? v as directory_path : v as file_path;
}

// Try to interpret the value as a relative symbolic link target.
//
// Unlike an ordinary file path within the installation, a link target
// may contain ".." components since it is interpreted relative to the
// directory containing the link.
//
// Whether such a target stays within the installation depends on where
// the link itself is located (see resolve_link() below).
//
export function
try_parse_link_target (v: unknown): link_target | null
{
  // We make much the same restrictions on the individual path components
  // as we do for ordinary file paths, with the exception of the parent
  // directory component.
  //
  // Note that at this point we don't know where the link is going to
  // reside within the installation. All we can establish here is that
  // the target has a representation suitable for subsequent resolution.
  //
  if (typeof v !== "string" ||
      v.length > max_path_length ||
      v.startsWith ("/") ||
      v.endsWith ("/") ||
      !v.split ("/").every ((s) => s === ".." || valid_segment (s)))
    return null;

  return v as link_target;
}

// Resolve a symbolic link target relative to its location in the
// installation. Return null if the resulting path cannot be represented
// as a file path within the installation.
//
export function
resolve_link (p: file_path, t: link_target): file_path | null
{
  // Start with the directory containing the link. Since p identifies
  // the link itself, we have to discard its last component before we can
  // start interpreting the components of the target.
  //
  const r = p.split ("/");
  r.pop ();

  // Resolve the target one component at a time. An ordinary component
  // takes us further into the directory hierarchy and a ".." component
  // takes us back up one level.
  //
  // If we have no components left, we are at the installation root.
  // Encountering another ".." at this point would take us outside the
  // installation, which is something we don't permit.
  //
  for (const s of t.split ("/"))
  {
    if (s !== "..")
      r.push (s);
    else if (r.pop () === undefined)
      return null;
  }

  // We now have a path relative to the installation root with all the
  // parent directory components accounted for.
  //
  // Note that the resulting path isn't necessarily a valid file_path.
  // For example, combining the link's directory with its target may
  // have produced a path exceeding the maximum permitted length.
  //
  // This is purely a lexical resolution. We don't look at the actual
  // file system and, in particular, don't account for symbolic links
  // that may themselves occur along the resulting path.
  //
  return try_parse_file_path (r.join ("/"));
}

export function
is_directory_path (p: removal_path): p is directory_path
{
  // Note that the trailing separator is sufficient to establish the type
  // of the path here since the grammar has already been established by
  // try_parse_removal().
  //
  // This is entirely a property of the content path. Whether there is
  // currently a directory at this location on disk is a separate question.
  //
  return p.endsWith ("/");
}

// A directory tree as described by a collection of content paths.
//
// The property we are interested in here is whether a collection of
// paths describes the same tree on a file system that ignores ASCII case
// and on one that distinguishes case.
//
// Consider main/a and Main/b. The file names themselves are different
// enough that comparing their full paths ignoring case wouldn't reveal
// a collision. We would nevertheless end up with a different directory
// tree depending on where we installed them.
//
// So we keep the spelling of each individual segment, with the segment's
// lowercase spelling as the key under which we find it in its parent.
// This way, when we encounter another path through the same directory,
// we can establish that its spelling agrees with the one we have.
//
// Note that we keep only the individual segments of the paths. If we
// were to keep the complete path of every directory, then for a path of
// sufficient depth we would end up storing the same initial segments a
// fair number of times. The amount of memory required for such a path
// would grow quadratically with its length.
//
// There is a distinction between directories that are named explicitly
// and the directories that we know must exist by virtue of the paths
// under them.
//
// For example, when adding main/a/b we know that main and main/a must be
// directories. Neither was named explicitly by this path. When adding a
// removal of main/a/ we can establish that it describes the directory
// we already know about and record that we have now seen it named
// explicitly.
//
// A file is always named explicitly and constitutes the end of a path
// through the tree.
//
type path_kind = "implicit_directory" | "directory" | "file";

interface path_node
{
  readonly spelling: string;
  readonly children: Map<string, path_node>;

  kind: path_kind;
}

function
make_tree (): path_node
{
  // The root is implicit since it represents the installation itself.
  // There is no valid content path that names the root explicitly.
  //
  // Its spelling is immaterial since there is no segment corresponding
  // to it in any of the paths we insert.
  //
  return {spelling: "", children: new Map (), kind: "implicit_directory"};
}

// Add the path to the tree if it agrees with the paths we have added so
// far. Return false if the path cannot be accommodated in the tree.
//
// Note that upon failure some of the nodes of the path may already have
// been added to the tree. This is fine for the uses below since a failure
// invalidates the entire collection of paths and we discard the tree.
//
function
insert (tree: path_node, p: removal_path): boolean
{
  // Establish what we will need at the end of the path. All the segments
  // preceding it will have to describe directories. The final segment
  // can describe a directory explicitly if this is a directory path.
  //
  // Strip the trailing separator in this case since it doesn't correspond
  // to a node in the tree.
  //
  const leaf: path_kind = p.endsWith ("/") ? "directory" : "file";
  const ss = (leaf === "directory" ? p.slice (0, -1) : p).split ("/");

  let n = tree;

  // Walk the path starting from the root. At each iteration n is the
  // directory under which we expect to find the current segment. If
  // everything goes well we will advance it to the node corresponding
  // to this segment before proceeding to the next one.
  //
  for (const [i, s] of ss.entries ())
  {
    const last = i === ss.length - 1;

    // Look up the segment by the spelling under which a case-insensitive
    // file system would identify it. We keep the actual spelling in the
    // node itself for comparison once we have found it.
    //
    const k = s.toLowerCase ();

    let c = n.children.get (k);

    if (c === undefined)
    {
      // This is the first time we have encountered a segment with this
      // name under the current directory. As far as the paths we have
      // seen are concerned, we can establish its spelling now.
      //
      // If we still have some segments to go through, then the only thing
      // we know about this node is that it has to be a directory. We may
      // encounter a path that names it explicitly later.
      //
      // If this is the last segment, then the path itself establishes
      // what sort of node we need.
      //
      c = {spelling: s,
           children: new Map (),
           kind:     last ? leaf : "implicit_directory"};

      n.children.set (k, c);
    }
    else
    {
      // We already have a node with this name under the current directory.
      // Its spelling must agree with the spelling in the path we are
      // inserting.
      //
      // Note that this catches differences in the spelling of a directory
      // regardless of whether the rest of the paths have anything in
      // common. For example, after inserting main/a we would bail out
      // here when inserting Main/b.
      //
      // If the existing node is a file, then there is nothing more we
      // can do with it. We cannot descend through it and naming it again
      // at the end of the path would either duplicate the file or require
      // it to be a directory.
      //
      if (c.spelling !== s || c.kind === "file")
        return false;

      // At this point we have a directory whose spelling agrees with
      // what is in the path. We can use it to get to the next segment
      // regardless of whether it has already been named explicitly.
      //
      // There is a little more work to do if this is the last segment.
      // We must establish whether it is possible for the path itself to
      // name this directory.
      //
      if (last)
      {
        // Consider the situation where we have already inserted main/a
        // and are now inserting main. We know from the first path that
        // main has to be a directory, so we cannot accommodate a file
        // at this location.
        //
        // A directory path can name the location provided we have only
        // encountered it implicitly so far. If we have already seen an
        // explicit directory here, then this path would duplicate it.
        //
        if (leaf === "file" || c.kind === "directory")
          return false;

        // Record that the directory has now been named explicitly. This
        // doesn't affect the paths under it. In particular, it is still
        // possible to add another path through this directory.
        //
        c.kind = "directory";
      }
    }

    n = c;
  }

  return true;
}

// Return true if the file paths cannot be accommodated in a single
// consistent directory tree under the content path grammar.
//
// A few examples of paths that collide:
//
//   foo     FOO
//   foo     foo/bar
//   Main/a  main/b
//
// In the first case the two paths identify the same file on a file system
// that ignores case. In the second case the same location would have to
// accommodate a file and a directory. In the third case the paths give
// rise to a different number of directories depending on whether the
// file system distinguishes case.
//
// We require the collection of paths to describe the same directory tree
// on either kind of file system.
//
export function
collides (paths: readonly file_path[]): boolean
{
  // Use a single tree for the entire collection of paths so that each
  // insertion is checked against the part of the tree established by
  // the preceding insertions.
  //
  // Note that insert() returns true on success. We are interested in
  // whether there was a collision, so negate the result of establishing
  // that all the paths could be inserted.
  //
  const tree = make_tree ();
  return !paths.every ((p) => insert (tree, p));
}

// Return true if the paths agree on the spelling of the directories they
// describe.
//
// This is useful when examining paths that don't necessarily describe the
// files present in an installation at a particular point in time. For
// example, when examining the instructions of several manifests we may
// encounter a removal of a file at a location at which a later manifest
// needs to create a directory.
//
// Using collides() for such a collection would have us require a property
// that the paths needn't have. We only need to establish here that the
// directories which the paths have in common are spelled consistently.
//
export function
spells_alike (paths: readonly removal_path[]): boolean
{
  // We only have directories in this tree. There is no notion of a
  // directory being named explicitly since encountering the same
  // directory several times is precisely the situation in which we
  // need to compare its spelling.
  //
  interface node
  {
    readonly spelling: string;
    readonly children: Map<string, node>;
  }

  const root: node = {spelling: "", children: new Map ()};

  for (const p of paths)
  {
    // There is a convenient property of the representation of directory
    // paths that we can make use of here.
    //
    // Splitting a file path gives us the names of the directories it is
    // under, followed by the name of the file itself. Splitting a
    // directory path gives us the names of all its directories, followed
    // by an empty string on account of the trailing separator.
    //
    // In either case dropping the last element leaves us with exactly
    // the directories whose spelling we need to check.
    //
    // Note that for a file in the root of the installation this leaves us
    // with an empty array, which is fine since the path tells us nothing
    // about the spelling of a directory.
    //
    const ss = p.split ("/");
    ss.pop ();

    let n = root;

    for (const s of ss)
    {
      // As in insert(), find the directory by its lowercase spelling
      // and compare the actual spelling once we have found it. The
      // comparison must take place under the directory we have reached
      // so far since directories with the same name under different
      // parents have independent spellings.
      //
      const k = s.toLowerCase ();
      let c   = n.children.get (k);

      if (c === undefined)
      {
        // This is the first path that tells us something about the
        // spelling of this directory. Keep the spelling so that we can
        // compare it with any subsequent paths through the directory.
        //
        c = {spelling: s, children: new Map ()};
        n.children.set (k, c);
      }
      else if (c.spelling !== s)
        return false;

      // The two paths agree on the spelling of this directory. Continue
      // the comparison in the context of this directory's children.
      //
      n = c;
    }
  }

  return true;
}

// Return the directory part of the file path, including the trailing /.
// For a file in the root of the installation return an empty string.
//
function
directory_of (p: file_path): string
{
  // There is no need to involve the platform's path functions here.
  // The content path grammar already establishes which character
  // separates the directories and that the last segment names a file.
  //
  // Note that lastIndexOf() returns -1 if there is no separator. Adding
  // one in this case gives us the desired end position for a file in
  // the root.
  //
  return p.slice (0, p.lastIndexOf ("/") + 1);
}

// Return true if the files referring to the same object agree on what we
// expect the size of that object to be.
//
// A manifest can refer to an object several times since several files in
// an installation can have the same contents.
//
function
valid_objects (fs: readonly manifest_file[]): boolean
{
  // Since the digest identifies the object on the CDN, we can associate
  // the expected size directly with the digest.
  //
  // Note that the digest has already been decoded to its canonical
  // spelling, so the ordinary equality used by Map is sufficient here.
  //
  const sizes = new Map<sha256_digest, number> ();

  for (const f of fs)
  {
    const s = sizes.get (f.sha256);

    // The first occurrence of an object establishes the size against
    // which we check the subsequent occurrences.
    //
    // Note that zero is a valid size. We use undefined to determine
    // whether we have seen the object before.
    //
    // If two files referring to the same object disagree on its size,
    // then there is no possible object that would satisfy both file
    // descriptions. There is little point in proceeding with such a
    // manifest.
    //
    if (s === undefined)
      sizes.set (f.sha256, f.size);
    else if (s !== f.size)
      return false;
  }

  return true;
}

// Return true if every link in the manifest can be resolved to a file
// or a directory that will be present in the installation.
//
// A link may point to another link, in which case we follow the chain
// until we find something that actually exists. The resolution is done
// entirely in terms of the manifest, assuming its entries describe a
// consistent directory hierarchy.
//
function
valid_links (fs: readonly manifest_file[],
             ls: readonly manifest_link[]): boolean
{
  // The general idea here is to be able to answer the question of what,
  // if anything, will be installed at a particular path. As far as files
  // are concerned, all we really need to know is whether there will be
  // one at that path. For links we will need the target as well since
  // finding a link may only get us part of the way there.
  //
  const files   = new Set<string> (fs.map ((f) => f.path));
  const targets = new Map<string, link_target> (
    ls.map ((l) => [l.path, l.target]));
  const dirs    = new Set<string> ();

  // Things are a little less obvious for directories since we don't
  // actually have directory entries in the manifest. We do know, though,
  // that if we are going to install something at a/b/c, then we will
  // have to create both a and a/b in the process. So from the point of
  // view of resolving a link, a and a/b are just as real as any of the
  // entries in the manifest.
  //
  // Note that the entry at a/b/c could itself be a link. In fact, we
  // could have a directory containing nothing other than links and we
  // would still expect another link pointing to this directory to work.
  //
  for (const p of [...files, ...targets.keys ()])
  {
    const ss = p.split ("/");

    // For a path with n components, each of the first n - 1 prefixes
    // corresponds to a directory that will be present in the installation.
    // The remaining prefix (the complete path) is the entry itself.
    //
    // @@ Should we treat the installation directory itself as a valid
    //    destination? At the moment it is not represented in dirs.
    //
    for (let n = 1; n < ss.length; n++)
      dirs.add (ss.slice (0, n).join ("/"));
  }

  // Now try to make sense of each link in the context of the installation
  // we've pieced together above. In the most common case the target will
  // correspond directly to one of the files (or directories) and there
  // won't be much else for us to do.
  //
  // We may, though, end up at another link whose validity we can't really
  // establish without seeing where it takes us. And so on until we either
  // arrive somewhere definite or establish that we aren't going to.
  //
  // @@ We may end up resolving the same link quite a few times here if
  //    several links refer to it. We could probably remember the result
  //    of each resolution, though for the sort of manifests we expect to
  //    deal with this seems hardly worth the trouble for now.
  //
  return ls.every ((l) =>
  {
    // Keep track of where we've been in the course of resolving this
    // particular link. The distinction is somewhat important here since
    // we may very well have been through one of these links when resolving
    // an earlier entry and there is nothing wrong with that.
    //
    const seen = new Set<string> ();
    let p: file_path = l.path;
    let t: link_target = l.target;

    for (;;)
    {
      // One possibility we have to account for is that we never actually
      // get to a file or a directory. Say a points to b, b points to c,
      // and c points back to a. At each step we find a perfectly good
      // link and, without keeping track of this somewhere, we would keep
      // going around indefinitely.
      //
      // Since the target of a link is fixed for the duration of this
      // function, there is no point in trying to resolve a link that
      // we've already encountered in the current chain. We would simply
      // retrace the same steps that brought us here.
      //
      if (seen.has (p))
        return false;

      seen.add (p);

      // Note that the target is interpreted relative to the directory
      // containing the link we are currently resolving. Say we have
      // bin/foo pointing to ../lib/foo and lib/foo pointing to foo.so.1.
      // By the time we get to the second link, foo.so.1 is relative to
      // lib/ and we expect to find it there.
      //
      // It is for this reason that we keep the path of the current link
      // around along with its target.
      //
      const r = resolve_link (p, t);

      // If we couldn't even arrive at a valid manifest path from the
      // target, then looking for an entry corresponding to it would be
      // pointless (see resolve_link() for what constitutes a valid
      // resolution in this context).
      //
      if (r === null)
        return false;

      // This is where we hope to end up eventually. We've established
      // above that these paths correspond to something that will exist
      // in the installation and for which there is nothing further to
      // resolve.
      //
      if (files.has (r) || dirs.has (r))
        return true;

      // The remaining possibility is that there will be a link at this
      // path. If there isn't one, then as far as the manifest is concerned
      // there simply won't be anything there for the current link to
      // point to.
      //
      // Note that we look up the complete path here. We don't currently
      // account for the possibility of a directory component in this path
      // itself being a link (say, a/b where a is a link to a directory
      // elsewhere in the installation).
      //
      const next = targets.get (r);

      if (next === undefined)
        return false;

      // Pick up where this link leaves us. From here on its location
      // serves as the basis for interpreting the next target. We will
      // check whether we've been through it before at the beginning of
      // the next iteration.
      //
      p = r;
      t = next;
    }
  });
}

// Return true if the moves are independent as far as their content paths
// are concerned.
//
// The idea is that the meaning of a collection of moves should be
// independent of the order in which we perform them. Consider the
// following two moves:
//
//   a -> b
//   b -> c
//
// We would get a different result depending on which of these moves we
// performed first. There is a similar problem with a move to b and a
// move to b/c since the latter needs b to be a directory.
//
// We can establish this property by collecting the paths involved in the
// moves and checking that they can all be accommodated in the same
// directory tree (see collides()).
//
// The special case is a move that changes only the spelling of a file's
// name ignoring case. We take care of this below.
//
// Note that the independence established here is a property of the paths
// in the manifest. On disk we may discover that the source of a move is
// another name for the destination of another move, for example.
//
function
valid_moves (ms: readonly manifest_move[]): boolean
{
  // Collect the paths of all the moves in a single array. We need to
  // examine the entire collection together since a move can be valid in
  // isolation and still interfere with another move in the manifest.
  //
  const ps: file_path[] = [];

  for (const m of ms)
  {
    // A move to the same path doesn't describe a change to the
    // installation. Treat it as an error in the manifest.
    //
    if (m.from === m.to)
      return false;

    // There is one kind of move for which the source and destination
    // are expected to compare equal ignoring case: a change to the case
    // of a file name (main/Foo to main/foo, for example).
    //
    // We need to accommodate such a move since the spelling of the
    // file in a newer build can differ from the spelling used by an
    // earlier build.
    //
    if (m.from.toLowerCase () === m.to.toLowerCase ())
    {
      // A move of a file can only change the spelling of the file's
      // name in this situation. Changing the spelling of one of its
      // parent directories would require an operation on that directory
      // and could affect other files installed under it.
      //
      // So require the directory parts of the paths to agree exactly.
      // In particular, Main/foo to main/Foo is invalid here.
      //
      if (directory_of (m.from) !== directory_of (m.to))
        return false;

      // For the purpose of establishing independence we only need to
      // account for this location once. Adding the two spellings would
      // give rise to the very collision we are trying to accommodate.
      //
      // Use the destination spelling since it is the spelling that
      // this move is supposed to leave in the installation. Another
      // move involving either spelling of this location will still
      // collide with this entry.
      //
      // Note that the actual operation will need to account for a
      // case-only rename on a file system where the two paths can
      // refer to the same directory entry.
      //
      ps.push (m.to);
    }
    else
      ps.push (m.from, m.to);
  }

  // At this point we have reduced the collection of moves to a collection
  // of file paths in which each location that participates in a move is
  // expected to occur exactly once.
  //
  // The directory tree check takes care of the less obvious dependencies
  // between the paths too. For example, we cannot accommodate a move
  // whose destination is a file at a location through which another move
  // needs to access its source.
  //
  return !collides (ps);
}

// Return true if the removals describe a consistent directory tree.
//
// We can have several removals under the same directory, including a
// removal of the directory itself. For example, the following is a
// valid collection of removals:
//
//   main/
//   main/a
//
// Removing the directory can make the removal of the file redundant.
// This is fine since the operation performing the removal considers a
// missing target to have already been removed.
//
// The situation with main and main/a is different. The first path names
// a file and the second requires a directory at this location. Such
// paths cannot be interpreted as part of a consistent tree.
//
function
valid_removes (rs: readonly removal_path[]): boolean
{
  // Use the same tree as for the file collision check, except here we
  // can encounter paths that name directories explicitly.
  //
  // Recall that insert() allows an explicit directory to have children
  // and allows an implicit directory to become explicit. As a result,
  // main/ followed by main/a is valid in either order.
  //
  // Note that the validity of such a collection assumes the removal
  // operation can establish that a target is absent. Finding a file
  // where we expected one of its parent directories to be is a
  // different situation.
  //
  const tree = make_tree ();
  return rs.every ((r) => insert (tree, r));
}

// Return true if the history entries agree on the properties of the
// builds they refer to.
//
// The history may refer to the same build several times. Its commit
// identifies the source from which the build was produced and should
// stay the same throughout the lifetime of the build.
//
function
valid_entries (hs: readonly history_entry[]): boolean
{
  // Associate the commit with the build id. Note that the version
  // recorded in a history entry belongs to the promotion represented
  // by that entry and can change when the same build is promoted again.
  // The date belongs to the promotion too.
  //
  // In particular, we don't attempt to establish that the dates are
  // increasing or that the builds occur only once in the history.
  //
  const commits = new Map<build_id, string | null> ();

  for (const h of hs)
  {
    const c = commits.get (h.build);

    // Note that the absence of a commit is itself a property of the
    // build as far as the history is concerned. If we first encounter
    // an entry without a commit and subsequently encounter an entry
    // for the same build with a commit, then the entries disagree.
    //
    // This is why we distinguish null (we have seen the build and it
    // has no commit) from undefined (we haven't seen the build yet).
    //
    if (c === undefined)
      commits.set (h.build, h.commit);
    else if (c !== h.commit)
      return false;
  }

  return true;
}

function
try_parse_file (v: unknown): manifest_file | null
{
  // Establish the shape of the object before attempting to interpret
  // its fields. In this format the executable field is optional. The
  // remaining fields are required.
  //
  // Note that exact_optional() checks for the presence of the required
  // fields and accounts for all the fields that are actually present
  // in the object.
  //
  const o = try_plain (v);

  if (o === null ||
      !exact_optional (o, ["path", "size", "sha256"], ["executable"]))
    return null;

  // Establish the properties of the individual fields that the users of
  // the decoded file will rely on.
  //
  // At this point we only have one file description so we cannot yet
  // establish whether the path agrees with the paths of the other files
  // in the manifest. Similarly, we cannot establish whether the other
  // references to this object agree with this one's size.
  //
  // We do these checks once we have decoded the complete array of files
  // (see try_parse_manifest()).
  //
  const path   = try_parse_file_path (o["path"]);
  const size   = try_parse_size (o["size"]);
  const sha256 = try_parse_digest (o["sha256"]);

  // The representation of the executable flag in the format is a little
  // unusual. The publisher includes the executable field with the value
  // true for an executable file and omits the field for other files.
  //
  // We normalize this representation to an ordinary boolean so that the
  // code dealing with the file subsequently can rely on the property
  // being present.
  //
  // Note that if the field is present, its value must still be checked.
  // In particular, an explicit false is invalid according to this
  // format, even though we could make sense of it.
  //
  const executable = Object.hasOwn (o, "executable");

  if (path === null ||
      size === null ||
      sha256 === null ||
      (executable && o["executable"] !== true))
    return null;

  return {path, size, sha256, executable};
}

// Try to parse a link entry returning null if its representation is
// invalid. Whether the link itself can be resolved is dealt with once
// we have the rest of the manifest (see valid_links()).
//
function
try_parse_link (v: unknown): manifest_link | null
{
  // Expect a plain object with the path and target members. For now we
  // are fairly restrictive about what we accept here in that we don't
  // allow the object to contain any other members.
  //
  // @@ If at some point we want to extend the manifest format in a way
  //    that allows older implementations to consume it, we may have to
  //    revisit this.
  //
  const o = try_plain (v);

  if (o === null || !exact (o, ["path", "target"]))
    return null;

  // The path of the link is really no different from that of a file as
  // far as its place in the installation is concerned. In fact, from the
  // point of view of the containing directory, it is just another entry
  // that will have to be created there.
  //
  // The target is a bit of a different story. Say we have a link
  // bin/foo pointing to ../lib/foo. The parent directory component in
  // the target is perfectly legitimate here and we cannot apply the
  // same restrictions to it as we do to the path of the link itself.
  //
  const path   = try_parse_file_path (o["path"]);
  const target = try_parse_link_target (o["target"]);

  // Note that having parsed both paths successfully doesn't tell us much
  // about whether we can actually install this link. For example, the
  // target may refer to another link which we haven't parsed yet and
  // whose own target may turn out to be problematic. So let's leave the
  // whole business of resolving links until we have all the manifest
  // entries at our disposal.
  //
  return path !== null && target !== null ? {path, target} : null;
}

function
try_parse_move (v: unknown): manifest_move | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["from", "to"]))
    return null;

  // A move operates on a file, so neither of the paths can have the
  // trailing separator used to identify a directory explicitly.
  //
  // Note that the paths are decoded independently here. We establish
  // whether the move makes sense (including in relation to the other
  // moves) once we have the entire array available to valid_moves().
  //
  const from = try_parse_file_path (o["from"]);
  const to   = try_parse_file_path (o["to"]);

  return from !== null && to !== null ? {from, to} : null;
}

function
try_parse_entry (v: unknown): history_entry | null
{
  const o = try_plain (v);

  if (o === null ||
      !exact_optional (o, ["build", "version", "date"], ["commit"]))
    return null;

  // The build id will allow us to obtain the manifest of the build
  // independently of where the channel happens to be when we come to
  // use the entry.
  //
  // Note that we preserve the version recorded in this entry since it
  // may be the version assigned to the build on promotion. There is
  // no requirement for it to agree with the version in the immutable
  // manifest of the build.
  //
  const build   = try_parse_build (o["build"]);
  const version = try_parse_label (o["version"]);
  const date_ms = try_parse_time (o["date"]);
  const commit  = try_parse_optional_label (o, "commit");

  // Recall that null is a valid result from decoding the optional
  // commit field. It is undefined that indicates the publisher
  // supplied a value for the field that we couldn't decode.
  //
  if (build === null ||
      version === null ||
      date_ms === null ||
      commit === undefined)
    return null;

  return {build, version, date_ms, commit};
}

// Return the content index encoded by the value and null if it is invalid.
//
export function
try_parse_index (v: unknown): content_index | null
{
  // Start by establishing that we know how to interpret the document.
  // The components field has the meaning we expect only in the context
  // of the format we implement here.
  //
  const o = try_plain (v);

  if (o === null ||
      !exact (o, ["format", "components"]) ||
      o["format"] !== format)
    return null;

  const cs = try_parse_array (o["components"], try_parse_component);

  // The index is a description of the components available from the
  // CDN. Each component should occur in it exactly once.
  //
  // Note that there is no need to compare the names ignoring case since
  // they are already required to be lowercase by try_parse_component().
  // We can use a set to establish that all the names are different.
  //
  // An empty index is admissible here. The question of whether the CDN
  // contains the components necessary for an installation is for
  // resolution to answer.
  //
  if (cs === null || new Set (cs).size !== cs.length)
    return null;

  return {components: cs};
}

// Return the manifest encoded by the value and null if it is invalid.
//
// The caller supplies the name of the component whose manifest it expects
// to receive.
//
export function
try_parse_manifest (v: unknown,
                    component: component_name): manifest | null
{
  // Make sure we have a manifest of the format that we know how to
  // interpret before looking at its contents.
  //
  // We expect the manifest to identify the component it describes. Since
  // we already know which component we asked for, we can establish that
  // this is the manifest we expected by comparing the two names.
  //
  // Note that component has already been decoded as a component name.
  // Equality with this value is sufficient to establish the grammar of
  // the name supplied in the document.
  //
  // We do this before decoding any of the arrays since a manifest can
  // contain a fairly large number of files.
  //
  const o = try_plain (v);

  // Before trying to make sense of the rest of the manifest, check that
  // it describes the component we are expecting. A manifest for another
  // component could otherwise be perfectly valid as far as the rest of
  // the parsing logic is concerned.
  //
  if (o === null || o["component"] !== component)
    return null;

  // We currently have two versions of the manifest representation to
  // deal with, the difference of interest here being the presence of
  // the links member.
  //
  // Note that we establish which representation we are dealing with from
  // the format member itself. Say we have a manifest in the format with
  // link support but with the links member missing. We want to diagnose
  // this as an invalid manifest for that format.
  //
  const linked = o["format"] === linked_format;

  // The two representations have pretty much the same set of members,
  // with links being part of the required set for the newer format. In
  // particular, a manifest describing an installation without any links
  // is still expected to have an empty links array in this format.
  //
  // The commit member is optional in either case since the component
  // described by the manifest may not have an associated commit.
  //
  // @@ If the representations start to diverge more substantially, it
  //    will probably make sense to have separate parsing functions for
  //    each format. For now the differences seem small enough to deal
  //    with here.
  //
  if (!(linked || o["format"] === format) ||
      !exact_optional (o,
                       ["format", "component", "version", "created",
                        "files", "moves", "removes",
                        ...(linked ? ["links"] : [])],
                       ["commit"]))
    return null;

  // Decode the metadata of the manifest first. There is little point in
  // spending time examining the paths in a manifest if, for example, we
  // cannot make sense of the time at which it was created.
  //
  // Note that the version is the one supplied by this particular
  // manifest. When decoding the copy served for a channel it may be the
  // version assigned on promotion.
  //
  const version    = try_parse_label (o["version"]);
  const created_ms = try_parse_time (o["created"]);
  const commit     = try_parse_optional_label (o, "commit");

  if (version === null || created_ms === null || commit === undefined)
    return null;

  // Decode the files and, if we are dealing with the format that supports
  // links, the links. For the original format we simply manufacture an
  // empty array here so that from this point on there is very little that
  // needs to know which representation we've parsed.
  //
  const files = try_parse_array (o["files"], try_parse_file);
  const links = linked ? try_parse_array (o["links"], try_parse_link) : [];

  // Note that we expect to see the newer format only in manifests that
  // actually contain links. There is little sense in producing a manifest
  // that requires support for the newer format if everything it describes
  // can be expressed using the original one.
  //
  // Having established that each entry makes sense on its own, we now
  // need to establish that we can make sense of all the entries taken
  // together. Say we have a file at a/b and a link at a/b/c. Both paths
  // are perfectly legitimate in isolation but there is no way we could
  // accommodate both entries in the same directory tree. Much the same
  // problem arises if the paths only differ in case and we happen to be
  // installing on a case-insensitive filesystem.
  //
  // There is a similar consideration with the objects referred to by
  // the files. We may have several files referring to the same object
  // (for example, two copies of the same file installed in different
  // locations). Since all of them will ultimately be materialized from
  // the same object, they had better agree on its size.
  //
  // Finally, now that we know what the directory tree will look like,
  // we can establish whether the links will actually point to something
  // in it. Note that we do this after checking for path collisions since
  // otherwise we could end up resolving a link to a directory whose path
  // is occupied by a file.
  //
  // All of this is done in the context of a single manifest. We could
  // still end up with two perfectly valid manifests that, taken together,
  // describe an installation we cannot materialize. We will have to deal
  // with that once we know which manifests make up the installation.
  //
  if (files === null ||
      links === null ||
      (linked && links.length === 0) ||
      collides ([...files, ...links].map ((e) => e.path)) ||
      !valid_objects (files) ||
      !valid_links (files, links))
    return null;

  // Decode the moves and establish their independence.
  //
  // Note that we can have a perfectly valid collection of file paths
  // describing moves whose meaning depends on the order in which we
  // perform them. We need to rule this out before making the moves
  // available to the rest of the implementation.
  //
  const moves = try_parse_array (o["moves"], try_parse_move);

  if (moves === null || !valid_moves (moves))
    return null;

  // Decode the removals. Here we permit a path to name a directory
  // explicitly and we need to take this into account when establishing
  // that the paths agree with each other.
  //
  // Note that a directory removal can cover another removal in the
  // same manifest (see valid_removes()).
  //
  const removes = try_parse_array (o["removes"], try_parse_removal);

  if (removes === null || !valid_removes (removes))
    return null;

  // At this point we have established the validity of each collection
  // of instructions in the context of that collection.
  //
  // Note that there is no requirement here for the paths of the files,
  // the moves, and the removals to be mutually exclusive. A manifest
  // may legitimately describe the removal of a file and the installation
  // of another file at the same location. The applicability of these
  // instructions depends on the installation we are coming from.
  //
  // We preserve the instructions in the form in which they were
  // decoded and leave establishing a coherent installation to resolution.
  //
  return {component, version, created_ms, commit, files, links, moves,
          removes};
}

// Return the history encoded by the value and null if it is invalid.
//
// The caller supplies the component and channel whose history it expects
// to receive.
//
export function
try_parse_history (v: unknown,
                   component: component_name,
                   channel: channel): history | null
{
  // As with a manifest, establish the format of the document and that
  // it describes what we asked for before examining its contents.
  //
  // In this case the identity of the document includes the channel
  // since each channel has an independent history. A valid history
  // for another channel is of no use to the caller trying to establish
  // where this channel has been.
  //
  // Note that equality with the supplied component and channel values
  // establishes the validity of the corresponding fields in the document.
  //
  const o = try_plain (v);

  if (o === null ||
      !exact (o, ["format", "component", "channel", "releases"]) ||
      o["format"] !== format ||
      o["component"] !== component ||
      o["channel"] !== channel)
    return null;

  // Decode the entries in their original order. The order is part of
  // the history since the last entry describes where the channel is
  // currently at.
  //
  // We may have several entries for the same build and we need to
  // establish that they agree on the commit of that build. There is
  // no requirement for the entries to agree on their versions or for
  // their dates to be increasing.
  //
  // In particular, sorting the entries by date could have us interpret
  // the wrong entry as the current one if the publisher's clock had
  // been corrected at some point.
  //
  const hs = try_parse_array (o["releases"], try_parse_entry);

  if (hs === null || !valid_entries (hs))
    return null;

  // A channel for which we have a history must have been at some build
  // at least once. We express this property in the type of the decoded
  // history using a non-empty tuple so that its users can rely on there
  // being an entry without having to account for an empty history at
  // every place where they use one.
  //
  // Destructuring the array allows us to establish the presence of the
  // first entry in a way that TypeScript can account for when
  // constructing the tuple.
  //
  // Note that this entails copying the array. For now this seems
  // preferable to asserting the non-empty tuple type.
  //
  // @@ If histories ever get sufficiently large for this to be of
  //    concern, perhaps we should have a version of try_parse_array()
  //    that establishes the non-empty array property as part of decoding.
  //
  const [first, ...rest] = hs;

  return first !== undefined
    ? {component, channel, entries: [first, ...rest]}
    : null;
}
