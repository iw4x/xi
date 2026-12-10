import {
  mkdir,
} from "node:fs/promises";

import {
  dirname,
} from "node:path";

import {
  classify_error,
} from "./classify";

import {
  node_atomic_ops,
  replace_file,
} from "../platform/atomic-file";

import {
  escape_value,
  quote_argument,
} from "../platform/desktop-entry";

import type {
  atomic_ops,
} from "../platform/atomic-file";

import type {
  failure,
} from "../../shared/view";

import type {
  logger,
  operation,
  outcome,
} from "../core/contract";

// Install Xi from the AppImage it runs from, on Linux, and hand over to
// the installed copy: copy the AppImage to where the installed Xi lives,
// give it a desktop entry and an icon, and start it. Starting it releases
// our single-instance lock, which the copy needs. Neither operation is
// cancellable, and both are idempotent, so repairing is installing again.
//

export interface hand_over_deps
{
  // Start the installed Xi, resolving once it has started and rejecting
  // when it can't (with our lock held again).
  //
  readonly start: () => Promise<void>;
  readonly log:   logger;
}

export interface install_xi_deps extends hand_over_deps
{
  readonly source:      string;          // The AppImage we run from.
  readonly destination: string;          // The installed Xi.
  readonly icon:        Uint8Array;      // Xi's icon, a PNG.
  readonly icon_file:   string;
  readonly entry_file:  string;          // Xi's desktop entry.

  // Copy a file with the mode given and flush the copy (copy_synced ()).
  //
  readonly copy: (from: string, to: string, mode: number) => Promise<void>;
  readonly ops?: atomic_ops;
}

const not_started: failure = {code: "XI-7000", class: "other"};

async function
start_xi (deps: hand_over_deps): Promise<outcome<null, failure>>
{
  try
  {
    await deps.start ();
    return {kind: "done", value: null};
  }
  catch (e)
  {
    deps.log.error ("unable to start the installed xi", e);
    return {kind: "failed", failure: not_started};
  }
}

export function
make_hand_over (
  deps: hand_over_deps
): operation<null, null, never, failure>
{
  return () => start_xi (deps);
}

export function
make_install_xi (
  deps: install_xi_deps
): operation<null, null, never, failure>
{
  const ops = deps.ops ?? node_atomic_ops;

  return async () =>
  {
    try
    {
      // Copy the AppImage the way a file is replaced: to a temporary file
      // beside the installed one, then renamed over it.
      //
      const dir = dirname (deps.destination);
      const tmp = `${deps.destination}.tmp`;

      await mkdir (dir, {recursive: true});
      await deps.copy (deps.source, tmp, 0o755);
      await ops.rename (tmp, deps.destination);
      await ops.sync_directory (dir);

      // Write the icon, then the entry that names it.
      //
      const entry = [
        "[Desktop Entry]",
        "Type=Application",
        "Version=1.5",
        "Name=Xi",
        "Comment=Installs IW4x and keeps it up to date",
        `Exec=${escape_value (quote_argument (deps.destination))}`,
        `Icon=${escape_value (deps.icon_file)}`,
        "Terminal=false",
        "Categories=Game;",
        "",
      ].join ("\n");

      await mkdir (dirname (deps.icon_file), {recursive: true});
      await replace_file (deps.icon_file, deps.icon, ops, 0o644);

      await mkdir (dirname (deps.entry_file), {recursive: true});
      await replace_file (deps.entry_file, entry, ops, 0o644);
    }
    catch (e)
    {
      return {kind: "failed", failure: classify_error (e)};
    }

    return start_xi (deps);
  };
}
