import {
  expect,
  test,
} from "vitest";

import {
  semantic_version,
} from "../../../tools/version.mts";

test.each ([
  "0.1.0",
  "1.0.0",
  "10.20.30",
  "1.0.0-alpha",
  "1.0.0-alpha.1",
  "1.0.0-0.3.7",
  "1.0.0-x.7.z.92",
  "1.0.0-alpha+001",
  "1.0.0+20130313144700",
  "1.0.0-beta+exp.sha.5114f85",
  "1.0.0--1",
]) ("%s is a version", (v) =>
{
  expect (semantic_version (v)).toBe (true);
});

test.each ([
  "",
  "1",
  "1.0",
  "v1.0.0",
  "01.0.0",
  "1.00.0",
  "1.0.0-01",
  "1.0.0-",
  "1.0.0-alpha..1",
  "1.0.0+",
  "1.0.0 ",
  "1.0.0.0",
]) ("%j isn't", (v) =>
{
  expect (semantic_version (v)).toBe (false);
});
