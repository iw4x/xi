import {
  expectTypeOf,
  test,
} from "vitest";

import type {
  op_id,
} from "../../../../xi/main/core/contract";

// Type-level tests, which tsc checks with the rest of the tests (vitest only
// runs the *.test.ts files): a false assertion here is a type error.
//
// The class is part of an operation's id, so an effect that only takes a
// disposable id (abandoning) can't be given a mutating one, and an effect
// that takes any id (cancelling) can be given both.
//
test ("a mutating id isn't a disposable one", () =>
{
  expectTypeOf<op_id<"mutating">> ().not.toExtend<op_id<"disposable">> ();
  expectTypeOf<op_id<"disposable">> ().not.toExtend<op_id<"mutating">> ();
});

test ("both are ids", () =>
{
  expectTypeOf<op_id<"mutating">> ().toExtend<op_id> ();
  expectTypeOf<op_id<"disposable">> ().toExtend<op_id> ();
});

test ("an id isn't a number", () =>
{
  expectTypeOf<number> ().not.toExtend<op_id> ();
});
