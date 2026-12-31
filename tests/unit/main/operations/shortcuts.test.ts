import {
  describe,
  expect,
  test,
} from "vitest";

import {
  make_change_shortcuts,
  make_find_missing,
  make_finish,
} from "../../../../xi/main/operations/shortcuts";

import {
  installed,
} from "../core/fixtures";

import type {
  shortcuts_deps,
} from "../../../../xi/main/operations/shortcuts";

import type {
  commit_result,
  installation,
  library_result,
  outcome,
  record,
} from "../../../../xi/main/core/contract";

import type {
  steam_root,
} from "../../../../xi/main/platform/steam-root";

import type {
  failure,
  shortcut_choice,
} from "../../../../xi/shared/view";

interface fake
{
  readonly deps:  shortcuts_deps;
  readonly calls: string[];
}

interface fake_options
{
  readonly steam?:          steam_root | null;
  readonly desktop_missing?: boolean;
  readonly library_missing?: boolean;
  readonly library?:        library_result;
  readonly make_error?:     Error;
  readonly commit?:         (n: number) => commit_result;
}

function
places (p: {readonly desktop: boolean; readonly menu: boolean}): string
{
  return `${p.desktop ? "desktop" : "-"} ${p.menu ? "menu" : "-"}`;
}

function
make_fake (o: fake_options = {}): fake
{
  const calls: string[] = [];
  let commits = 0;

  return {
    calls,
    deps: {
      shortcuts: {
        make: (root, p): Promise<void> =>
        {
          calls.push (`make ${places (p)} ${root}`);

          return o.make_error === undefined
            ? Promise.resolve ()
            : Promise.reject (o.make_error);
        },
        remove: (p): Promise<void> =>
        {
          calls.push (`remove ${places (p)}`);
          return Promise.resolve ();
        },
        missing: (p): Promise<boolean> =>
        {
          calls.push (`missing ${places (p)}`);
          return Promise.resolve (o.desktop_missing ?? false);
        },
      },
      library: {
        add: (root): Promise<library_result> =>
        {
          calls.push (`add ${root}`);
          return Promise.resolve (o.library ?? {kind: "done"});
        },
        remove: (r): Promise<library_result> =>
        {
          calls.push (`remove library ${r}`);
          return Promise.resolve (o.library ?? {kind: "done"});
        },
        missing: (): Promise<boolean> =>
        {
          calls.push ("library missing");
          return Promise.resolve (o.library_missing ?? false);
        },
      },
      find_steam_root: () => Promise.resolve (
        o.steam === undefined ? {path: "/steam", kind: "native"} : o.steam),
      store: {
        load:   () => Promise.reject (new Error ("no load")),
        commit: (r: record): Promise<commit_result> =>
        {
          const s = r.installation?.shortcuts;

          calls.push (`commit ${s === undefined
            ? "none"
            : `${choice_of (s.wanted)} ${s.pending ? "pending" : "made"}`}`);

          const c: commit_result = o.commit === undefined
            ? {kind: "done"}
            : o.commit (commits++);

          return Promise.resolve (c);
        },
      },
    },
  };
}

function
choice_of (c: shortcut_choice): string
{
  return `${places (c)} ${c.steam ? "steam" : "-"}`;
}

function
settled<value> (o: outcome<value, failure>): value | failure | "cancelled"
{
  switch (o.kind)
  {
    case "done":      return o.value;
    case "cancelled": return "cancelled";
    case "failed":    return "kind" in o.failure
      ? {code: "XI-0002", class: "other"}
      : o.failure;
  }
}

const sig  = new AbortController ().signal;
const all: shortcut_choice  = {desktop: true, menu: true, steam: true};
const menu: shortcut_choice = {desktop: false, menu: true, steam: false};

describe ("find_missing", () =>
{
  test.each ([
    {what: "nothing missing", o: {},                         missing: "none"},
    {what: "a desktop shortcut", o: {desktop_missing: true}, missing: "some"},
    {what: "a library entry",  o: {library_missing: true},   missing: "some"},
    {what: "a library entry without Steam",
     o: {library_missing: true, steam: null},                missing: "none"},
  ]) ("$what is $missing", async ({o, missing}) =>
  {
    const f = make_fake (o);

    expect (settled (await make_find_missing (f.deps) (all, sig, () => {})))
      .toMatchObject ({missing});
  });

  test ("the library is only looked at when chosen", async () =>
  {
    const f = make_fake ({library_missing: true});
    const v = settled (await make_find_missing (f.deps) (menu, sig,
                                                         () => {}));

    expect (v).toEqual ({missing: "none", steam: "native"});
    expect (f.calls).not.toContain ("library missing");
  });

  test ("a Flatpak's Steam is told", async () =>
  {
    const f = make_fake ({steam: {path: "/steam", kind: "flatpak"}});
    const v = settled (await make_find_missing (f.deps) (menu, sig,
                                                         () => {}));

    expect (v).toEqual ({missing: "none", steam: "flatpak"});
    expect (f.calls).not.toContain ("library missing");
  });

  test ("Steam's absence is told", async () =>
  {
    const f = make_fake ({steam: null});

    expect (settled (await make_find_missing (f.deps) (menu, sig, () => {})))
      .toEqual ({missing: "none", steam: "none"});
  });
});

describe ("finish", () =>
{
  const pending: installation = {
    ...installed,
    shortcuts: {wanted: all, pending: true},
  };

  test ("makes the shortcuts, then commits them made", async () =>
  {
    const f = make_fake ();
    const v = settled (await make_finish (f.deps) (pending, sig, () => {}));

    expect (v).toEqual ({...pending,
                         shortcuts: {wanted: all, pending: false}});
    expect (f.calls).toEqual ([
      "remove - -",
      `make desktop menu ${installed.root}`,
      `add ${installed.root}`,
      "commit desktop menu steam made",
    ]);
  });

  test ("leaves the library alone without the Steam entries", async () =>
  {
    const f = make_fake ();
    const i: installation = {...pending,
                             shortcuts: {wanted: menu, pending: true}};

    await make_finish (f.deps) (i, sig, () => {});

    expect (f.calls.filter ((c) => c.includes ("library") ||
                                   c.startsWith ("add"))).toEqual ([]);
  });

  test ("a Steam that won't exit is XI-6001, uncommitted", async () =>
  {
    const f = make_fake ({library: {kind: "steam_running"}});

    expect (settled (await make_finish (f.deps) (pending, sig, () => {})))
      .toEqual ({code: "XI-6001", class: "other"});
    expect (f.calls.some ((c) => c.startsWith ("commit"))).toBe (false);
  });

  test ("refused access is XI-6002, uncommitted", async () =>
  {
    const f = make_fake ({library: {kind: "access_refused"}});

    expect (settled (await make_finish (f.deps) (pending, sig, () => {})))
      .toEqual ({code: "XI-6002", class: "other"});
    expect (f.calls.some ((c) => c.startsWith ("commit"))).toBe (false);
  });

  test.each ([
    {what: "a shortcut that can't be made",
     o:    {make_error: Object.assign (new Error ("x"), {code: "EACCES"})}},
    {what: "a commit that fails",
     o:    {commit: (): commit_result =>
       ({kind: "failed", error: Object.assign (new Error ("x"),
                                               {code: "EACCES"})})}},
  ]) ("$what fails, classified", async ({o}) =>
  {
    expect (settled (await make_finish (make_fake (o).deps) (pending, sig,
                                                             () => {})))
      .toEqual ({code: "XI-3001", class: "other"});
  });
});

describe ("change_shortcuts", () =>
{
  const was: installation = {
    ...installed,
    shortcuts: {wanted: {desktop: true, menu: false, steam: true},
                pending: false},
  };

  test ("commits the choice, changes, then commits it made", async () =>
  {
    const f = make_fake ();
    const v = settled (await make_change_shortcuts (f.deps) (
      {installation: was, choice: menu}, sig, () => {}));

    expect (v).toEqual ({...was, shortcuts: {wanted: menu, pending: false}});
    expect (f.calls).toEqual ([
      "commit - menu - pending",
      "remove desktop -",
      `make - menu ${installed.root}`,
      `remove library ${installed.root}`,
      "commit - menu - made",
    ]);
  });

  test ("a place that stays off is left alone", async () =>
  {
    const f = make_fake ();
    const off: installation = {
      ...installed,
      shortcuts: {wanted: menu, pending: false},
    };

    await make_change_shortcuts (f.deps) (
      {installation: off, choice: {...menu, steam: true}}, sig, () => {});

    expect (f.calls).toContain ("remove - -");
    expect (f.calls.some ((c) => c.startsWith ("remove library")))
      .toBe (false);
  });

  test ("a first commit that fails changes nothing", async () =>
  {
    const f = make_fake ({commit: (): commit_result =>
      ({kind: "failed", error: new Error ("x")})});

    const v = settled (await make_change_shortcuts (f.deps) (
      {installation: was, choice: menu}, sig, () => {}));

    expect (v).toEqual ({code: "XI-0000", class: "other"});
    expect (f.calls).toEqual (["commit - menu - pending"]);
  });

  test ("a change that fails leaves the choice pending", async () =>
  {
    const f = make_fake ({library: {kind: "steam_running"}});

    await make_change_shortcuts (f.deps) (
      {installation: was, choice: all}, sig, () => {});

    expect (f.calls.filter ((c) => c.startsWith ("commit"))).toEqual (
      ["commit desktop menu steam pending"]);
  });
});
