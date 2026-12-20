import {
  describe,
  expect,
  test,
} from "vitest";

import {
  apply_pending,
  download_update,
  locate_appimage,
  plain_package,
} from "../../../../xi/main/services/self-update";

import type {
  log_fields,
  logger,
} from "../../../../xi/main/core/contract";
import type {
  pending_update,
  update_manager,
  update_offer,
} from "../../../../xi/main/services/self-update";

interface entry
{
  readonly level:   "debug" | "info" | "warn" | "error";
  readonly what:    string;
  readonly fields?: log_fields;
}

function
make_log (es: entry[]): logger
{
  const push = (level: entry["level"],
                what: string,
                fields?: log_fields): void =>
  {
    es.push (fields === undefined ? {level, what} : {level, what, fields});
  };

  return {
    debug: (what, fields): void => {push ("debug", what, fields);},
    info:  (what, fields): void => {push ("info", what, fields);},
    warn:  (what, fields): void => {push ("warn", what, fields);},
    error: (what): void         => {push ("error", what);},
  };
}

interface fake
{
  readonly manager:   update_manager<string, string>;
  readonly downloads: string[];
  readonly applied:   (readonly [string, readonly string[]])[];
}

interface fake_options
{
  readonly check?:    () => Promise<update_offer<string> | null>;
  readonly download?: (u: string) => Promise<void>;
  readonly pending?:  () => pending_update<string> | null;
}

function
make_manager (o: fake_options): fake
{
  const downloads: string[] = [];
  const applied: (readonly [string, readonly string[]])[] = [];

  return {
    downloads,
    applied,
    manager: {
      check:    o.check ?? ((): Promise<null> => Promise.resolve (null)),

      download: (u): Promise<void> =>
      {
        downloads.push (u);
        return o.download === undefined ? Promise.resolve () : o.download (u);
      },

      pending:  o.pending ?? ((): null => null),

      apply:    (a, args): void => {applied.push ([a, args]);},
    },
  };
}

function
offer (files: readonly string[]): update_offer<string>
{
  return {version: "0.2.0", files, update: "u-0.2.0"};
}

describe ("plain package names", () =>
{
  test.each ([
    "xi-0.2.0-linux-full.nupkg",
    "xi-0.2.0-win-delta.nupkg",
    "x.nupkg",
  ]) ("%s is plain", (n) =>
  {
    expect (plain_package (n)).toBe (true);
  });

  test.each ([
    "../x.nupkg",
    "a/x.nupkg",
    "a\\x.nupkg",
    "..\\x.nupkg",
    "/x.nupkg",
    "C:x.nupkg",
    "C:\\x.nupkg",
    "x\0.nupkg",
    ".nupkg",
    "x.nupkg.exe",
    "x.zip",
    "",
  ]) ("%j isn't", (n) =>
  {
    expect (plain_package (n)).toBe (false);
  });
});

describe ("locating an AppImage", () =>
{
  test ("its files are beside the executable", () =>
  {
    expect (locate_appimage ("/tmp/.mount_XiAbc/usr/bin/xi",
                             "/home/u/.local/share/xi/Xi.AppImage",
                             "/home/u/.local/share/xi/packages"))
      .toEqual ({
        appimage: "/home/u/.local/share/xi/Xi.AppImage",
        binaries: "/tmp/.mount_XiAbc/usr/bin",
        updater:  "/tmp/.mount_XiAbc/usr/bin/UpdateNix",
        manifest: "/tmp/.mount_XiAbc/usr/bin/sq.version",
        packages: "/home/u/.local/share/xi/packages",
      });
  });

  test ("the first usr/bin is the AppImage's", () =>
  {
    expect (locate_appimage ("/a/usr/bin/b/usr/bin/xi", "x", "p")?.binaries)
      .toBe ("/a/usr/bin");
  });

  test ("an executable outside of usr/bin is no AppImage", () =>
  {
    expect (locate_appimage ("/opt/xi/xi", "x", "p")).toBe (null);
  });
});

describe ("downloading", () =>
{
  test ("no release is no download", async () =>
  {
    const es: entry[] = [];
    const f = make_manager ({});

    await download_update (f.manager, make_log (es));

    expect (f.downloads).toEqual ([]);
    expect (es).toEqual ([{level: "debug", what: "xi is up to date"}]);
  });

  test ("a release is downloaded", async () =>
  {
    const es: entry[] = [];
    const f = make_manager ({
      check: () => Promise.resolve (offer (["xi-0.2.0-linux-full.nupkg"])),
    });

    expect (await download_update (f.manager, make_log (es))).toBe ("0.2.0");

    expect (f.downloads).toEqual (["u-0.2.0"]);
    expect (es.map ((e) => e.what))
      .toEqual (["downloading xi update", "downloaded xi update"]);
  });

  test ("one name that isn't plain refuses the whole release", async () =>
  {
    const es: entry[] = [];
    const f = make_manager ({
      check: () => Promise.resolve (
        offer (["xi-0.2.0-linux-full.nupkg", "../xi-0.2.0-delta.nupkg"])),
    });

    await download_update (f.manager, make_log (es));

    expect (f.downloads).toEqual ([]);
    expect (es).toEqual ([{level:  "warn",
                           what:   "refusing xi update",
                           fields: {version: "0.2.0",
                                    file:    "../xi-0.2.0-delta.nupkg"}}]);
  });

  test ("a failed check is logged, never thrown", async () =>
  {
    const es: entry[] = [];
    const f = make_manager ({
      check: () => Promise.reject (new Error ("offline")),
    });

    await expect (download_update (f.manager, make_log (es)))
      .resolves.toBeNull ();
    expect (es).toEqual ([{level: "error", what: "unable to update xi"}]);
  });

  test ("a failed download is logged, never thrown", async () =>
  {
    const es: entry[] = [];
    const gate = Promise.withResolvers<undefined> ();
    const reached = Promise.withResolvers<undefined> ();
    const f = make_manager ({
      check:    () => Promise.resolve (offer (["x.nupkg"])),
      download: () =>
      {
        reached.resolve (undefined);
        return gate.promise;
      },
    });

    const running = download_update (f.manager, make_log (es));

    await reached.promise;
    expect (es.map ((e) => e.what)).toEqual (["downloading xi update"]);

    gate.reject (new Error ("checksum mismatch"));

    await expect (running).resolves.toBeNull ();
    expect (es.map ((e) => e.what))
      .toEqual (["downloading xi update", "unable to update xi"]);
  });
});

describe ("applying", () =>
{
  test ("nothing pending is nothing to apply", () =>
  {
    const f = make_manager ({});

    expect (apply_pending (f.manager, [], make_log ([]))).toBe (false);
    expect (f.applied).toEqual ([]);
  });

  test ("a pending release is applied with Xi's arguments", () =>
  {
    const es: entry[] = [];
    const f = make_manager ({
      pending: () => ({version: "0.2.0",
                       file:    "xi-0.2.0-linux-full.nupkg",
                       asset:   "a-0.2.0"}),
    });

    expect (apply_pending (f.manager, ["--play", "iw4x"], make_log (es)))
      .toBe (true);
    expect (f.applied).toEqual ([["a-0.2.0", ["--play", "iw4x"]]]);
    expect (es).toEqual ([{level:  "info",
                           what:   "applying xi update",
                           fields: {version: "0.2.0"}}]);
  });

  test ("a pending package whose name isn't plain is refused", () =>
  {
    const es: entry[] = [];
    const f = make_manager ({
      pending: () => ({version: "0.2.0", file: "../x.nupkg", asset: "a"}),
    });

    expect (apply_pending (f.manager, [], make_log (es))).toBe (false);
    expect (f.applied).toEqual ([]);
    expect (es.map ((e) => e.level)).toEqual (["warn"]);
  });

  test ("a manager that throws leaves Xi running", () =>
  {
    const es: entry[] = [];
    const f = make_manager ({
      pending: () => {throw new Error ("no manifest");},
    });

    expect (apply_pending (f.manager, [], make_log (es))).toBe (false);
    expect (es).toEqual ([{level: "error", what: "unable to apply xi update"}]);
  });
});
