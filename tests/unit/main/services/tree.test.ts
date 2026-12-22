import {
  createHash,
} from "node:crypto";

import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";

import {
  tmpdir,
} from "node:os";

import {
  join,
} from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import {
  is_directory_path,
  try_parse_digest,
  try_parse_file_path,
  try_parse_link_target,
  try_parse_removal,
} from "../../../../xi/shared/content";

import {
  file_tree,
} from "../../../../xi/main/services/tree";

import type {
  directory_path,
  file_path,
  link_target,
  sha256_digest,
} from "../../../../xi/shared/content";

import type {
  tree_result,
} from "../../../../xi/main/core/contract";

import {
  file_mode,
  mode_of,
} from "../../file-mode";

let base    = "";
let root    = "";
let outside = "";

beforeEach (async () =>
{
  base    = await mkdtemp (join (tmpdir (), "xi-tree-"));
  root    = join (base, "root");
  outside = join (base, "outside");

  await mkdir (root);
  await mkdir (outside);
  await writeFile (join (outside, "keep"), "theirs");
});

afterEach (async () =>
{
  await rm (base, {recursive: true, force: true});
});

function
make_tree (home = join (base, "home")): file_tree
{
  return new file_tree (root, home, "linux");
}

function
fp (s: string): file_path
{
  const p = try_parse_file_path (s);

  if (p === null)
    throw new Error (`invalid file path ${s}`);

  return p;
}

function
dp (s: string): directory_path
{
  const p = try_parse_removal (s);

  if (p === null || !is_directory_path (p))
    throw new Error (`invalid directory path ${s}`);

  return p;
}

function
lt (s: string): link_target
{
  const l = try_parse_link_target (s);

  if (l === null)
    throw new Error (`invalid link target ${s}`);

  return l;
}

function
digest_of (s: string): sha256_digest
{
  const d = try_parse_digest (createHash ("sha256").update (s).digest ("hex"));

  if (d === null)
    throw new Error ("invalid digest");

  return d;
}

function
value_of<value> (r: tree_result<value>): value
{
  if (r.kind === "failed")
    throw new Error (`unexpected ${r.error.kind}`);

  return r.value;
}

function
kind_of<value> (r: tree_result<value>): string
{
  return r.kind === "done" ? "done" : r.error.kind;
}

async function
put (path: string, text: string): Promise<void>
{
  await mkdir (join (root, path, ".."), {recursive: true});
  await writeFile (join (root, path), text);
}

async function
expect_outside_kept (): Promise<void>
{
  expect (await readdir (outside)).toEqual (["keep"]);
  expect (await readFile (join (outside, "keep"), "utf8")).toBe ("theirs");
}

describe ("stat and hash", () =>
{
  test ("a file, a directory, nothing, and a link", async () =>
  {
    const t = make_tree ();

    await put ("main/a.iwd", "abc");
    await symlink (join (outside, "keep"), join (root, "l"));

    expect (value_of (await t.stat (fp ("main/a.iwd")))).toMatchObject (
      {kind: "file", size: 3});
    expect (value_of (await t.stat (dp ("main/")))).toEqual (
      {kind: "directory"});
    expect (value_of (await t.stat (fp ("main/b")))).toEqual ({kind: "none"});
    expect (value_of (await t.stat (fp ("x/y")))).toEqual ({kind: "none"});
    expect (value_of (await t.stat (fp ("l")))).toEqual (
      {kind: "link", target: join (outside, "keep")});
  });

  test ("a link on the way is refused", async () =>
  {
    await symlink (outside, join (root, "main"));

    expect (kind_of (await make_tree ().stat (fp ("main/keep")))).toBe (
      "link");
  });

  test ("a root that is a link is refused", async () =>
  {
    await rm (root, {recursive: true});
    await symlink (outside, root);

    expect (kind_of (await make_tree ().stat (fp ("keep")))).toBe ("link");
  });

  test ("a file where a directory is needed is blocked", async () =>
  {
    await put ("main", "a file");

    expect (kind_of (await make_tree ().stat (fp ("main/a")))).toBe (
      "blocked");
  });

  test ("hash gives the digest, and null for nothing", async () =>
  {
    const t = make_tree ();

    await put ("a", "contents");

    expect (value_of (await t.hash (fp ("a")))).toBe (digest_of ("contents"));
    expect (value_of (await t.hash (fp ("b")))).toBeNull ();
  });

  test ("hash refuses a link, and a directory", async () =>
  {
    const t = make_tree ();

    await symlink (join (outside, "keep"), join (root, "l"));
    await mkdir (join (root, "d"));

    expect (kind_of (await t.hash (fp ("l")))).toBe ("link");
    expect (kind_of (await t.hash (fp ("d")))).toBe ("blocked");
  });
});

describe ("open", () =>
{
  test ("creates the file and its directories at its size", async () =>
  {
    const f = value_of (await make_tree ().open (fp ("a/b/c"), 6));

    value_of (await f.write (2, Buffer.from ("xy")));
    value_of (await f.close ());

    expect (await readFile (join (root, "a/b/c"))).toEqual (
      Buffer.from ([0, 0, 0x78, 0x79, 0, 0]));
  });

  test ("creates a missing root with its missing parents", async () =>
  {
    const deep = join (base, "games", "iw4x");
    const f    = value_of (
      await new file_tree (deep, join (base, "home"), "linux")
        .open (fp ("a"), 1));

    value_of (await f.close ());

    expect (await readFile (join (deep, "a"))).toEqual (Buffer.from ([0]));
  });

  test ("opens files of a new directory at once", async () =>
  {
    const t  = make_tree ();
    const fs = await Promise.all ([t.open (fp ("d/a"), 1),
                                   t.open (fp ("d/b"), 1),
                                   t.open (fp ("d/e/c"), 1)]);

    for (const f of fs)
      value_of (await value_of (f).close ());

    expect ((await readdir (join (root, "d"))).toSorted ())
      .toEqual (["a", "b", "e"]);
  });

  test ("keeps what the file has", async () =>
  {
    await put ("a", "abcdef");

    const f = value_of (await make_tree ().open (fp ("a"), 6));

    value_of (await f.write (4, Buffer.from ("EF")));
    value_of (await f.close ());

    expect (await readFile (join (root, "a"), "utf8")).toBe ("abcdEF");
  });

  test ("reads at offsets, fewer bytes at the end", async () =>
  {
    await put ("a", "abcdef");

    const f = value_of (await make_tree ().open (fp ("a"), 6));

    expect (Buffer.from (value_of (await f.read (1, 3))).toString ())
      .toBe ("bcd");
    expect (Buffer.from (value_of (await f.read (4, 8))).toString ())
      .toBe ("ef");
    expect (value_of (await f.read (6, 2)).length).toBe (0);
    value_of (await f.close ());
  });

  test ("a read of a closed file fails", async () =>
  {
    const f = value_of (await make_tree ().open (fp ("a"), 1));

    value_of (await f.close ());
    expect (kind_of (await f.read (0, 1))).toBe ("io");
  });

  test ("never writes through a link", async () =>
  {
    await symlink (join (outside, "keep"), join (root, "a"));
    await symlink (outside, join (root, "d"));

    const t = make_tree ();

    expect (kind_of (await t.open (fp ("a"), 1))).toBe ("link");
    expect (kind_of (await t.open (fp ("d/new"), 1))).toBe ("link");
    await expect_outside_kept ();
  });
});

describe ("placing files", () =>
{
  test ("a staged object is placed, executable", async () =>
  {
    const t = make_tree ();
    const d = digest_of ("x");

    await writeFile (value_of (await t.staging (d)), "x");
    value_of (await t.place (d, fp ("bin/iw4x"), true));

    expect (await readFile (join (root, "bin/iw4x"), "utf8")).toBe ("x");
    expect (await mode_of (join (root, "bin/iw4x"))).toBe (file_mode (0o755));
    expect (await readdir (join (root, ".xi/staging"))).toEqual ([]);
  });

  test ("placing replaces a file and a link, never a directory", async () =>
  {
    const t = make_tree ();
    const d = digest_of ("x");

    await put ("a", "old");
    await symlink (join (outside, "keep"), join (root, "l"));
    await mkdir (join (root, "dir"));

    for (const to of ["a", "l"])
    {
      await writeFile (value_of (await t.staging (d)), "x");
      value_of (await t.place (d, fp (to), false));
      expect (await readFile (join (root, to), "utf8")).toBe ("x");
    }

    await writeFile (value_of (await t.staging (d)), "x");
    expect (kind_of (await t.place (d, fp ("dir"), false))).toBe ("blocked");
    await expect_outside_kept ();
  });

  test ("a copy replaces a link at its destination", async () =>
  {
    const t = make_tree ();

    await put ("a", "contents");
    await symlink (join (outside, "keep"), join (root, "b"));

    value_of (await t.copy (fp ("a"), fp ("b"), false));

    expect (await readFile (join (root, "b"), "utf8")).toBe ("contents");
    expect ((await lstat (join (root, "b"))).isSymbolicLink ()).toBe (false);
    await expect_outside_kept ();
  });

  test ("set_mode gives a file its bit, and stat reports it", async () =>
  {
    const t   = make_tree ();
    const bit = (b: boolean): boolean =>
      (file_mode (b ? 0o755 : 0o644) & 0o111) !== 0;

    await put ("linux/companion", "x");
    await chmod (join (root, "linux/companion"), 0o644);

    expect (value_of (await t.stat (fp ("linux/companion")))).toMatchObject (
      {kind: "file", executable: bit (false)});

    value_of (await t.set_mode (fp ("linux/companion"), true));

    expect (await mode_of (join (root, "linux/companion"))).toBe (
      file_mode (0o755));
    expect (value_of (await t.stat (fp ("linux/companion")))).toMatchObject (
      {kind: "file", executable: bit (true)});

    value_of (await t.set_mode (fp ("linux/companion"), false));

    expect (await mode_of (join (root, "linux/companion"))).toBe (
      file_mode (0o644));
  });

  test ("set_mode of nothing fails, and of a link is refused", async () =>
  {
    const t = make_tree ();

    await symlink (join (outside, "keep"), join (root, "l"));

    const none = await t.set_mode (fp ("a"), true);
    const link = await t.set_mode (fp ("l"), true);

    expect (none.kind === "failed" && none.error.kind === "io" &&
            none.error.code).toBe ("ENOENT");
    expect (link.kind === "failed" && link.error.kind).toBe ("link");
    await expect_outside_kept ();
  });

  test ("a copy of nothing fails", async () =>
  {
    const r = await make_tree ().copy (fp ("a"), fp ("b"), false);

    expect (r.kind === "failed" && r.error.kind === "io" && r.error.code)
      .toBe ("ENOENT");
  });

  test ("a move renames, a change of case included", async () =>
  {
    const t = make_tree ();

    await put ("main/A.iwd", "a");
    value_of (await t.move (fp ("main/A.iwd"), fp ("main/a.iwd")));
    value_of (await t.move (fp ("main/a.iwd"), fp ("zone/b.iwd")));

    expect (await readdir (join (root, "main"))).toEqual ([]);
    expect (await readFile (join (root, "zone/b.iwd"), "utf8")).toBe ("a");
  });

  test ("a move takes the link itself, and leaves its target", async () =>
  {
    await symlink (join (outside, "keep"), join (root, "a"));

    value_of (await make_tree ().move (fp ("a"), fp ("b")));

    expect (await readdir (root)).toEqual (["b"]);
    expect (await readlink (join (root, "b"))).toBe (join (outside, "keep"));
    await expect_outside_kept ();
  });
});

describe ("removing", () =>
{
  test ("a file is removed, and anything else left alone", async () =>
  {
    const t = make_tree ();

    await put ("a", "x");
    await mkdir (join (root, "d"));
    await symlink (join (outside, "keep"), join (root, "l"));

    expect (value_of (await t.remove_file (fp ("a")))).toBe (true);
    expect (value_of (await t.remove_file (fp ("a")))).toBe (false);
    expect (value_of (await t.remove_file (fp ("d")))).toBe (false);
    expect (value_of (await t.remove_file (fp ("l")))).toBe (false);
    expect (value_of (await t.remove_file (fp ("x/y")))).toBe (false);
    expect ((await readdir (root)).sort ()).toEqual (["d", "l"]);
  });

  test ("a removal through a link is refused", async () =>
  {
    await symlink (outside, join (root, "d"));

    expect (kind_of (await make_tree ().remove_file (fp ("d/keep")))).toBe (
      "link");
    await expect_outside_kept ();
  });

  test ("a directory is removed only when empty", async () =>
  {
    const t = make_tree ();

    await put ("d/a", "x");

    expect (value_of (await t.remove_directory (dp ("d/")))).toBe (false);
    value_of (await t.remove_file (fp ("d/a")));
    expect (value_of (await t.remove_directory (dp ("d/")))).toBe (true);
    expect (value_of (await t.remove_directory (dp ("d/")))).toBe (false);
  });

  test ("a link to a directory isn't a directory to remove", async () =>
  {
    await mkdir (join (outside, "empty"));
    await symlink (join (outside, "empty"), join (root, "d"));

    expect (value_of (await make_tree ().remove_directory (dp ("d/"))))
      .toBe (false);
    expect ((await readdir (outside)).sort ()).toEqual (["empty", "keep"]);
  });
});

describe ("state", () =>
{
  test ("a manifest's state file is in its directory", async () =>
  {
    const t = make_tree ();

    value_of (await t.write_state ("manifests/10183_83.json", "{}"));

    expect (await readFile (join (root, ".xi/manifests/10183_83.json"),
                            "utf8")).toBe ("{}");
    expect (value_of (await t.read_state ("manifests/10183_83.json")))
      .toBe ("{}");

    value_of (await t.remove_state ("manifests/10183_83.json"));
    expect (value_of (await t.read_state ("manifests/10183_83.json")))
      .toBeNull ();
  });

  test ("state files are written, read, and removed", async () =>
  {
    const t = make_tree ();

    expect (value_of (await t.read_state ("content.json"))).toBeNull ();
    value_of (await t.write_state ("content.json", "{}"));
    expect (value_of (await t.read_state ("content.json"))).toBe ("{}");
    value_of (await t.remove_state ("content.json"));
    value_of (await t.remove_state ("content.json"));
    expect (value_of (await t.read_state ("content.json"))).toBeNull ();
  });

  test ("a state directory that is a link is refused", async () =>
  {
    await symlink (outside, join (root, ".xi"));

    expect (kind_of (await make_tree ().write_state ("commit.json", "{}")))
      .toBe ("link");
    await expect_outside_kept ();
  });

  test ("clearing the staging removes it", async () =>
  {
    const t = make_tree ();

    await writeFile (value_of (await t.staging (digest_of ("x"))), "x");
    value_of (await t.clear_staging ());

    expect (await readdir (join (root, ".xi"))).toEqual ([]);
  });
});

describe ("remove_all", () =>
{
  test ("removes the installation, and a link inside as a link", async () =>
  {
    await mkdir (join (root, ".xi"));
    await put ("main/a", "x");
    await symlink (outside, join (root, "main/l"));

    value_of (await make_tree ().remove_all ());

    expect (await readdir (base)).not.toContain ("root");
    await expect_outside_kept ();
  });

  test ("a directory without .xi is refused", async () =>
  {
    await put ("a", "x");

    expect (kind_of (await make_tree ().remove_all ())).toBe ("blocked");
    expect (await readdir (root)).toEqual (["a"]);
  });

  test.each ([
    {what: "the home directory", home: (): string => root},
    {what: "an ancestor of home", home: (): string => join (root, "u")},
  ]) ("a root that is $what is refused", async ({home}) =>
  {
    await mkdir (join (root, ".xi"));

    expect (kind_of (await make_tree (home ()).remove_all ())).toBe (
      "blocked");
    expect (await readdir (root)).toEqual ([".xi"]);
  });

  test ("a root beside the home directory is removed", async () =>
  {
    await mkdir (join (root, ".xi"));

    value_of (await make_tree (join (base, "root-home")).remove_all ());

    expect (await readdir (base)).not.toContain ("root");
  });
});

describe ("links", () =>
{
  test ("a link is made with its target as it is", async () =>
  {
    const t = make_tree ();

    await put ("lib/libz.so.1.3", "z");
    value_of (await t.link (fp ("lib/libz.so"), lt ("libz.so.1.3")));

    expect (await readlink (join (root, "lib/libz.so"))).toBe ("libz.so.1.3");
    expect (value_of (await t.stat (fp ("lib/libz.so")))).toEqual (
      {kind: "link", target: "libz.so.1.3"});
    expect (await readdir (join (root, ".xi/staging"))).toEqual ([]);
  });

  test ("a link replaces a file and a link, never writing through", async () =>
  {
    const t = make_tree ();

    await put ("a", "x");
    await symlink (join (outside, "keep"), join (root, "b"));
    value_of (await t.link (fp ("a"), lt ("c")));
    value_of (await t.link (fp ("b"), lt ("c")));
    value_of (await t.link (fp ("b"), lt ("c")));

    expect (await readlink (join (root, "a"))).toBe ("c");
    expect (await readlink (join (root, "b"))).toBe ("c");
    await expect_outside_kept ();
  });

  test ("a link isn't made on a directory, nor through a link", async () =>
  {
    const t = make_tree ();

    await mkdir (join (root, "d"));
    await symlink (outside, join (root, "o"));

    expect (kind_of (await t.link (fp ("d"), lt ("c")))).toBe ("blocked");
    expect (kind_of (await t.link (fp ("o/x"), lt ("c")))).toBe ("link");
    await expect_outside_kept ();
  });

  test ("a link isn't made on Windows", async () =>
  {
    const t = new file_tree (root, join (base, "home"), "win32");

    expect (kind_of (await t.link (fp ("a"), lt ("c")))).toBe ("blocked");
    expect (await readdir (root)).toEqual ([]);
  });

  test ("remove_link removes a link only", async () =>
  {
    const t = make_tree ();

    await put ("a", "x");
    await symlink (join (outside, "keep"), join (root, "l"));

    expect (value_of (await t.remove_link (fp ("l")))).toBe (true);
    expect (value_of (await t.remove_link (fp ("l")))).toBe (false);
    expect (value_of (await t.remove_link (fp ("a")))).toBe (false);
    expect (await readdir (root)).toEqual (["a"]);
    await expect_outside_kept ();
  });

  test ("placing over a link replaces the link", async () =>
  {
    const t = make_tree ();
    const d = digest_of ("new");

    await symlink (join (outside, "keep"), join (root, "a"));
    await writeFile (value_of (await t.staging (d)), "new");
    value_of (await t.place (d, fp ("a"), false));

    expect ((await lstat (join (root, "a"))).isSymbolicLink ()).toBe (false);
    expect (await readFile (join (root, "a"), "utf8")).toBe ("new");
    await expect_outside_kept ();
  });
});
