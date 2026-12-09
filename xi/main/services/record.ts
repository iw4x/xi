import {
  try_parse_array,
  try_parse_build,
  try_parse_component,
} from "../../shared/content";

import {
  exact,
  try_flag,
  try_plain,
  try_text,
} from "../../shared/decode";

import {
  try_channel,
} from "../../shared/intent";

import type {
  history_entry,
} from "../../shared/content";

import type {
  shortcut_choice,
} from "../../shared/view";

import type {
  depot_plan,
  installation,
  installation_shortcuts,
  record,
  target,
  target_build,
} from "../core/contract";

// The installation record as state.json holds it: JSON with the record's
// fields under their own names. Decoding is total and exact, the same as
// for the renderer's messages: every field is checked, and a field we
// don't know makes the whole document invalid.
//

// The schema version we write and read.
//
const version = 2;

// Return the record as JSON.
//
export function
format_record (r: record): string
{
  return JSON.stringify (r, null, 2) + "\n";
}

// Return true if the document is a record of a newer schema than ours,
// which is the case when its version is an integer above ours, whatever
// else it holds.
//
export function
newer_record (v: unknown): boolean
{
  const o = try_plain (v);

  if (o === null || !Object.hasOwn (o, "version"))
    return false;

  const n = o["version"];
  return Number.isSafeInteger (n) && typeof n === "number" && n > version;
}

// Try to decode a record, returning null if the value isn't one of ours.
//
export function
try_parse_record (v: unknown): record | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["version", "installation"]))
    return null;

  if (o["version"] !== version)
    return null;

  const i = o["installation"];

  if (i === null)
    return {version, installation: null};

  const r = try_parse_installation (i);
  return r === null ? null : {version, installation: r};
}

function
try_parse_installation (v: unknown): installation | null
{
  const o = try_plain (v);

  if (o === null ||
      !exact (o, ["root", "target", "depots", "phase", "retry_at_ms",
                  "installed", "shortcuts"]))
    return null;

  const root        = try_text (o["root"]);
  const tg          = try_parse_target (o["target"]);
  const depots      = try_parse_array (o["depots"], try_parse_depot);
  const phase       = o["phase"];
  const retry_at_ms = o["retry_at_ms"] === null
    ? null
    : try_count (o["retry_at_ms"]);
  const installed   = o["installed"] === null
    ? null
    : try_parse_target (o["installed"]);
  const shortcuts   = try_parse_shortcuts (o["shortcuts"]);

  if (root === null                                     ||
      tg === null                                       ||
      depots === null                                   ||
      (phase !== "installing" && phase !== "installed") ||
      (o["retry_at_ms"] !== null && retry_at_ms === null) ||
      (o["installed"] !== null && installed === null)   ||
      shortcuts === null)
    return null;

  return {root, target: tg, depots, phase, retry_at_ms, installed, shortcuts};
}

function
try_parse_target (v: unknown): target | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["channel", "hold", "builds", "version"]))
    return null;

  const channel = try_channel (o["channel"]);
  const hold    = o["hold"] === null ? null : try_parse_held (o["hold"]);
  const builds  = try_parse_array (o["builds"], try_parse_target_build);
  const ver     = try_text (o["version"]);

  if (channel === null                        ||
      (o["hold"] !== null && hold === null)   ||
      builds === null                         ||
      ver === null)
    return null;

  return {channel, hold, builds, version: ver};
}

function
try_parse_target_build (v: unknown): target_build | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["component", "build"]))
    return null;

  const component = try_parse_component (o["component"]);
  const build     = try_parse_build (o["build"]);

  return component === null || build === null ? null : {component, build};
}

// A held release, as the history gave it.
//
function
try_parse_held (v: unknown): history_entry | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["build", "version", "date_ms", "commit"]))
    return null;

  const build   = try_parse_build (o["build"]);
  const ver     = try_text (o["version"]);
  const date_ms = try_count (o["date_ms"]);
  const commit  = o["commit"] === null ? null : try_text (o["commit"]);

  if (build === null                          ||
      ver === null                            ||
      date_ms === null                        ||
      (o["commit"] !== null && commit === null))
    return null;

  return {build, version: ver, date_ms, commit};
}

function
try_parse_depot (v: unknown): depot_plan | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["depot", "manifest", "size"]))
    return null;

  const depot    = try_count (o["depot"]);
  const manifest = try_text (o["manifest"]);
  const size     = try_count (o["size"]);

  return depot === null || manifest === null || size === null
    ? null
    : {depot, manifest, size};
}

function
try_parse_shortcuts (v: unknown): installation_shortcuts | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["wanted", "pending"]))
    return null;

  const wanted  = try_parse_choice (o["wanted"]);
  const pending = try_flag (o["pending"]);

  return wanted === null || pending === null ? null : {wanted, pending};
}

function
try_parse_choice (v: unknown): shortcut_choice | null
{
  const o = try_plain (v);

  if (o === null || !exact (o, ["desktop", "menu", "steam"]))
    return null;

  const desktop = try_flag (o["desktop"]);
  const menu    = try_flag (o["menu"]);
  const steam   = try_flag (o["steam"]);

  return desktop === null || menu === null || steam === null
    ? null
    : {desktop, menu, steam};
}

// Return the value if it is a non-negative safe integer (a count, a size,
// a time since the epoch), and null otherwise.
//
function
try_count (v: unknown): number | null
{
  return typeof v === "number" && Number.isSafeInteger (v) && v >= 0
    ? v
    : null;
}
