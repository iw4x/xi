import {
  mkdtemp,
  readFile,
  rm,
  stat,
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
  make_hand_over,
  make_install_xi,
} from "../../../../xi/main/operations/install-xi";

import {
  copy_synced,
} from "../../../../xi/main/platform/atomic-file";

import type {
  install_xi_deps,
} from "../../../../xi/main/operations/install-xi";

import type {
  logger,
} from "../../../../xi/main/core/contract";

let base = "";

beforeEach (async () =>
{
  base = await mkdtemp (join (tmpdir (), "xi-install-"));
  await writeFile (join (base, "Xi-x.AppImage"), "appimage");
});

afterEach (async () =>
{
  await rm (base, {recursive: true, force: true});
});

const sig = new AbortController ().signal;

// A log that records what it is told.
//
function
make_log (whats: string[]): logger
{
  const push = (what: string): void => {whats.push (what);};
  return {debug: push, info: push, warn: push, error: push};
}

// The operation's deps in base, with a start that suspends on the gate and
// records what exists when it is called.
//
function
make_deps (gate: () => Promise<undefined>,
           seen: string[][],
           whats: string[]): install_xi_deps
{
  const data = join (base, "share");

  return {
    source:      join (base, "Xi-x.AppImage"),
    destination: join (data, "xi", "Xi.AppImage"),
    icon:        new Uint8Array ([1, 2, 3]),
    icon_file:   join (data, "xi", "xi.png"),
    entry_file:  join (data, "applications", "xi.desktop"),
    copy:        copy_synced,
    log:         make_log (whats),
    start:       async (): Promise<void> =>
    {
      seen.push ([
        await readFile (join (data, "xi", "Xi.AppImage"), "utf8"),
        await readFile (join (data, "applications", "xi.desktop"), "utf8"),
      ]);

      await gate ();
    },
  };
}

describe ("install_xi", () =>
{
  test ("installs, then starts the installed copy", async () =>
  {
    const gate = Promise.withResolvers<undefined> ();
    const seen: string[][] = [];
    const d = make_deps (() => gate.promise, seen, []);
    const r = make_install_xi (d) (null, sig, () => {});

    // Let the files be written, and hold the start there.
    //
    await expect.poll (() => seen.length).toBe (1);

    const [appimage, entry] = seen[0] ?? [];

    expect (appimage).toBe ("appimage");
    expect (entry).toContain (`Exec="${d.destination}"\n`);
    expect (entry).toContain (`Icon=${d.icon_file}\n`);
    expect ((await stat (d.destination)).mode & 0o777).toBe (0o755);
    expect ([...await readFile (d.icon_file)]).toEqual ([1, 2, 3]);

    gate.resolve (undefined);
    expect (await r).toEqual ({kind: "done", value: null});
  });

  test ("installs again over an installed copy", async () =>
  {
    const seen: string[][] = [];
    const d = make_deps (() => Promise.resolve (undefined), seen, []);

    await make_install_xi (d) (null, sig, () => {});
    await writeFile (d.source, "newer");

    expect (await make_install_xi (d) (null, sig, () => {}))
      .toEqual ({kind: "done", value: null});
    expect (await readFile (d.destination, "utf8")).toBe ("newer");
  });

  test ("a copy that fails is classified, and starts nothing", async () =>
  {
    const seen: string[][] = [];
    const d = make_deps (() => Promise.resolve (undefined), seen, []);

    await rm (d.source);

    expect (await make_install_xi (d) (null, sig, () => {}))
      .toEqual ({kind:    "failed",
                 failure: {code: "XI-3002", class: "other"}});
    expect (seen).toEqual ([]);
  });

  test ("a copy that won't start is XI-7000, logged", async () =>
  {
    const whats: string[] = [];
    const d = make_deps (
      () => Promise.reject (new Error ("ENOEXEC")), [], whats);

    expect (await make_install_xi (d) (null, sig, () => {}))
      .toEqual ({kind:    "failed",
                 failure: {code: "XI-7000", class: "other"}});
    expect (whats).toEqual (["unable to start the installed xi"]);
  });
});

describe ("hand_over", () =>
{
  test ("is done once the installed copy has started", async () =>
  {
    const gate = Promise.withResolvers<undefined> ();
    let settled = false;

    const r = make_hand_over ({
      start: () => gate.promise.then (() => {}),
      log:   make_log ([]),
    }) (null, sig, () => {});

    void r.then (() => {settled = true;});
    await Promise.resolve ();
    expect (settled).toBe (false);

    gate.resolve (undefined);
    expect (await r).toEqual ({kind: "done", value: null});
  });

  test ("fails with XI-7000 when it can't start", async () =>
  {
    const r = await make_hand_over ({
      start: () => Promise.reject (new Error ("ENOENT")),
      log:   make_log ([]),
    }) (null, sig, () => {});

    expect (r).toEqual ({kind:    "failed",
                         failure: {code: "XI-7000", class: "other"}});
  });
});
