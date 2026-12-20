import {
  expect,
  test,
} from "vitest";

import {
  make_generation,
} from "../../../../xi/shared/message";

import {
  channel,
  secure,
} from "../../../../xi/main/ipc/channel";

import type {
  presentation,
} from "../../../../xi/shared/message";

import type {
  event,
} from "../../../../xi/main/core/event";

interface fake
{
  readonly c:      channel;
  readonly events: event[];
  readonly sent:   presentation[];
  readonly logs:   string[];
}

function
make_fake (): fake
{
  const events: event[]      = [];
  const sent: presentation[] = [];
  const logs: string[]       = [];

  return {
    events,
    sent,
    logs,
    c: new channel ({
      dispatch: (e): void => {events.push (e);},
      send:     (p): void => {sent.push (p);},
      log:      {
        debug: (w): void => {logs.push (w);},
        info:  (): void => {},
        warn:  (): void => {},
        error: (): void => {},
      },
    }),
  };
}

const welcome: presentation = {generation: make_generation (3),
                               view:       {kind: "welcome"},
                               xi_update:  null};

test ("a message is dispatched as an intent, with its generation", () =>
{
  const f = make_fake ();

  f.c.receive ({generation: 3, intent: {kind: "begin"}});

  expect (f.events).toEqual ([{kind:       "intent",
                               generation: 3,
                               intent:     {kind: "begin"}}]);
});

test ("the password and the code are wrapped", () =>
{
  const f = make_fake ();

  f.c.receive ({generation: 1,
                intent:     {kind: "sign_in", account: "a", password: "pw"}});
  f.c.receive ({generation: 1, intent: {kind: "submit_code", code: "ABCDE"}});

  const [s, c] = f.events;

  expect (s?.kind === "intent" && s.intent.kind === "sign_in"
    ? [String (s.intent.password), s.intent.password.reveal ()]
    : null).toEqual (["[redacted]", "pw"]);
  expect (c?.kind === "intent" && c.intent.kind === "submit_code"
    ? c.intent.code.reveal ()
    : null).toBe ("ABCDE");
});

test ("a value that isn't a message is dropped", () =>
{
  const f = make_fake ();

  f.c.receive ({generation: -1, intent: {kind: "begin"}});
  f.c.receive ("begin");

  expect (f.events).toEqual ([]);
  expect (f.logs).toEqual (["invalid message", "invalid message"]);
});

test ("ready sends the last presentation, and nothing before one", () =>
{
  const f = make_fake ();

  f.c.ready ();
  expect (f.sent).toEqual ([]);

  f.c.publish (welcome);
  f.c.ready ();

  expect (f.sent).toEqual ([welcome, welcome]);
});

test ("an intent without secrets is secured as it is", () =>
{
  expect (secure ({kind: "begin"})).toEqual ({kind: "begin"});
});
