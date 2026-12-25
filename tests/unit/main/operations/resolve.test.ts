import {
  createHash,
} from "node:crypto";

import {
  describe,
  expect,
  test,
} from "vitest";

import {
  try_parse_build,
  try_parse_component,
  try_parse_history,
  try_parse_index,
  try_parse_manifest,
} from "../../../../xi/shared/content";

import {
  components_of,
  make_resolve,
  pick_entry,
} from "../../../../xi/main/operations/resolve";

import type {
  build_id,
  component_name,
  history_entry,
} from "../../../../xi/shared/content";

import type {
  channel,
} from "../../../../xi/shared/intent";

import type {
  failure,
} from "../../../../xi/shared/view";

import type {
  cdn,
  cdn_result,
  resolve_value,
} from "../../../../xi/main/core/contract";

interface file_spec
{
  readonly path:   string;
  readonly size:   number;
  readonly sha256: string;
}

interface link_spec
{
  readonly path:   string;
  readonly target: string;
}

interface build_spec
{
  readonly build:    string;
  readonly version?: string;
  readonly date:     string;
  readonly commit?:  string;
  readonly manifest_commit?: string;
  readonly files?:   readonly file_spec[];
  readonly moves?:   readonly {readonly from: string; readonly to: string}[];
  readonly removes?: readonly string[];
  readonly links?:   readonly link_spec[];
}

const digest_a = "a".repeat (64);
const digest_b = "b".repeat (64);

function
digest_of (s: string): string
{
  return createHash ("sha256").update (s).digest ("hex");
}

function
component_of (s: string): component_name
{
  const c = try_parse_component (s);

  if (c === null)
    throw new Error (`invalid component ${s}`);

  return c;
}

function
build_of (s: string): build_id
{
  const b = try_parse_build (s);

  if (b === null)
    throw new Error (`invalid build ${s}`);

  return b;
}

function
done<value> (v: value | null): cdn_result<value>
{
  return v === null
    ? {kind: "failed", error: {kind: "invalid", what: "test document"}}
    : {kind: "done", value: v};
}

interface fake
{
  readonly cdn:       cdn;
  readonly requests:  string[];
}

function
make_cdn (histories: Readonly<Record<string, readonly build_spec[]>> = {},
          index: readonly string[] = components_of ("linux"),
          failing: string | null = null): fake
{
  const requests: string[] = [];

  const specs_of = (c: string): readonly build_spec[] =>
    histories[c] ?? [{build: `${c}1`, date: "2026-01-01T00:00:00.000Z",
                      files: [{path: `${c}.bin`, size: 10,
                               sha256: digest_of (c)}]}];

  const answer = <value>(
    what: string,
    v:    value | null,
    sig:  AbortSignal
  ): Promise<cdn_result<value>> =>
  {
    requests.push (sig.aborted ? `${what} aborted` : what);

    if (sig.aborted)
      return Promise.resolve ({kind: "failed", error: {kind: "aborted"}});

    if (what === failing)
      return Promise.resolve (
        {kind: "failed", error: {kind: "status", status: 404}});

    return new Promise ((r) => {setImmediate (() => {r (done (v));});});
  };

  const f: fake = {
    requests,
    cdn: {
      index: (sig) => answer (
        "index", try_parse_index ({format: 1, components: index}), sig),

      history: (c, ch, sig) => answer (
        `history ${c}`,
        try_parse_history ({
          format:    1,
          component: c,
          channel:   ch,
          releases:  specs_of (c).map ((b) => ({
            build:   b.build,
            version: b.version ?? b.build,
            date:    b.date,
            ...(b.commit === undefined ? {} : {commit: b.commit}),
          })),
        }, c, ch),
        sig),

      manifest: (c, at, sig) =>
      {
        const b = specs_of (c).find ((s) => s.build === at);
        const m = b === undefined ? null : try_parse_manifest ({
          format:    b.links === undefined ? 1 : 2,
          ...(b.links === undefined ? {} : {links: b.links}),
          component: c,
          version:   b.build,
          created:   b.date,
          ...(b.manifest_commit === undefined
            ? {}
            : {commit: b.manifest_commit}),
          files:     b.files ?? [],
          moves:     b.moves ?? [],
          removes:   b.removes ?? [],
        }, c);

        return answer (`manifest ${c} ${at}`, m, sig);
      },

      object: () => Promise.reject (new Error ("no objects in a resolve")),
    },
  };

  return f;
}

const stable: channel = "stable";

async function
resolve (f: fake,
         hold: history_entry | null = null,
         sig = new AbortController ().signal,
         platform: NodeJS.Platform = "linux")
  : Promise<resolve_value | failure | "cancelled">
{
  const r = make_resolve ({cdn: f.cdn, platform});
  const o = await r ({channel: stable, hold}, sig, () => {});

  switch (o.kind)
  {
    case "done":      return o.value;
    case "cancelled": return "cancelled";
    case "failed":    return "kind" in o.failure
      ? {code: "XI-0002", class: "other"}
      : o.failure;
  }
}

function
code_of (v: resolve_value | failure | "cancelled"): string
{
  return typeof v === "object" && "code" in v ? v.code : "not a failure";
}

const client_history: readonly build_spec[] = [
  {build: "c1", version: "r1", date: "2026-11-01T00:00:00.000Z",
   commit: "aaa", manifest_commit: "aaa",
   files: [{path: "iw4x.exe", size: 5, sha256: digest_a}]},
  {build: "c2", version: "r2", date: "2026-12-01T00:00:00.000Z",
   commit: "bbb",
   files: [{path: "iw4x.exe", size: 5, sha256: digest_a}]},
];

const dlc_history: readonly build_spec[] = [
  {build: "d1", date: "2026-10-01T00:00:00.000Z",
   files: [{path: "zone/d1.ff", size: 7, sha256: digest_b}]},
  {build: "d2", date: "2026-11-15T00:00:00.000Z",
   files: [{path: "zone/d2.ff", size: 7, sha256: digest_b}]},
];

describe ("resolving", () =>
{
  test ("each component's last build makes the target", async () =>
  {
    const v = await resolve (make_cdn ({client: client_history,
                                        dlc:    dlc_history}));

    expect (v).toMatchObject ({
      target: {channel: "stable", hold: null, version: "r2"},
      size:   5 + 7 + 10 * 7,
    });

    const builds = typeof v === "object" && "target" in v
      ? v.target.builds.map ((b) => `${b.component} ${b.build}`)
      : [];

    expect (builds).toEqual (["client c2",
                              "rawfiles rawfiles1",
                              "assets assets1",
                              "client-x64 client-x641",
                              "assets-x64 assets-x641",
                              "dlc d2",
                              "steam-helper steam-helper1",
                              "umu-proton umu-proton1",
                              "steam-runtime-sniper steam-runtime-sniper1"]);
  });

  test ("a hold takes its client, and the others as of its date", async () =>
  {
    const f = make_cdn ({client: client_history, dlc: dlc_history});
    const h = await f.cdn.history (component_of ("client"), stable,
                                   new AbortController ().signal);
    const held = h.kind === "done" ? h.value.entries[0] : null;

    const v = await resolve (f, held);

    expect (v).toMatchObject ({target: {version: "r1"}});
    expect (f.requests).toContain ("manifest client c1");
    expect (f.requests).toContain ("manifest dlc d1");
  });

  test ("a held build that left the history is XI-4004", async () =>
  {
    const held: history_entry = {build: build_of ("c9"), version: "r9",
                                 date_ms: 0, commit: null};

    expect (code_of (await resolve (make_cdn ({client: client_history}),
                                    held))).toBe ("XI-4004");
  });

  test ("a component without a build by the hold is XI-4005", async () =>
  {
    const held: history_entry = {build: build_of ("c1"), version: "r1",
                                 date_ms: Date.parse ("2026-09-01"),
                                 commit: null};

    expect (code_of (await resolve (make_cdn ({client: client_history,
                                               dlc:    dlc_history}),
                                    held))).toBe ("XI-4005");
  });

  test ("an entry dated at the hold counts as before it", () =>
  {
    const entry = (b: string, date_ms: number): history_entry =>
      ({build: build_of (b), version: b, date_ms, commit: null});

    const held = entry ("c1", 100);
    const es   = [entry ("d1", 50), entry ("d2", 100), entry ("d3", 101)];

    expect (pick_entry (es, component_of ("dlc"), held)?.build).toBe ("d2");
  });

  test ("a hold leaves Proton's components at their last build", async () =>
  {
    const proton: readonly build_spec[] = [
      {build: "p1", date: "2026-10-01T00:00:00.000Z",
       files: [{path: "linux/proton/proton", size: 3, sha256: digest_a}]},
      {build: "p2", date: "2026-12-15T00:00:00.000Z",
       files: [{path: "linux/proton/proton", size: 3, sha256: digest_a}]},
    ];
    const f = make_cdn ({client: client_history, dlc: dlc_history,
                         "umu-proton": proton});
    const h = await f.cdn.history (component_of ("client"), stable,
                                   new AbortController ().signal);
    const held = h.kind === "done" ? h.value.entries[0] : null;

    await resolve (f, held);

    expect (f.requests).toContain ("manifest umu-proton p2");
    expect (f.requests).toContain ("manifest dlc d1");
  });

  test ("a hold before Proton was published still resolves", async () =>
  {
    const held: history_entry = {build: build_of ("c1"), version: "r1",
                                 date_ms: Date.parse ("2026-11-01"),
                                 commit: null};
    const late = (c: string): readonly build_spec[] => [
      {build: `${c}9`, date: "2026-12-20T00:00:00.000Z",
       files: [{path: `${c}.bin`, size: 10, sha256: digest_of (c)}]}];

    const v = await resolve (make_cdn ({client:                 client_history,
                                        dlc:                    dlc_history,
                                        "umu-proton":           late ("p"),
                                        "steam-runtime-sniper": late ("r")}),
                             held);

    expect (v).toMatchObject ({target: {version: "r1"}});
  });

  test ("Windows has no steam-helper", () =>
  {
    expect (components_of ("win32")).not.toContain ("steam-helper");
    expect (components_of ("win32")).not.toContain ("umu-proton");
    expect (components_of ("linux")).toContain ("umu-proton");
    expect (components_of ("linux")).toContain ("steam-runtime-sniper");
    expect (components_of ("linux")).toContain ("steam-helper");
    expect (components_of ("linux")).not.toContain ("launcher");
  });
});

describe ("failures", () =>
{
  test ("a component missing from the index is XI-4005", async () =>
  {
    expect (code_of (await resolve (make_cdn ({}, ["client"])))).toBe (
      "XI-4005");
  });

  test ("a manifest of another commit is XI-4005", async () =>
  {
    const h: readonly build_spec[] = [
      {build: "c1", date: "2026-11-01T00:00:00.000Z", commit: "aaa",
       manifest_commit: "zzz"},
    ];

    expect (code_of (await resolve (make_cdn ({client: h})))).toBe (
      "XI-4005");
  });

  test.each ([
    {what: "files that collide",
     dlc:  [{path: "IW4X.exe", size: 5, sha256: digest_a}]},
    {what: "a directory spelled two ways",
     dlc:  [{path: "Zone/x.ff", size: 5, sha256: digest_b}],
     client_files: [{path: "zone/y.ff", size: 5, sha256: digest_a}]},
    {what: "one digest with two sizes",
     dlc:  [{path: "zone/x.ff", size: 6, sha256: digest_a}]},
  ]) ("$what is XI-4005", async ({dlc, client_files}) =>
  {
    const f = make_cdn ({
      client: [{build: "c1", date: "2026-11-01T00:00:00.000Z",
                files: client_files ?? [{path: "iw4x.exe", size: 5,
                                         sha256: digest_a}]}],
      dlc:    [{build: "d1", date: "2026-11-01T00:00:00.000Z", files: dlc}],
    });

    expect (code_of (await resolve (f))).toBe ("XI-4005");
  });

  test ("a move spelling a directory differently is XI-4005", async () =>
  {
    const f = make_cdn ({
      client: [{build: "c1", date: "2026-11-01T00:00:00.000Z",
                files: [{path: "main/a", size: 5, sha256: digest_a}],
                moves: [{from: "Main/b", to: "c"}]}],
    });

    expect (code_of (await resolve (f))).toBe ("XI-4005");
  });

  test ("a link on Windows is XI-4005", async () =>
  {
    const linked: readonly build_spec[] = [
      {build: "c1", date: "2026-11-01T00:00:00.000Z",
       files: [{path: "iw4x.exe", size: 5, sha256: digest_a}],
       links: [{path: "iw4x2.exe", target: "iw4x.exe"}]},
    ];

    expect (code_of (await resolve (
      make_cdn ({client: linked}, components_of ("win32")),
      null,
      undefined,
      "win32"))).toBe ("XI-4005");
    expect (await resolve (make_cdn ({client: linked}))).toMatchObject (
      {target: {version: "c1"}});
  });

  test ("a link where another component has a file is XI-4005", async () =>
  {
    const linked: readonly build_spec[] = [
      {build: "r1", date: "2026-11-01T00:00:00.000Z",
       files: [{path: "lib/a", size: 3, sha256: digest_a}],
       links: [{path: "dlc.bin", target: "lib/a"}]},
    ];

    expect (code_of (await resolve (make_cdn ({rawfiles: linked}))))
      .toBe ("XI-4005");
  });

  test ("a CDN failure is classified", async () =>
  {
    const f = make_cdn ({}, components_of ("linux"), "history client");

    expect (await resolve (f)).toEqual ({code: "XI-4003", class: "other"});
    expect (f.requests.filter ((r) => r.startsWith ("manifest") &&
                                      !r.endsWith ("aborted"))).toEqual ([]);
  });

  test ("a later component's failure isn't a cancellation", async () =>
  {
    const cs   = components_of ("linux");
    const last = cs[cs.length - 1];
    const f    = make_cdn ({}, cs, `history ${String (last)}`);

    expect (await resolve (f)).toEqual ({code: "XI-4003", class: "other"});
  });

  test ("an abort is a cancellation", async () =>
  {
    const c = new AbortController ();
    c.abort ();

    expect (await resolve (make_cdn (), null, c.signal)).toBe ("cancelled");
  });
});
