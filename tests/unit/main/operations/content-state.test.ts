import {
  expect,
  test,
} from "vitest";

import {
  format_content,
  format_journal,
  try_parse_content,
  try_parse_journal,
} from "../../../../xi/main/operations/content-state";

const digest = "a".repeat (64);

const content = JSON.stringify ({
  version: 1,
  files:   [{path: "iw4x.exe", size: 5, sha256: digest, mtime_ms: 17}],
});

const journal = JSON.stringify ({
  version: 1,
  done:    1,
  steps:   [
    {kind: "move", from: "a", to: "b"},
    {kind: "remove_file", path: "c"},
    {kind: "remove_directory", path: "d/"},
    {kind: "place", sha256: digest, to: "e", executable: true},
    {kind: "copy", from: "e", to: "f", executable: false},
    {kind: "mode", to: "g", executable: true},
  ],
  content: [{path: "e", size: 5, sha256: digest}],
});

test ("content.json round-trips", () =>
{
  const fs = try_parse_content (content);

  expect (fs).not.toBeNull ();
  expect (try_parse_content (format_content (fs ?? []))).toEqual (fs);
});

test ("the journal round-trips", () =>
{
  const j = try_parse_journal (journal);

  expect (j?.steps.length).toBe (6);
  expect (try_parse_journal (format_journal (j ?? {done:    0,
                                                   steps:   [],
                                                   content: []})))
    .toEqual (j);
});

test.each ([
  {what: "not JSON",          text: "{"},
  {what: "another version",   text: content.replace ('"version":1',
                                                     '"version":2')},
  {what: "an invalid path",   text: content.replace ("iw4x.exe", "../x")},
  {what: "an extra field",    text: content.replace ('"mtime_ms":17',
                                                     '"mtime_ms":17,"x":1')},
  {what: "no time",           text: content.replace (',"mtime_ms":17', "")},
]) ("content.json with $what doesn't decode", ({text}) =>
{
  expect (try_parse_content (text)).toBeNull ();
});

test.each ([
  {what: "more done than steps", text: journal.replace ('"done":1',
                                                        '"done":7')},
  {what: "an unknown step",      text: journal.replace ('"kind":"move"',
                                                        '"kind":"link"')},
  {what: "a file as directory",  text: journal.replace ('"path":"d/"',
                                                        '"path":"d"')},
  {what: "a step's extra field", text: journal.replace ('"to":"b"',
                                                        '"to":"b","x":1')},
]) ("a journal with $what doesn't decode", ({text}) =>
{
  expect (try_parse_journal (text)).toBeNull ();
});
