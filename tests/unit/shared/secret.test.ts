import {
  inspect,
} from "node:util";

import {
  expect,
  test,
} from "vitest";

import {
  secret,
} from "../../../xi/shared/secret";

const password = "hunter2";

test ("reveal gives the value", () =>
{
  expect (new secret (password).reveal ()).toBe (password);
});

test ("a string conversion is redacted", () =>
{
  const s = new secret (password);

  expect (String (s)).toBe ("[redacted]");
  expect (s.toString ()).toBe ("[redacted]");
});

test ("JSON is redacted, also inside an object", () =>
{
  const j = JSON.stringify ({kind: "sign_in", password: new secret (password)});

  expect (j).toBe ('{"kind":"sign_in","password":"[redacted]"}');
  expect (j).not.toContain (password);
});

test ("inspection is redacted, also inside an object", () =>
{
  const s = inspect ({password: new secret (password)}, {showHidden: true});

  expect (s).toContain ("[redacted]");
  expect (s).not.toContain (password);
});

test ("the value isn't an enumerable property", () =>
{
  const s = new secret (password);

  expect (Object.keys (s)).toEqual ([]);
  expect (Object.values (s)).not.toContain (password);
});

test ("a structured clone doesn't carry the value", () =>
{
  const c: unknown = structuredClone ({password: new secret (password)});

  expect (JSON.stringify (c)).not.toContain (password);
  expect (inspect (c, {showHidden: true})).not.toContain (password);
});
