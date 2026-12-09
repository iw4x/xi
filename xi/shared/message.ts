import {
  exact,
  try_plain,
} from "./decode";

import {
  try_parse_intent,
} from "./intent";

import type {
  intent,
} from "./intent";

import type {
  view,
} from "./view";

// The number identifying a particular generation of the view produced by
// the machine. The idea is that when the renderer sends us an intent, we
// need to know which view it was looking at when the intent originated.
// By the time we get around to handling the intent, the machine may have
// moved on to another state in which the intent no longer makes sense.
//
// The machine starts counting from 0 and we represent the count as a
// non-negative safe integer. Note that having a value of this type tells
// us nothing about whether the machine has ever produced a view with
// this generation, let alone whether it is still the current one.
//
export type generation = number & {readonly brand: "generation"};

// Return the generation the machine gives the n-th view it produces.
//
export function
make_generation (n: number): generation
{
  // The machine counts up from 0 (see generation).
  //
  return n as generation;
}

// A message from the renderer to the machine. The renderer sends back the
// generation it received with the view from which the intent originated.
//
export interface message
{
  readonly generation: generation;
  readonly intent:     intent;
}

// What the main process publishes to the renderer: the current view and its
// generation, which the renderer sends back with each intent from it.
//
// Note that the renderer doesn't decode this: it comes from the trusted
// process, and a malformed view is a bug of the machine.
//
export interface presentation
{
  readonly generation: generation;
  readonly view:       view;
}

// Try to decode a message received from the renderer, returning null if
// the value does not conform to the message protocol.
//
// Note that we don't need to know anything about the state of the machine
// to decode a message. Whether the machine can act on the resulting
// message is something it will have to establish when it handles it.
//
export function
try_parse_message (v: unknown): message | null
{
  // Before looking at either of the fields, make sure we have an object
  // with precisely the fields that constitute a message. In particular,
  // we don't silently accept fields that we don't recognize. If we extend
  // the message protocol, we will want to make a conscious decision here
  // about what constitutes a valid message.
  //
  const o = try_plain (v);

  if (o === null || !exact (o, ["generation", "intent"]))
    return null;

  // A generation comes across IPC as an ordinary number. The brand only
  // exists in TypeScript and so we have to establish the invariant of the
  // type ourselves before we can treat this number as a generation.
  //
  // Note that checking for an integer is insufficient here. We use
  // successive integers to distinguish one generation from the next and
  // we need these integers to be representable without loss of precision.
  //
  // @@ The increment in the machine needs to respect the same upper
  //    bound, though in practice we are unlikely to get anywhere near it.
  //
  const g = o["generation"];

  if (typeof g !== "number" || !Number.isSafeInteger (g) || g < 0)
    return null;

  // At this point we have a generation number we could have produced and
  // an intent whose contents have yet to be checked. Leave the decoding
  // of the latter to try_parse_intent() so that the message protocol
  // doesn't have to know anything about the representation of individual
  // intents.
  //
  const i = try_parse_intent (o["intent"]);

  // We now have everything we need to construct a message, provided the
  // intent decoded successfully.
  //
  // Note that we have deliberately made no attempt to establish whether
  // this is a message the machine should act on. For example, the user
  // could have selected something in a view that has since been replaced
  // by another one. Such a message is perfectly valid as far as the
  // protocol is concerned. It is up to the machine to compare the
  // generation with its current one before acting on the intent.
  //
  return i !== null ? {generation: g as generation, intent: i} : null;
}
