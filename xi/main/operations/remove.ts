import {
  rm,
} from "node:fs/promises";

import {
  classify_error,
  classify_tree,
} from "./classify";

import type {
  failure,
} from "../../shared/view";

import type {
  credential_store,
  desktop_shortcuts,
  installation,
  operation,
  steam_library,
  store,
  tree,
} from "../core/contract";

// Remove the installation and what Xi made for it, in an order where
// stopping halfway leaves the most to retry: first what starts IW4x (the
// shortcuts and the library's entries), then the installation, then our
// icons, and last the record. Each step is idempotent, so a retry removes
// again. It isn't cancellable, and ignores its signal.
//

export interface remove_deps
{
  readonly shortcuts:   desktop_shortcuts;
  readonly library:     steam_library;
  readonly store:       store;
  readonly credentials: credential_store;
  readonly make_tree:   (root: string) => tree;

  // The clients' icons, in Xi's data directory.
  //
  readonly icons: string;
}

export interface remove_input
{
  readonly installation: installation;
  readonly settings:     boolean;
}

type failed = {readonly kind: "failed"; readonly failure: failure};

function
fail (e: unknown): failed
{
  return {kind: "failed", failure: classify_error (e)};
}

export function
make_remove (
  deps: remove_deps
): operation<remove_input, null, never, failure>
{
  return async (x) =>
  {
    // Remove what starts IW4x.
    //
    try
    {
      await deps.shortcuts.remove ({desktop: true, menu: true});

      if ((await deps.library.remove ()).kind !== "done")
        return {kind: "failed", failure: {code: "XI-6001", class: "other"}};
    }
    catch (e)
    {
      return fail (e);
    }

    // Remove the installation, which the tree refuses for a directory that
    // isn't one.
    //
    const r = await deps.make_tree (x.installation.root).remove_all ();

    if (r.kind === "failed")
      return {kind: "failed", failure: classify_tree (r.error)};

    try
    {
      await rm (deps.icons, {recursive: true, force: true});
    }
    catch (e)
    {
      return fail (e);
    }

    // Forget the installation, and with the settings, the saved token.
    //
    const c = await deps.store.commit ({version: 2, installation: null});

    if (c.kind === "failed")
      return fail (c.error);

    if (x.settings)
    {
      const t = await deps.credentials.remove ();

      if (t.kind === "failed")
        return fail (t.error);
    }

    return {kind: "done", value: null};
  };
}
