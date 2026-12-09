import {
  expect as check,
  test,
} from "vitest";

import {
  contract_error,
  expect,
  unreachable,
} from "../../../xi/shared/contract-error";

test ("expect does nothing when the condition holds", () =>
{
  check (() => {expect (true, "true");}).not.toThrow ();
});

test ("expect throws contract_error naming what it expected", () =>
{
  check (() => {expect (false, "one live mutating operation");})
    .toThrow (new contract_error ("one live mutating operation"));
});

test ("contract_error is named", () =>
{
  check (new contract_error ("x").name).toBe ("contract_error");
  check (new contract_error ("x")).toBeInstanceOf (Error);
});

// A value that the type says can't exist, as one could come from a cast at
// a boundary.
//
type kind = "a" | "b";

function
to_label (k: kind): string
{
  switch (k)
  {
    case "a": return "A";
    case "b": return "B";
    default:  return unreachable (k);
  }
}

// A faulty boundary, which lets any value through as a kind.
//
function
faulty (v: unknown): v is kind
{
  return v !== undefined;
}

test ("unreachable throws contract_error", () =>
{
  const v: unknown = "c";

  if (!faulty (v))
    throw new Error ("unexpected");

  check (() => to_label (v)).toThrow (contract_error);
});
