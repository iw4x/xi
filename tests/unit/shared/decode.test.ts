import {
  expect,
  test,
} from "vitest";

import {
  exact,
  exact_optional,
  try_flag,
  try_plain,
  try_text,
} from "../../../xi/shared/decode";

function
make_inherited (): Readonly<Record<string, unknown>>
{
  const v = {};
  Object.setPrototypeOf (v, {a: 1});
  return v;
}

// try_plain ()
//
test ("an ordinary object is a record, the same object", () =>
{
  const v = {a: 1};
  expect (try_plain (v)).toBe (v);
});

test ("an object without a prototype is a record", () =>
{
  const v = {a: 1};
  Object.setPrototypeOf (v, null);

  expect (try_plain (v)).toBe (v);
});

interface entry
{
  readonly name:  string;
  readonly value: unknown;
}

const not_records: readonly entry[] = [
  {name: "null",                     value: null},
  {name: "undefined",                value: undefined},
  {name: "a number",                 value: 1},
  {name: "a string",                 value: "a"},
  {name: "an array",                 value: [1]},
  {name: "a map",                    value: new Map ([["a", 1]])},
  {name: "a date",                   value: new Date (0)},
  {name: "a typed array",            value: new Uint8Array (1)},
  {name: "an object of a class",     value: new (class {a = 1;}) ()},
  {name: "an object with a parent",  value: make_inherited ()},
];

test.each (not_records) ("$name isn't a record", (e) =>
{
  expect (try_plain (e.value)).toBeNull ();
});

// exact ()
//
function
make_hidden (): Readonly<Record<string, unknown>>
{
  const v = {a: 1};
  Object.defineProperty (v, "b", {value: 2, enumerable: false});
  return v;
}

interface shape
{
  readonly name:     string;
  readonly value:    Readonly<Record<string, unknown>>;
  readonly fields:   readonly string[];
  readonly expected: boolean;
}

const shapes: readonly shape[] = [
  {name: "the fields",
   value: {a: 1},                     fields: ["a"],      expected: true},
  {name: "no fields",
   value: {},                         fields: [],         expected: true},
  {name: "a missing field",
   value: {a: 1},                     fields: ["a", "b"], expected: false},
  {name: "an extra field",
   value: {a: 1, b: 2},               fields: ["a"],      expected: false},
  {name: "another field",
   value: {b: 1},                     fields: ["a"],      expected: false},
  {name: "a symbol field",
   value: {a: 1, [Symbol ("b")]: 2},  fields: ["a"],      expected: false},
  {name: "a non-enumerable field",
   value: make_hidden (),             fields: ["a"],      expected: false},
  {name: "an inherited field",
   value: make_inherited (),          fields: ["a"],      expected: false},
];

test.each (shapes) ("$name", (e) =>
{
  expect (exact (e.value, e.fields)).toBe (e.expected);
});

// exact_optional ()
//
interface optional_shape
{
  readonly name:     string;
  readonly value:    Readonly<Record<string, unknown>>;
  readonly expected: boolean;
}

const optional_shapes: readonly optional_shape[] = [
  {name: "without the optional field", value: {a: 1},        expected: true},
  {name: "with the optional field",    value: {a: 1, b: 2},  expected: true},
  {name: "without a required field",   value: {b: 2},        expected: false},
  {name: "with an unknown field",      value: {a: 1, c: 3},  expected: false},
  {name: "with a symbol field",
   value: {a: 1, [Symbol ("b")]: 2},                         expected: false},
  {name: "with an inherited field",
   value: make_inherited (),                                 expected: false},
];

test.each (optional_shapes) ("a record $name", (e) =>
{
  expect (exact_optional (e.value, ["a"], ["b"])).toBe (e.expected);
});

// try_text ()
//
test.each (["a", " ", " a ", "\u00e9", "e\u0301", "a\u0000b"]) (
  "the string %j is kept as it is",
  (s) =>
  {
    expect (try_text (s)).toBe (s);
  });

const not_texts: readonly entry[] = [
  {name: "an empty string",  value: ""},
  {name: "a boxed string",   value: new String ("a")},
  {name: "a number",         value: 1},
  {name: "null",             value: null},
];

test.each (not_texts) ("$name isn't text", (e) =>
{
  expect (try_text (e.value)).toBeNull ();
});

// try_flag ()
//
test.each ([true, false]) ("%s is a flag", (b) =>
{
  expect (try_flag (b)).toBe (b);
});

const not_flags: readonly entry[] = [
  {name: "1",                 value: 1},
  {name: "0",                 value: 0},
  {name: "\"true\"",          value: "true"},
  {name: "\"false\"",         value: "false"},
  {name: "a boxed boolean",   value: new Boolean (true)},
  {name: "null",              value: null},
];

test.each (not_flags) ("$name isn't a flag", (e) =>
{
  expect (try_flag (e.value)).toBeNull ();
});
