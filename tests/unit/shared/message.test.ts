import {
  expect,
  test,
} from "vitest";

import {
  try_parse_message,
} from "../../../xi/shared/message";

test ("a message decodes", () =>
{
  const v = {generation: 3, intent: {kind: "pause"}};
  expect (try_parse_message (v)).toEqual (v);
});

test ("generation 0 decodes", () =>
{
  const v = {generation: 0, intent: {kind: "begin"}};
  expect (try_parse_message (v)).toEqual (v);
});

interface refusal
{
  readonly name:  string;
  readonly value: unknown;
}

const intent = {kind: "begin"};

const refused: readonly refusal[] = [
  {name: "null",                     value: null},
  {name: "an array",                 value: [0, intent]},
  {name: "no generation",            value: {intent}},
  {name: "no intent",                value: {generation: 0}},
  {name: "an extra field",
   value: {generation: 0, intent, origin: "x"}},
  {name: "a negative generation",    value: {generation: -1, intent}},
  {name: "a fractional generation",  value: {generation: 1.5, intent}},
  {name: "a NaN generation",         value: {generation: Number.NaN, intent}},
  {name: "an infinite generation",   value: {generation: Infinity, intent}},
  {name: "an unsafe generation",     value: {generation: 2 ** 53, intent}},
  {name: "a string generation",      value: {generation: "0", intent}},
  {name: "an invalid intent",
   value: {generation: 0, intent: {kind: "x"}}},
];

test.each (refused) ("$name is refused", (r) =>
{
  expect (try_parse_message (r.value)).toBeNull ();
});
