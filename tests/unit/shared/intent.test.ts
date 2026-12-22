import {
  expect,
  test,
} from "vitest";

import {
  try_parse_intent,
} from "../../../xi/shared/intent";

import type {
  intent,
} from "../../../xi/shared/intent";

const fixtures = {
  begin:            {kind: "begin"},
  go_back:          {kind: "go_back"},
  request_close:    {kind: "request_close"},
  restart_xi:       {kind: "restart_xi"},
  retry:            {kind: "retry"},
  install_xi:       {kind: "install_xi"},
  repair_xi:        {kind: "repair_xi"},
  sign_in:          {kind: "sign_in", account: "user", password: "secret"},
  submit_code:      {kind: "submit_code", code: "AB12C"},
  choose_channel:   {kind: "choose_channel", channel: "stable"},
  choose_location:  {kind: "choose_location", drive: "drive-1"},
  choose_shortcuts: {kind:    "choose_shortcuts",
                     desktop: true,
                     menu:    false,
                     steam:   true},
  pause:            {kind: "pause"},
  resume:           {kind: "resume"},
  change_location:  {kind: "change_location"},
  start_over:       {kind: "start_over"},
  switch_channel:   {kind: "switch_channel", channel: "devel"},
  hold_release:     {kind: "hold_release", release: "release-7"},
  change_shortcuts: {kind:    "change_shortcuts",
                     desktop: false,
                     menu:    true,
                     steam:   false},
  remove_xi:        {kind: "remove_xi", settings: false},
  play_anyway:      {kind: "play_anyway"},
  play:             {kind: "play"},
  sign_in_qr:       {kind: "sign_in_qr"},
} satisfies {
  [k in intent["kind"]]: {readonly kind: k} & Readonly<Record<string, unknown>>
};

test.each (Object.values (fixtures)) ("$kind decodes", (v) =>
{
  expect (try_parse_intent (v)).toEqual (v);
});

test.each (["stable", "nightly", "devel"]) ("channel %s decodes", (c) =>
{
  expect (try_parse_intent ({kind: "choose_channel", channel: c}))
    .toEqual ({kind: "choose_channel", channel: c});
});

test ("credentials are kept exactly", () =>
{
  const v = {kind: "sign_in", account: " User\u00e9 ", password: "e\u0301 \t"};
  expect (try_parse_intent (v)).toEqual (v);
});

test ("a made-up identifier decodes", () =>
{
  const v = {kind: "choose_location", drive: "no-such-drive"};
  expect (try_parse_intent (v)).toEqual (v);
});

test ("changing the input after decoding leaves the intent", () =>
{
  const v = {kind: "sign_in", account: "user", password: "secret"};
  const i = try_parse_intent (v);

  v.account = "other";

  expect (i).toEqual ({kind: "sign_in", account: "user", password: "secret"});
});

test ("an object without a prototype decodes", () =>
{
  const v = {kind: "begin"};
  Object.setPrototypeOf (v, null);

  expect (try_parse_intent (v)).toEqual ({kind: "begin"});
});

function
make_inherited_kind (): unknown
{
  const v: unknown = Object.create ({kind: "begin"});
  return v;
}

function
make_hidden_field (): unknown
{
  const v = {kind: "begin"};
  Object.defineProperty (v, "extra", {value: 1, enumerable: false});
  return v;
}

function
make_symbol_field (): unknown
{
  return {kind: "begin", [Symbol ("extra")]: 1};
}

interface refusal
{
  readonly name:  string;
  readonly value: unknown;
}

const refused: readonly refusal[] = [
  {name: "undefined",               value: undefined},
  {name: "null",                    value: null},
  {name: "a string",                value: "begin"},
  {name: "an array",                value: [{kind: "begin"}]},
  {name: "a class instance",        value: new (class {kind = "begin";}) ()},
  {name: "an inherited kind",       value: make_inherited_kind ()},
  {name: "a non-enumerable field",  value: make_hidden_field ()},
  {name: "a symbol field",          value: make_symbol_field ()},
  {name: "an unknown kind",         value: {kind: "format_disk"}},
  {name: "no kind",                 value: {}},
  {name: "a kind not string",       value: {kind: 1}},
  {name: "an unknown field",        value: {kind: "begin", extra: 1}},

  {name: "sign_in without password",
   value: {kind: "sign_in", account: "user"}},
  {name: "sign_in with an empty account",
   value: {kind: "sign_in", account: "", password: "secret"}},
  {name: "sign_in with an empty password",
   value: {kind: "sign_in", account: "user", password: ""}},
  {name: "sign_in with a number for password",
   value: {kind: "sign_in", account: "user", password: 1234}},
  {name: "sign_in with an extra field",
   value: {kind:     "sign_in",
           account:  "user",
           password: "secret",
           remember: true}},

  {name: "submit_code with an empty code",
   value: {kind: "submit_code", code: ""}},

  {name: "choose_channel with an unknown channel",
   value: {kind: "choose_channel", channel: "beta"}},
  {name: "choose_channel with a channel in other case",
   value: {kind: "choose_channel", channel: "Stable"}},
  {name: "switch_channel without channel",
   value: {kind: "switch_channel"}},

  {name: "choose_location with an empty drive",
   value: {kind: "choose_location", drive: ""}},
  {name: "choose_location with a number for drive",
   value: {kind: "choose_location", drive: 1}},
  {name: "hold_release with an empty release",
   value: {kind: "hold_release", release: ""}},

  {name: "choose_shortcuts without steam",
   value: {kind: "choose_shortcuts", desktop: true, menu: true}},
  {name: "choose_shortcuts with a string for a flag",
   value: {kind: "choose_shortcuts", desktop: "true", menu: true, steam: true}},
  {name: "change_shortcuts with a number for a flag",
   value: {kind: "change_shortcuts", desktop: 1, menu: true, steam: true}},

  {name: "remove_xi without settings",
   value: {kind: "remove_xi"}},
  {name: "remove_xi with a string for settings",
   value: {kind: "remove_xi", settings: "false"}},
];

test.each (refused) ("$name is refused", (r) =>
{
  expect (try_parse_intent (r.value)).toBeNull ();
});
