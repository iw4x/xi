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
  expect (try_parse_content (format_content (fs ?? {files: [], links: []})))
    .toEqual (fs);
  expect (fs?.links).toEqual ([]);
});

test ("the journal round-trips", () =>
{
  const j = try_parse_journal (journal);

  expect (j?.steps.length).toBe (6);
  expect (try_parse_journal (format_journal (j ?? {done:    0,
                                                   steps:   [],
                                                   content: [],
                                                   links:   []})))
    .toEqual (j);
  expect (j?.links).toEqual ([]);
});

test.each ([
  {what: "not JSON",          text: "{"},
  {what: "another version",   text: content.replace ('"version":1',
                                                     '"version":3')},
  {what: "links in version 1",
   text: content.replace ('"version":1', '"version":1,"links":[]')},
  {what: "no links in 2",     text: content.replace ('"version":1',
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
                                                        '"kind":"jump"')},
  {what: "a link in version 1",  text: journal.replace (
    '{"kind":"mode","to":"g","executable":true}',
    '{"kind":"link","to":"g","target":"e"}')},
  {what: "a file as directory",  text: journal.replace ('"path":"d/"',
                                                        '"path":"d"')},
  {what: "a step's extra field", text: journal.replace ('"to":"b"',
                                                        '"to":"b","x":1')},
]) ("a journal with $what doesn't decode", ({text}) =>
{
  expect (try_parse_journal (text)).toBeNull ();
});

const linked_content = JSON.stringify ({
  version: 2,
  files:   [{path: "a/b", size: 5, sha256: digest, mtime_ms: 17}],
  links:   [{path: "a/c", target: "b"}, {path: "d", target: "a/c"}],
});

const linked_journal = JSON.stringify ({
  version: 2,
  done:    0,
  steps:   [
    {kind: "link", to: "a/c", target: "b"},
    {kind: "remove_link", path: "x"},
  ],
  content: [{path: "a/b", size: 5, sha256: digest}],
  links:   [{path: "a/c", target: "b"}],
});

test ("content.json with links round-trips", () =>
{
  const c = try_parse_content (linked_content);

  expect (c?.links).toEqual ([{path: "a/c", target: "b"},
                              {path: "d", target: "a/c"}]);
  expect (try_parse_content (format_content (c ?? {files: [], links: []})))
    .toEqual (c);
});

test ("a journal with links round-trips", () =>
{
  const j = try_parse_journal (linked_journal);

  expect (j?.steps).toEqual ([{kind: "link", to: "a/c", target: "b"},
                              {kind: "remove_link", path: "x"}]);
  expect (try_parse_journal (format_journal (j ?? {done:    0,
                                                   steps:   [],
                                                   content: [],
                                                   links:   []})))
    .toEqual (j);
});

test.each ([
  {what: "an absolute target", from: '"target":"b"', to: '"target":"/b"'},
  {what: "a target with a dot", from: '"target":"b"', to: '"target":"./b"'},
  {what: "a link's extra field", from: '"target":"b"',
   to:   '"target":"b","x":1'},
]) ("content.json with $what doesn't decode", ({from, to}) =>
{
  expect (try_parse_content (linked_content.replace (from, to))).toBeNull ();
});
