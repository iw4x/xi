import {
  expect,
  test,
} from "vitest";

import {
  classify_cdn,
  classify_error,
  classify_steam,
  classify_tree,
} from "../../../../xi/main/operations/classify";

function
errno (code: string): Error
{
  return Object.assign (new Error (code), {code});
}

test.each ([
  {code: "ENOSPC",  failure: {code: "XI-3000", class: "no_space"}},
  {code: "EDQUOT",  failure: {code: "XI-3000", class: "no_space"}},
  {code: "EACCES",  failure: {code: "XI-3001", class: "other"}},
  {code: "EPERM",   failure: {code: "XI-3001", class: "other"}},
  {code: "EROFS",   failure: {code: "XI-3001", class: "other"}},
  {code: "EBUSY",   failure: {code: "XI-3003", class: "in_use"}},
  {code: "EIO",     failure: {code: "XI-3002", class: "other"}},
]) ("$code is $failure.code", ({code, failure}) =>
{
  expect (classify_error (errno (code))).toEqual (failure);
});

test.each ([
  {what: "an error without a code", e: new Error ("x")},
  {what: "a code that isn't a string", e: Object.assign (new Error ("x"),
                                                         {code: 28})},
  {what: "a string",                e: "ENOSPC"},
  {what: "an object with a code",   e: {code: "ENOSPC"}},
]) ("$what is XI-0000", ({e}) =>
{
  expect (classify_error (e).code).toBe ("XI-0000");
});

test ("CDN errors", () =>
{
  expect (classify_cdn ({kind: "network", cause: null})).toEqual (
    {code: "XI-4000", class: "network"});
  expect (classify_cdn ({kind: "invalid", what: "x"}).code).toBe ("XI-4001");
  expect (classify_cdn ({kind: "corrupt"}).code).toBe ("XI-4002");
  expect (classify_cdn ({kind: "status", status: 403}).code).toBe (
    "XI-4003");
});

test ("tree errors", () =>
{
  expect (classify_tree ({kind: "link", path: "x"}).code).toBe ("XI-3004");
  expect (classify_tree ({kind: "blocked", path: "x"}).code).toBe (
    "XI-3005");
  expect (classify_tree ({kind: "io", code: "EBUSY",
                          cause: errno ("EBUSY")})).toEqual (
    {code: "XI-3003", class: "in_use"});
});

test ("Steam errors", () =>
{
  expect (classify_steam ({kind: "eresult", eresult: 43})).toEqual (
    {code: "XI-1043", class: "other"});
  expect (classify_steam ({kind: "corrupt"}).code).toBe ("XI-2002");
  expect (classify_steam ({kind: "timeout"})).toEqual (
    {code: "XI-2000", class: "network"});
  expect (classify_steam ({kind: "other", cause: null}).code).toBe (
    "XI-2000");
});
