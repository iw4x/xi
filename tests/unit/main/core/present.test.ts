import {
  expect,
  test,
} from "vitest";

import {
  try_parse_component,
  try_parse_history,
} from "../../../../xi/shared/content";

import {
  make_drive_id,
  make_release_id,
} from "../../../../xi/shared/intent";

import {
  make_generation,
} from "../../../../xi/shared/message";

import {
  make_op_id,
} from "../../../../xi/main/core/contract";

import {
  present,
} from "../../../../xi/main/core/present";

import type {
  history_entry,
} from "../../../../xi/shared/content";

import type {
  failure,
} from "../../../../xi/shared/view";

import type {
  installation,
  session_id,
} from "../../../../xi/main/core/contract";

import type {
  phase,
  ready_fields,
  state,
} from "../../../../xi/main/core/state";

function
make_entries (): readonly [history_entry, history_entry]
{
  const c = try_parse_component ("client");

  if (c === null)
    throw new Error ("invalid component");

  const h = try_parse_history ({
    format:    1,
    component: "client",
    channel:   "stable",
    releases:  [
      {build: "a1", version: "r5509", date: "2026-12-01T00:00:00.000Z"},
      {build: "b2", version: "r5510", date: "2026-12-08T00:00:00.000Z"},
    ],
  }, c, "stable");

  const [a, b] = h?.entries ?? [];

  if (a === undefined || b === undefined)
    throw new Error ("invalid history");

  return [a, b];
}

const [older, newer] = make_entries ();

const ss: session_id      = make_op_id<"disposable"> (1);
const failure: failure    = {code: "XI-4000", class: "network"};

const installation: installation = {
  root:        "/games/iw4x",
  target:      {channel: "stable", hold: null, builds: [], version: "r5510"},
  depots:      [{depot: 10190, manifest: "1", size: 100},
                {depot: 10191, manifest: "2", size: 23}],
  phase:       "installed",
  retry_at_ms: null,
  installed:   null,
  shortcuts:   {wanted:  {desktop: true, menu: false, steam: true},
                pending: false},
};

const ready: ready_fields = {
  installation,
  installed:       make_release_id (7),
  history:         {kind:     "loaded",
                    releases: [{id: make_release_id (7), entry: newer},
                               {id: make_release_id (8), entry: older}]},
  missing:         {status: "none", op: null},
  steam_installed: true,
};

const planned = {session: ss, account: "user", depots: [], depot_size: 0};

const phases: {readonly [k in phase["kind"]]: Extract<phase, {kind: k}>} = {
  starting:           {kind: "starting", op: make_op_id<"disposable"> (0)},
  unreadable:         {kind: "unreadable", failure},
  unsupported:        {kind: "unsupported"},
  damaged:            {kind: "damaged", kept: "/x/state.json.damaged",
                       saved: null},
  recovering:         {kind:         "recovering",
                       op:           make_op_id<"mutating"> (2),
                       installation},
  verifying:          {kind:         "verifying",
                       op:           make_op_id<"mutating"> (2),
                       installation},
  repairing:          {kind:         "repairing",
                       op:           make_op_id<"mutating"> (2),
                       installation,
                       progress:     {step:  "fetching",
                                      phase: "iw4x",
                                      done:  1,
                                      total: 4}},
  repair_pausing:     {kind:         "repair_pausing",
                       op:           make_op_id<"mutating"> (2),
                       installation,
                       progress:     {step:  "fetching",
                                      phase: "update",
                                      done:  1,
                                      total: 4}},
  repair_paused:      {kind:         "repair_paused",
                       installation,
                       progress:     {step:  "fetching",
                                      phase: "update",
                                      done:  1,
                                      total: 4}},
  install_xi:         {kind: "install_xi", destination: "/home/u/.local"},
  installing_xi:      {kind: "installing_xi", op: make_op_id<"mutating"> (2)},
  handing_over:       {kind: "handing_over", op: make_op_id<"mutating"> (2)},
  handover_failed:    {kind: "handover_failed", failure},
  welcome:            {kind: "welcome", saved: null},
  sign_in:            {kind:             "sign_in",
                       account:          "user",
                       previous_failure: {reason: "other", failure},
                       resume:           null},
  signing_in:         {kind: "signing_in", op: ss, account: "user",
                       resume: null},
  steam_guard:        {kind:       "steam_guard",
                       op:         ss,
                       account:    "user",
                       challenge:  {method: "email", domain: "example.com"},
                       wrong_code: true,
                       resume:     null},
  signing_in_qr:      {kind:      "signing_in_qr",
                       op:        ss,
                       account:   null,
                       challenge: "https://s.team/q/1/1",
                       scanned:   false,
                       resume:    null},
  qr_failed:          {kind:    "qr_failed",
                       account: null,
                       failure: {reason: "expired"},
                       resume:  null},
  restoring:          {kind: "restoring", op: ss, account: "user",
                       installation},
  checking_ownership: {kind: "checking_ownership",
                       op:   make_op_id<"disposable"> (3),
                       session: ss,
                       account: "user"},
  no_game:            {kind: "no_game", session: ss, account: "user",
                       op: null},
  channel:            {kind: "channel", selected: "nightly", ...planned},
  resolving:          {kind:     "resolving",
                       channel:  "stable",
                       resolve:  null,
                       survey:   null,
                       resolved: null,
                       surveyed: null,
                       mount:    null,
                       ...planned},
  location:           {kind:            "location",
                       channel:         "stable",
                       resolved:        {target: installation.target,
                                         size:   50},
                       steam_installed: true,
                       drives:          [{id:        make_drive_id (4),
                                          label:     "Data",
                                          mount:     "D:\\",
                                          root:      "D:\\IW4x",
                                          free_size: 1000,
                                          enough:    true}],
                       required_size:   150,
                       selected:        make_drive_id (4),
                       recommended:     make_drive_id (4),
                       ...planned},
  shortcuts:          {kind:            "shortcuts",
                       channel:         "stable",
                       resolved:        {target: installation.target,
                                         size:   50},
                       steam_installed: false,
                       drive:           {id:        make_drive_id (4),
                                         label:     "Data",
                                         mount:     "D:\\",
                                         root:      "D:\\IW4x",
                                         free_size: 1000,
                                         enough:    true},
                       choice:          {desktop: true,
                                         menu:    true,
                                         steam:   false},
                       ...planned},
  committing:         {kind:         "committing",
                       op:           make_op_id<"mutating"> (2),
                       installation,
                       ...planned},
  downloading:        {kind:         "downloading",
                       op:           make_op_id<"mutating"> (2),
                       session: ss,
                       installation,
                       progress:     {step:  "fetching",
                                      phase: "iw4x",
                                      done:  5,
                                      total: 9}},
  pausing:            {kind:         "pausing",
                       op:           make_op_id<"mutating"> (2),
                       session: ss,
                       installation,
                       progress:     null},
  paused:             {kind:         "paused",
                       session: ss,
                       installation,
                       progress:     {step:  "fetching",
                                      phase: "depots",
                                      done:  1,
                                      total: 2}},
  finishing:          {kind:         "finishing",
                       op:           make_op_id<"mutating"> (2),
                       installation},
  rate_limited:       {kind:            "rate_limited",
                       retry:           {kind: "plan", session: ss,
                                         account: "user"},
                       retry_at_ms:     null,
                       retry_available: true},
  no_space:           {kind:          "no_space",
                       retry:         {kind:         "download",
                                       installation,
                                       access:       {kind: "none"}},
                       location:      "D:\\",
                       free_size:     10,
                       required_size: 20},
  failed:             {kind:    "failed",
                       failure,
                       retry:   {kind: "verify", installation}},
  ready:              {kind: "ready", ...ready},
  updating:           {kind:     "updating",
                       op:       make_op_id<"mutating"> (2),
                       to:       {channel: "nightly", hold: null},
                       progress: null,
                       ...ready},
  changing_shortcuts: {kind:   "changing_shortcuts",
                       op:     make_op_id<"mutating"> (2),
                       choice: {desktop: false, menu: false, steam: false},
                       ...ready},
  removing:           {kind:     "removing",
                       op:       make_op_id<"mutating"> (2),
                       settings: true,
                       ...ready},
  closing:            {kind:       "closing",
                       live:       [],
                       disconnect: null,
                       after:      {kind: "quit"}},
};

function
make_state (p: phase): state
{
  return {
    counters: {next_op: 10, generation: make_generation (3), next_choice: 9},
    phase:    p,
  };
}

test.each (Object.values (phases).filter ((p) => p.kind !== "starting")) (
  "$kind has the view of its own name",
  (p) =>
  {
    expect (present (make_state (p))?.kind).toBe (p.kind);
  });

test ("starting has no view", () =>
{
  expect (present (make_state (phases.starting))).toBeNull ();
});

test ("a download before its first report shows the planned depots", () =>
{
  expect (present (make_state (phases.pausing))).toEqual (
    {kind:  "pausing",
     step:  "fetching",
     phase: "depots",
     done:  0,
     total: 123});
});

test.each ([
  {phase: "iw4x",   update: false},
  {phase: "update", update: true},
] as const) ("a repair of $phase is an update: $update", (c) =>
{
  expect (present (make_state ({...phases.repairing,
                                progress: {step: "fetching", phase: c.phase,
                                           done:  1,
                                           total: 4}}))).toEqual (
    {kind:   "repairing",
     step:   "fetching",
     done:   1,
     total:  4,
     update: c.update});
});

test ("the ready view shows the installation and its history", () =>
{
  expect (present (make_state (phases.ready))).toEqual ({
    kind:              "ready",
    channel:           "stable",
    version:           "r5510",
    installed:         "r7",
    held:              null,
    shortcuts:         {desktop: true, menu: false, steam: true},
    steam_installed:   true,
    missing_shortcuts: "none",
    history:           {kind:     "loaded",
                        releases: [{id:           "r7",
                                    version:      "r5510",
                                    published_ms: newer.date_ms},
                                   {id:           "r8",
                                    version:      "r5509",
                                    published_ms: older.date_ms}]},
    root:              "/games/iw4x",
  });
});

test ("a held release is the installed one", () =>
{
  const held: installation = {
    ...installation,
    target: {...installation.target, hold: older, version: "r5509"},
  };

  const v = present (make_state ({...phases.ready, installation: held}));

  expect (v?.kind === "ready" ? v.held : undefined).toEqual (
    {id: "r7", version: "r5509", published_ms: older.date_ms});
});

test ("a view doesn't carry fields beyond those of its type", () =>
{
  const token = "a-token-that-must-not-leak";

  const extra = {...installation, token};
  const leaky: installation = extra;

  const f = {...failure, message: token};
  const leaky_failure: failure = f;

  const ps: readonly phase[] = [
    {...phases.ready, installation: leaky},
    {...phases.downloading, installation: leaky},
    {...phases.failed, failure: leaky_failure},
    {...phases.sign_in,
     previous_failure: {reason: "other", failure: leaky_failure}},
  ];

  for (const p of ps)
    expect (JSON.stringify (present (make_state (p)))).not.toContain (token);
});

test ("a finishing repair shows its bar full", () =>
{
  expect (present (make_state ({...phases.repairing,
                                progress: {step:  "finishing",
                                           phase: "update",
                                           total: 4}}))).toEqual (
    {kind: "repairing", step: "finishing", done: 4, total: 4, update: true});
});
