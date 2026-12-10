import {
  expect,
  test,
} from "vitest";

import {
  escape_value,
  quote_argument,
} from "../../../../xi/main/platform/desktop-entry";

test.each ([
  {value: "a\\b",     escaped: "a\\\\b"},
  {value: "a\nb\tc",  escaped: "a\\nb\\tc"},
  {value: " lead",    escaped: "\\slead"},
  {value: "in side",  escaped: "in side"},
]) ("$value is escaped as $escaped", ({value, escaped}) =>
{
  expect (escape_value (value)).toBe (escaped);
});

test.each ([
  {arg: "/a b/xi",   quoted: '"/a b/xi"'},
  {arg: 'say "$x"',  quoted: '"say \\"\\$x\\""'},
  {arg: "100%",      quoted: '"100%%"'},
  {arg: "a`b\\c",    quoted: '"a\\`b\\\\c"'},
]) ("$arg is quoted as $quoted", ({arg, quoted}) =>
{
  expect (quote_argument (arg)).toBe (quoted);
});
