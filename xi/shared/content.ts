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
// Each component has a manifest for every published build. The manifest
// served for a channel is a copy of the manifest of the build currently
// selected by that channel, and the channel's history records the builds it
// has been at. The index lists the components available from the CDN.
//
// Note that the version in a build's manifest is the one assigned when the
// build was published. A promotion can assign another version (its tag) to
// the same build: the publisher then puts that version in the channel's
// copy of the manifest and in the history entry, leaving the build's own
// manifest alone.
//
// Decoding a document establishes that it conforms to the format and
// nothing more. In particular, whether the documents we select describe a
// coherent installation is for resolution to establish, and whether we can
// change anything on disk is for the operation that installs them.
//
// Note that a path decoded here is only known to conform to the grammar of
// a content path. We don't know what is on disk at this point: a directory
// in such a path may turn out to be a symbolic link when we come to use it.
// It is the responsibility of the operation accessing the installation to
// establish that the access stays within the installation and doesn't
// affect any of the files we are supposed to preserve.
//
// The values come from JSON.parse() (see decode.ts), which keeps the last of
// two fields with the same name. We only support format 1 and refuse
// anything else, since a document of a newer format may mean something we
// don't know about.
//

// A component's name, and a build of a component. Both become segments of
// the paths we fetch from the CDN, which is why their grammar is narrow:
// words of lowercase letters and digits joined by single hyphens for a
// component (which is what the publisher requires), and letters, digits, .,
// _ and - starting with a letter or a digit for a build. Both are at most
// 128 characters long.
//
export type component_name = string & {readonly brand: "component_name"};
export type build_id       = string & {readonly brand: "build_id"};

// A SHA-256 digest in lowercase hexadecimal, which names a file's object on
// the CDN.
//
export type sha256_digest = string & {readonly brand: "sha256_digest"};

// A path relative to the installation's root, using / as the separator, at
// most 4096 characters long. Each segment consists of printable ASCII
// characters, is at most 255 characters long, and is a valid name according
// to our restrictions on Windows file names. The first segment cannot be .xi
// or players, regardless of case, since neither of these directories is
// managed as content. A trailing / identifies a directory path, which only
// a removal can have.
//
// We restrict the names to ASCII so that comparing them ignoring case
// doesn't involve the rules for comparing Unicode strings, which differ
// between file systems (normalization, Unicode case, and malformed UTF-16,
// which Node can write as the same file name).
//
// Note that this only deals with the names in the manifest. When accessing
// the installation we may find that two different names refer to the same
// file (for example, via a short name on Windows). This is something the
// operation accessing the installation will have to account for.
//
export type file_path      = string & {readonly brand: "file_path"};
export type directory_path = string & {readonly brand: "directory_path"};
export type removal_path   = file_path | directory_path;

export interface content_index
{
  readonly components: readonly component_name[];
}

// A file of a build, with its size in bytes.
//
export interface manifest_file
{
  readonly path:       file_path;
  readonly size:       number;
  readonly sha256:     sha256_digest;
  readonly executable: boolean;
}

export interface manifest_move
{
  readonly from: file_path;
  readonly to:   file_path;
}

// Note that at this point we haven't established which of the moves and
// removes apply to the installation. For example, the source of a move may
// belong to a build that was installed some time ago, and may since have
// been removed by another update. We establish what needs to be done when
// resolving the installation, before attempting to make any changes to it.
//
export interface manifest
{
  readonly component:  component_name;
  readonly version:    string;
  readonly created_ms: number;
  readonly commit:     string | null;
  readonly files:      readonly manifest_file[];
  readonly moves:      readonly manifest_move[];
  readonly removes:    readonly removal_path[];
}

export interface history_entry
{
  readonly build:   build_id;
  readonly version: string;
  readonly date_ms: number;
  readonly commit:  string | null;
}

// The events of a channel moving to a build, in the order they happened,
// the last one being the channel's current build. There is always at least
// one.
//
// The order is authoritative and the dates are informational: a publisher's
// clock can be corrected, so they can go backwards. A build can appear more
// than once, when the channel went back to it, and also one entry after the
// other, when it was promoted again under another version.
//
export interface history
{
  readonly component: component_name;
  readonly channel:   channel;
  readonly entries:   readonly [history_entry, ...history_entry[]];
}

// The only format we support.
//
const format = 1;

// The limits of the format, in UTF-16 code units (which, for the names and
// the paths, are the ASCII characters their grammar allows).
//
const max_component_length = 128;
const max_build_length     = 128;
const max_label_length     = 256;
const max_segment_length   = 255;
const max_path_length      = 4096;

// Windows refuses these names for a file, in any case, also followed by
// spaces and by an extension. We refuse them everywhere so that a build
// installs the same files on every platform. (Windows also takes COM and LPT
// followed by a superscript digit, which the ASCII rule refuses already.)
//
const devices: ReadonlySet<string> = new Set ([
  "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
]);

// The top-level directories that are never content: Xi's own state and the
// players' files.
//
const reserved: ReadonlySet<string> = new Set ([".xi", "players"]);

// Return the component name if the value is one, and null otherwise.
//
export function
try_parse_component (v: unknown): component_name | null
{
  if (typeof v !== "string" ||
      v.length > max_component_length ||
      !/^[a-z0-9]+(-[a-z0-9]+)*$/.test (v))
    return null;

  // Matching the grammar is what the brand stands for (see component_name).
  //
  return v as component_name;
}

export function
try_parse_build (v: unknown): build_id | null
{
  if (typeof v !== "string" ||
      v.length > max_build_length ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test (v))
    return null;

  // As above (see build_id).
  //
  return v as build_id;
}

export function
try_parse_digest (v: unknown): sha256_digest | null
{
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test (v))
    return null;

  // As above (see sha256_digest).
  //
  return v as sha256_digest;
}

// Return the time as Unix epoch milliseconds if the value is one in the
// exact form the publisher writes (2026-12-08T16:20:37.613Z), and null
// otherwise.
//
// Date.parse() alone accepts more forms than this, and it rolls a date that
// doesn't exist (February 30th) over into the next month. So we match the
// form first and then check that the time converts back to the same string.
//
function
try_parse_time (v: unknown): number | null
{
  if (typeof v !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test (v))
    return null;

  const ms = Date.parse (v);

  if (Number.isNaN (ms) || new Date (ms).toISOString () !== v)
    return null;

  return ms;
}

// Return the value if it is a label, which is what the version and commit
// fields are: a non-empty string of at most max_label_length code units. We
// don't interpret their contents here since the components may use
// different schemes to identify their builds.
//
function
try_parse_label (v: unknown): string | null
{
  const s = try_text (v);
  return s !== null && s.length <= max_label_length ? s : null;
}

// Decode an optional label field. Unlike the other functions here, this one
// has three outcomes: null if the field is absent (which is valid), the
// label if it is a valid one, and undefined if it is present but invalid.
//
function
try_parse_optional_label (o: Readonly<Record<string, unknown>>,
                          field: string): string | null | undefined
{
  if (!Object.hasOwn (o, field))
    return null;

  return try_parse_label (o[field]) ?? undefined;
}

function
try_parse_size (v: unknown): number | null
{
  return typeof v === "number" && Number.isSafeInteger (v) && v >= 0
    ? v
    : null;
}

// Return the elements decoded with f if the value is an array and f decodes
// every element, and null otherwise.
//
export function
try_parse_array<value> (v: unknown,
                        f: (v: unknown) => value | null): value[] | null
{
  if (!Array.isArray (v))
    return null;

  const r: value[] = [];

  for (const i of v)
  {
    const y = f (i);

    if (y === null)
      return null;

    r.push (y);
  }

  return r;
}

// Return true if the segment is a valid name for a file and a directory (see
// file_path).
//
function
valid_segment (s: string): boolean
{
  if (s === "" || s === "." || s === ".." || s.length > max_segment_length)
    return false;

  // Printable ASCII only, without the characters Windows doesn't allow in a
  // name.
  //
  if (!/^[\x20-\x7e]+$/.test (s) || /[\\:*?"<>|]/.test (s))
    return false;

  // Windows drops leading spaces when it creates a file, and trailing spaces
  // and periods, so such a name would end up as another file there.
  //
  if (s.startsWith (" ") || s.endsWith (" ") || s.endsWith ("."))
    return false;

  // A device name is the part up to the first period, without the spaces
  // before it.
  //
  const p = s.indexOf (".");
  const n = (p === -1 ? s : s.slice (0, p)).replace (/ +$/, "");

  return !devices.has (n.toUpperCase ());
}

// Return true if the path conforms to the common grammar of file and
// directory paths. It is up to the caller to decide whether the path can end
// with /.
//
function
valid_path (p: string): boolean
{
  // Bound the length before splitting the path. Apart from the limits of the
  // file systems, some of the checks we perform on decoded paths look at each
  // of its directories.
  //
  if (p.length > max_path_length)
    return false;

  const s = p.endsWith ("/") ? p.slice (0, -1) : p;

  if (!s.split ("/").every (valid_segment))
    return false;

  // Make sure the path isn't one of the reserved directories, also when it
  // is one of their names in the root.
  //
  const i = s.indexOf ("/");

  return !reserved.has ((i === -1 ? s : s.slice (0, i)).toLowerCase ());
}

export function
try_parse_file_path (v: unknown): file_path | null
{
  if (typeof v !== "string" || v.endsWith ("/") || !valid_path (v))
    return null;

  // Being valid without a trailing / is what the brand stands for (see
  // file_path).
  //
  return v as file_path;
}

// Return the path of a removal, and null if it is invalid. A trailing /
// tells us that we are to remove a directory.
//
export function
try_parse_removal (v: unknown): removal_path | null
{
  if (typeof v !== "string" || !valid_path (v))
    return null;

  // As above, with the trailing / telling the two apart.
  //
  return v.endsWith ("/") ? v as directory_path : v as file_path;
}

// Return true if the removal is of a directory.
//
export function
is_directory_path (p: removal_path): p is directory_path
{
  return p.endsWith ("/");
}

// A directory tree as described by a collection of content paths.
//
// We keep the original spelling of each segment and look it up ignoring
// ASCII case. This way we can check the spelling of a directory when we
// encounter it again in another path.
//
// Note that we only keep individual segments here. If we were to keep the
// full path of every directory, then the amount of memory needed for a
// sufficiently deep path would grow quadratically with its length.
//
// Initially a directory may only exist in the tree because we need it to
// get to another path (implicit). If a removal subsequently names the
// directory itself, it becomes explicit. A file is always explicit and
// cannot have any children.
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
  return {spelling: "", children: new Map (), kind: "implicit_directory"};
}

// Add the path to the tree and return false if it doesn't agree with what
// is there: a segment spelled in another way, a file where we need a
// directory (and the other way around), and the same location added twice.
//
function
insert (tree: path_node, p: removal_path): boolean
{
  // What the path names: a directory if it ends with /, and a file
  // otherwise.
  //
  const leaf: path_kind = p.endsWith ("/") ? "directory" : "file";
  const ss = (leaf === "directory" ? p.slice (0, -1) : p).split ("/");

  let n = tree;

  for (const [i, s] of ss.entries ())
  {
    const last = i === ss.length - 1;
    const k    = s.toLowerCase ();

    let c = n.children.get (k);

    if (c === undefined)
    {
      // If we haven't seen this segment before, then we know what kind of
      // node we need from its position in the path. In particular, all the
      // segments except the last one must be directories.
      //
      c = {spelling: s,
           children: new Map (),
           kind:     last ? leaf : "implicit_directory"};

      n.children.set (k, c);
    }
    else
    {
      // If we have seen this segment before, then its spelling must agree
      // with the one we recorded. Note that we cannot use an existing file
      // here, regardless of whether this is the last segment of the path.
      //
      if (c.spelling !== s || c.kind === "file")
        return false;

      // If this is the last segment, then the only possibility left is that
      // we are naming a directory that we previously encountered on the way
      // to some other path. We can name it explicitly once.
      //
      if (last)
      {
        if (leaf === "file" || c.kind === "directory")
          return false;

        c.kind = "directory";
      }
    }

    n = c;
  }

  return true;
}

// Return true if the file paths don't describe a consistent directory tree
// under the content path grammar.
//
// For example, foo and FOO would conflict on a file system that ignores
// case, and we couldn't accommodate foo and foo/bar on either file system
// since foo would have to be both a file and a directory.
//
// We require the spelling of the directories to agree too. Otherwise Main/a
// and main/b would give us two directories on one file system and a single
// directory on another. So we require the names in a set of files to be
// unique ignoring ASCII case, and the directories to be spelled
// consistently, so that the set describes the same directory tree on a
// case-sensitive file system and on a case-insensitive one.
//
export function
collides (paths: readonly file_path[]): boolean
{
  const tree = make_tree ();
  return !paths.every ((p) => insert (tree, p));
}

// Return true if the paths spell each directory the same: the directories
// on the way to each of them, and the path itself when it is a directory.
//
// This is for paths of different kinds (the files, the moves and the
// removals of several manifests), where the same path can legitimately
// appear more than once, and a file's path can become a directory's (a
// removed file, and a file under it added later). So only the spelling of
// the directories, which decides whether there are one or two directories
// on a file system that doesn't ignore case, is checked.
//
export function
spells_alike (paths: readonly removal_path[]): boolean
{
  interface node
  {
    readonly spelling: string;
    readonly children: Map<string, node>;
  }

  const root: node = {spelling: "", children: new Map ()};

  for (const p of paths)
  {
    // Every segment of a directory path is a directory, and every one but
    // the last of a file path.
    //
    const ss = p.split ("/");
    ss.pop ();

    let n = root;

    for (const s of ss)
    {
      const k = s.toLowerCase ();
      let c   = n.children.get (k);

      if (c === undefined)
      {
        c = {spelling: s, children: new Map ()};
        n.children.set (k, c);
      }
      else if (c.spelling !== s)
        return false;

      n = c;
    }
  }

  return true;
}

// Return the directory part of a file path, including the trailing /, and
// the empty string for a file in the root.
//
function
directory_of (p: file_path): string
{
  return p.slice (0, p.lastIndexOf ("/") + 1);
}

// Return true if all the files that name an object agree on its size: a
// digest names a single object on the CDN. Note that they may disagree on
// whether the file is executable since this is a property of the file we
// install.
//
function
valid_objects (fs: readonly manifest_file[]): boolean
{
  const sizes = new Map<sha256_digest, number> ();

  for (const f of fs)
  {
    const s = sizes.get (f.sha256);

    if (s === undefined)
      sizes.set (f.sha256, f.size);
    else if (s !== f.size)
      return false;
  }

  return true;
}

// Return true if the moves are independent as far as the content paths are
// concerned. We do this by checking all their sources and destinations
// together (see collides()). For example, if we move a to b and b to c, then
// the order in which we do the two moves matters. There is a similar problem
// if we move a to b and c to b/d, since one move needs b to be a file and the
// other needs it to be a directory.
//
// There is one exception to the collision check: a move that only changes
// the case of the file name. Here we count the path once. Note that the
// directories must still be spelled the same way since renaming a file
// doesn't change the spelling of the directory it is in.
//
// We don't know yet if the moves are independent on disk. For example, the
// source of one move may turn out to be another name for the destination of
// another move.
//
function
valid_moves (ms: readonly manifest_move[]): boolean
{
  const ps: file_path[] = [];

  for (const m of ms)
  {
    if (m.from === m.to)
      return false;

    if (m.from.toLowerCase () === m.to.toLowerCase ())
    {
      if (directory_of (m.from) !== directory_of (m.to))
        return false;

      ps.push (m.to);
    }
    else
      ps.push (m.from, m.to);
  }

  return !collides (ps);
}

// Return true if the removals agree with each other: no two of the same
// location ignoring case (main and MAIN/ included), no directory spelled in
// two ways, and no file removal of a path that another removal needs as a
// directory (main and main/a).
//
// A directory removal may subsume another removal (main/ and main/a). The
// operation performing the removals treats a missing target as already
// removed, including when its parent directory no longer exists.
//
// Note that this assumes we were able to establish that the target doesn't
// exist. Finding a file where we expected one of its directories is a
// different situation.
//
function
valid_removes (rs: readonly removal_path[]): boolean
{
  const tree = make_tree ();
  return rs.every ((r) => insert (tree, r));
}

// Return true if the entries of a build that the channel has been at more
// than once agree on its commit (absent in both included), which belongs to
// the immutable build. The version and the date belong to each promotion,
// and a promotion can give the build the version of its tag.
//
function
valid_entries (hs: readonly history_entry[]): boolean
{
  const commits = new Map<build_id, string | null> ();

  for (const h of hs)
  {
    const c = commits.get (h.build);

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
  const o = try_plain (v);

  if (o === null ||
      !exact_optional (o, ["path", "size", "sha256"], ["executable"]))
    return null;

  const path   = try_parse_file_path (o["path"]);
  const size   = try_parse_size (o["size"]);
  const sha256 = try_parse_digest (o["sha256"]);

  // The format only has executable as true. Its absence means false.
  //
  const executable = Object.hasOwn (o, "executable");

  if (path === null ||
      size === null ||
      sha256 === null ||
      (executable && o["executable"] !== true))
    return null;

  return {path, size, sha256, executable};
}

function
try_parse_move (v: unknown): manifest_move | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["from", "to"]))
    return null;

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

  const build   = try_parse_build (o["build"]);
  const version = try_parse_label (o["version"]);
  const date_ms = try_parse_time (o["date"]);
  const commit  = try_parse_optional_label (o, "commit");

  if (build === null ||
      version === null ||
      date_ms === null ||
      commit === undefined)
    return null;

  return {build, version, date_ms, commit};
}

// Return the index the value encodes, and null if it encodes none.
//
export function
try_parse_index (v: unknown): content_index | null
{
  const o = try_plain (v);

  if (o === null ||
      !exact (o, ["format", "components"]) ||
      o["format"] !== format)
    return null;

  const cs = try_parse_array (o["components"], try_parse_component);

  if (cs === null || new Set (cs).size !== cs.length)
    return null;

  return {components: cs};
}

// Return the manifest the value encodes, and null if it encodes none. The
// manifest must be of the requested component.
//
export function
try_parse_manifest (v: unknown,
                    component: component_name): manifest | null
{
  // Make sure we have a manifest of this format and component before
  // looking at anything else.
  //
  const o = try_plain (v);

  if (o === null ||
      !exact_optional (o,
                       ["format", "component", "version", "created",
                        "files", "moves", "removes"],
                       ["commit"]) ||
      o["format"] !== format ||
      o["component"] !== component)
    return null;

  // Decode the metadata. There is little point in decoding what may be a
  // fairly large list of files if we already know that the manifest is
  // invalid.
  //
  const version    = try_parse_label (o["version"]);
  const created_ms = try_parse_time (o["created"]);
  const commit     = try_parse_optional_label (o, "commit");

  if (version === null || created_ms === null || commit === undefined)
    return null;

  // Decode the files, the moves and the removes, checking each list against
  // itself as we go.
  //
  const files = try_parse_array (o["files"], try_parse_file);

  if (files === null ||
      collides (files.map ((f) => f.path)) ||
      !valid_objects (files))
    return null;

  const moves = try_parse_array (o["moves"], try_parse_move);

  if (moves === null || !valid_moves (moves))
    return null;

  const removes = try_parse_array (o["removes"], try_parse_removal);

  if (removes === null || !valid_removes (removes))
    return null;

  return {component, version, created_ms, commit, files, moves, removes};
}

// Return the history the value encodes, and null if it encodes none. The
// history must be for the requested component and channel.
//
export function
try_parse_history (v: unknown,
                   component: component_name,
                   channel: channel): history | null
{
  const o = try_plain (v);

  if (o === null ||
      !exact (o, ["format", "component", "channel", "releases"]) ||
      o["format"] !== format ||
      o["component"] !== component ||
      o["channel"] !== channel)
    return null;

  const hs = try_parse_array (o["releases"], try_parse_entry);

  if (hs === null || !valid_entries (hs))
    return null;

  // A history has at least one entry, which is what the type says too.
  //
  const [first, ...rest] = hs;

  return first !== undefined
    ? {component, channel, entries: [first, ...rest]}
    : null;
}
