import type {
  failure,
} from "../../shared/view";

import type {
  cdn_error,
  steam_error,
  tree_error,
} from "../core/contract";

// Classifying what went wrong into the failure that the user sees, which
// operations do at their boundary.
//

// The file system codes that say something the user can act on. Node maps
// Windows' sharing violation, which is what a file that IW4x has open
// gives, to EBUSY.
//
const file_errors: readonly (readonly [string, failure])[] = [
  ["ENOSPC", {code: "XI-3000", class: "no_space"}],
  ["EDQUOT", {code: "XI-3000", class: "no_space"}],
  ["EACCES", {code: "XI-3001", class: "other"}],
  ["EPERM",  {code: "XI-3001", class: "other"}],
  ["EROFS",  {code: "XI-3001", class: "other"}],
  ["EBUSY",  {code: "XI-3003", class: "in_use"}],
];

// Return the failure for an error that a file system call threw: by its
// code when it has one, and XI-0000 when it isn't an error with a code.
//
export function
classify_error (e: unknown): failure
{
  const code = e instanceof Error && "code" in e && typeof e.code === "string"
    ? e.code
    : null;

  if (code === null)
    return {code: "XI-0000", class: "other"};

  return file_errors.find (([c]) => c === code)?.[1] ??
         {code: "XI-3002", class: "other"};
}

// Return the failure for a CDN error. An aborted request is a cancellation
// and never a failure, which the operation deals with before it gets here.
//
export function
classify_cdn (e: Exclude<cdn_error, {readonly kind: "aborted"}>): failure
{
  switch (e.kind)
  {
    case "network": return {code: "XI-4000", class: "network"};
    case "invalid": return {code: "XI-4001", class: "other"};
    case "corrupt": return {code: "XI-4002", class: "other"};
    case "status":  return {code: "XI-4003", class: "other"};
  }
}

// Return the failure for a tree error.
//
export function
classify_tree (e: tree_error): failure
{
  switch (e.kind)
  {
    case "link":    return {code: "XI-3004", class: "other"};
    case "blocked": return {code: "XI-3005", class: "other"};
    case "io":      return classify_error (e.cause);
  }
}

// Return the failure of a call through a Steam session: Steam refused
// with its EResult, a depot chunk kept failing its check, and otherwise
// Steam couldn't be reached.
//
export function
classify_steam (e: steam_error): failure
{
  switch (e.kind)
  {
    case "eresult":
      return {code:  `XI-1${String (e.eresult).padStart (3, "0")}`,
              class: "other"};
    case "corrupt":
      return {code: "XI-2002", class: "other"};
    case "timeout":
    case "other":
      return {code: "XI-2000", class: "network"};
  }
}
