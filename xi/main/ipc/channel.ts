import {
  secret,
} from "../../shared/secret";

import {
  try_parse_message,
} from "../../shared/message";

import type {
  intent,
} from "../../shared/intent";

import type {
  presentation,
} from "../../shared/message";

import type {
  logger,
} from "../core/contract";

import type {
  event,
  secured_intent,
} from "../core/event";

// The main process's end of the channel to the renderer: messages in,
// decoded and with their secrets wrapped, presentations out. The window's
// IPC is the composition root's, which hands on only what comes from the
// window's own page.
//

export interface channel_deps
{
  readonly dispatch: (e: event) => void;
  readonly send:     (p: presentation) => void;
  readonly log:      logger;
}

// Return the intent with the password and the Steam Guard code wrapped.
//
export function
secure (i: intent): secured_intent
{
  switch (i.kind)
  {
    case "sign_in":
      return {...i, password: new secret (i.password)};
    case "submit_code":
      return {...i, code: new secret (i.code)};
    default:
      return i;
  }
}

export class channel
{
  readonly #deps: channel_deps;
  #last: presentation | null = null;

  constructor (deps: channel_deps)
  {
    this.#deps = deps;
  }

  // A message from the page, as it came.
  //
  receive (v: unknown): void
  {
    const m = try_parse_message (v);

    if (m === null)
    {
      this.#deps.log.debug ("invalid message");
      return;
    }

    this.#deps.dispatch ({kind:       "intent",
                          generation: m.generation,
                          intent:     secure (m.intent)});
  }

  // The page listens, and gets the last presentation, if there is one.
  //
  ready (): void
  {
    if (this.#last !== null)
      this.#deps.send (this.#last);
  }

  publish (p: presentation): void
  {
    this.#last = p;
    this.#deps.send (p);
  }
}
