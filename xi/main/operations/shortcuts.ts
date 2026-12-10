import {
  classify_error,
} from "./classify";

import type {
  failure,
  shortcut_choice,
} from "../../shared/view";

import type {
  desktop_shortcuts,
  find_missing_value,
  installation,
  library_result,
  operation,
  steam_library,
  store,
} from "../core/contract";

// The operations on the shortcuts: looking for missing ones, making the
// installation's (finishing it), and changing its choice.
//
// Making and changing them aren't cancellable, since the Steam library's
// change takes Steam down and must bring it back, so they ignore their
// signal. The search is short and disposable, and ignores it too.
//

export interface shortcuts_deps
{
  readonly shortcuts:       desktop_shortcuts;
  readonly library:         steam_library;
  readonly find_steam_root: () => Promise<string | null>;
  readonly store:           store;
}

type failed = {readonly kind: "failed"; readonly failure: failure};

function
fail (e: unknown): failed
{
  return {kind: "failed", failure: classify_error (e)};
}

const steam_running: failed = {
  kind:    "failed",
  failure: {code: "XI-6001", class: "other"},
};

export function
make_find_missing (
  deps: shortcuts_deps
): operation<shortcut_choice, find_missing_value, never, failure>
{
  return async (choice) =>
  {
    try
    {
      const steam_installed = (await deps.find_steam_root ()) !== null;

      const missing =
        (await deps.shortcuts.missing (choice)) ||
        (choice.steam && steam_installed && await deps.library.missing ());

      return {
        kind:  "done",
        value: {missing: missing ? "some" : "none", steam_installed},
      };
    }
    catch (e)
    {
      return fail (e);
    }
  };
}

const none: shortcut_choice = {desktop: false, menu: false, steam: false};

// Remove the shortcuts of the places turned off, and make those of the
// choice, all for the installation at root. Return a failure, null if there
// was none.
//
// Note that a place the user didn't choose is left alone unless it is
// turned off: the launcher may have put shortcuts there, which we didn't
// make.
//
async function
apply (deps: shortcuts_deps,
       root: string,
       choice: shortcut_choice,
       off: shortcut_choice): Promise<failed | null>
{
  try
  {
    await deps.shortcuts.remove (off);
    await deps.shortcuts.make (root, choice);

    let r: library_result = {kind: "done"};

    if (choice.steam)
      r = await deps.library.add (root);
    else if (off.steam)
      r = await deps.library.remove ();

    return r.kind === "done" ? null : steam_running;
  }
  catch (e)
  {
    return fail (e);
  }
}

// Commit the record of the installation, returning a failure, null if
// there was none.
//
async function
commit (deps: shortcuts_deps, i: installation): Promise<failed | null>
{
  const r = await deps.store.commit ({version: 2, installation: i});
  return r.kind === "done" ? null : fail (r.error);
}

export function
make_finish (
  deps: shortcuts_deps
): operation<installation, installation, never, failure>
{
  return async (i) =>
  {
    const f = await apply (deps, i.root, i.shortcuts.wanted, none);

    if (f !== null)
      return f;

    const done: installation = {
      ...i,
      shortcuts: {wanted: i.shortcuts.wanted, pending: false},
    };

    return (await commit (deps, done)) ?? {kind: "done", value: done};
  };
}

export interface change_shortcuts_input
{
  readonly installation: installation;
  readonly choice:       shortcut_choice;
}

export function
make_change_shortcuts (
  deps: shortcuts_deps
): operation<change_shortcuts_input, installation, never, failure>
{
  return async (x) =>
  {
    // Commit the new choice before changing anything, still to be made, so
    // that an interruption leaves the next start to make it.
    //
    const changing: installation = {
      ...x.installation,
      shortcuts: {wanted: x.choice, pending: true},
    };

    const c = await commit (deps, changing);

    if (c !== null)
      return c;

    const was = x.installation.shortcuts.wanted;
    const off: shortcut_choice = {
      desktop: was.desktop && !x.choice.desktop,
      menu:    was.menu && !x.choice.menu,
      steam:   was.steam && !x.choice.steam,
    };

    const f = await apply (deps, changing.root, x.choice, off);

    if (f !== null)
      return f;

    const done: installation = {
      ...changing,
      shortcuts: {wanted: x.choice, pending: false},
    };

    return (await commit (deps, done)) ?? {kind: "done", value: done};
  };
}
