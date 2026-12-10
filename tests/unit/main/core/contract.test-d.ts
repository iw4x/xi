import {
  expectTypeOf,
  test,
} from "vitest";

import type {
  op_id,
} from "../../../../xi/main/core/contract";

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
