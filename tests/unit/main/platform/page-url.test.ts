import {
  expect,
  test,
} from "vitest";

import {
  to_url,
  same_page,
} from "../../../../xi/main/platform/page-url";

test.each ([
  {what:     "a Linux path",
   entry:    "file:///opt/xi/resources/app.asar/.webpack/renderer/index.html",
   windows:  false,
   expected: "file:///opt/xi/resources/app.asar/.webpack/renderer/index.html"},
  {what:     "a Linux path with a space",
   entry:    "file:///home/a b/xi/index.html",
   windows:  false,
   expected: "file:///home/a%20b/xi/index.html"},
  {what:     "a Windows path",
   entry:    "file://C:\\Users\\a\\AppData\\Local\\xi\\current\\index.html",
   windows:  true,
   expected: "file:///C:/Users/a/AppData/Local/xi/current/index.html"},
  {what:     "a path with '#' and '%'",
   entry:    "file:///home/a#1/50%/index.html",
   windows:  false,
   expected: "file:///home/a%231/50%25/index.html"},
  {what:     "the dev server",
   entry:    "http://localhost:3000/main_window/index.html",
   windows:  false,
   expected: "http://localhost:3000/main_window/index.html"},
] as const) ("the page's URL from $what", ({entry, windows, expected}) =>
{
  expect (to_url (entry, windows).href).toBe (expected);
});

test ("the page is recognized from what Chromium reports", () =>
{
  const p = to_url ("file://C:\\Users\\a b\\xi\\index.html", true);

  expect (same_page ("file:///C:/Users/a%20b/xi/index.html", p)).toBe (true);
  expect (same_page ("file:///C:/Users/a%20b/xi/index.html#x", p)).toBe (true);
});

test.each ([
  "file:///C:/Users/a%20b/xi/other.html",
  "https://example.com/C:/Users/a%20b/xi/index.html",
  "file:///C:/Users/a%zz/xi/index.html",
  "about:blank",
  "not a url",
]) ("%s isn't the page", (u) =>
{
  const p = to_url ("file://C:\\Users\\a b\\xi\\index.html", true);

  expect (same_page (u, p)).toBe (false);
});
