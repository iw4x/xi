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
// the machine.
//
// The reason we need this number has to do with the fact that the renderer
// and the machine operate independently of each other. Consider what
// happens if the machine publishes a new view just as the user clicks a
// button in the previous one. By the time the resulting intent arrives at
// the machine, the circumstances under which we offered the user this
// particular action may no longer hold.
//
// So what we do is associate a generation with the view and have the
// renderer send it back with each intent that originates from that view.
// This way the machine can tell whether the intent was issued in the
// context in which it is about to be handled. Note that this works even
// for two successive views of the same kind (for example, two occasions
// on which we ask the user to select an installation location).
//
// The machine starts counting from 0 and we represent the count as a
// non-negative safe integer. We use a branded type to distinguish this
// number from an arbitrary number elsewhere in the implementation.
//
// Note that the invariant of this type is confined to the representation
// of the number. Having a value of this type tells us nothing about
// whether the machine has ever assigned this particular generation.
//
export type generation = number & {readonly brand: "generation"};

// Make a generation from a number maintained by the machine. The caller
// is responsible for satisfying the invariant of the generation type.
//
export function
make_generation (n: number): generation
{
  // This function is meant to be used by the machine, which maintains the
  // generation counter and is in a position to guarantee that its value
  // is representable as a non-negative safe integer.
  //
  // Note that the conversion below doesn't actually do anything to the
  // number at runtime. All we are doing here is telling the type system
  // that the number has the meaning associated with the generation type.
  // For a number that comes from the renderer, we have to establish this
  // ourselves (see try_parse_message() below).
  //
  // @@ Perhaps we should assert the invariant here as well? If we ever
  //    end up passing something other than the machine's counter to this
  //    function, it would be useful to catch the problem at the point
  //    where we introduce the invalid generation into the implementation.
  //
  return n as generation;
}

// A message from the renderer to the machine.
//
// The generation is the one that accompanied the view from which the
// intent originated. In particular, the renderer must retain this number
// for as long as the user can interact with the corresponding view. We
// would defeat the purpose of having generations if the renderer were to
// simply attach the generation of the last presentation it received to
// every intent it sends.
//
export interface message
{
  readonly generation: generation;
  readonly intent:     intent;
}

// What the main process publishes to the renderer.
//
// We pass the generation along with the view since there is nothing in
// the view itself from which the renderer could establish the generation
// it belongs to. In particular, we could end up publishing identical
// views in two different generations. And having the renderer keep track
// of when the machine advances to the next generation would mean having
// some knowledge of how the machine works in the renderer, something we
// would like to avoid.
//
// Note that we don't have a corresponding decoding function for the
// presentation. We construct it in the main process from values produced
// by the machine and, at this point, we expect them to be valid. If we
// manage to construct a presentation that doesn't conform to this
// interface, then presumably there is something wrong with our
// implementation.
//
// @@ Perhaps a check in development builds would be useful here if this
// turns out to be a source of hard-to-track-down bugs.
//
export interface presentation
{
  readonly generation: generation;
  readonly view:       view;
  readonly xi_update:  string | null;
}

// Try to decode a message received from the renderer. Return null if
// the value does not conform to the message protocol.
//
// At this level we are only concerned with whether the value can be
// represented by the message type. We don't need access to the machine
// to establish this and, in fact, it would be somewhat problematic if
// decoding a message required us to consult its current state (the state
// could change before we get around to handling the message).
//
// The machine will establish whether the message is applicable to its
// state at the point where it handles it.
//
export function
try_parse_message (v: unknown): message | null
{
  // The fact that a value arrived on the IPC channel reserved for
  // messages doesn't tell us much about what the value actually is.
  // The renderer can send us any value that Electron is capable of
  // transferring across the process boundary.
  //
  // So before we can look at what we expect to be the fields of a
  // message, we need to establish that we have an ordinary object of
  // the kind accepted by our decoding functions (see try_plain()).
  //
  const o = try_plain (v);

  // Bail out if the object doesn't have precisely the fields that make
  // up a message.
  //
  // We could have simply checked for the presence of generation and
  // intent and disregarded anything else that happened to be in the
  // object. But there is little reason for us to accommodate such
  // objects. Both ends of this protocol are part of the same application
  // and we expect them to agree on what constitutes a message.
  //
  // If we ever add another field to a message, then presumably we will
  // have to establish something about the value of that field here as
  // well. Requiring an exact match makes it less likely that we will
  // forget to do so and inadvertently accept a message whose meaning
  // we have only partially established.
  //
  if (o === null || !exact (o, ["generation", "intent"]))
    return null;

  // Now check the generation.
  //
  // On the sending side we represent this number with a branded type.
  // The brand is a TypeScript notion and there is nothing corresponding
  // to it in the value that arrives over IPC. From our perspective it
  // could be any number (assuming it is a number at all).
  //
  const g = o["generation"];

  // There is a somewhat subtle reason why we check for a safe integer
  // here. The machine assigns successive integers to successive
  // generations and we rely on the fact that two distinct generations
  // can be distinguished by comparing their numbers.
  //
  // JavaScript can represent integer-valued numbers outside the safe
  // integer range, but at that point we can no longer assume that adding
  // one to a number will produce a different number. In other words,
  // two generations that ought to be distinct could end up having the
  // same representation.
  //
  // Note that Number.isInteger() would accept some of these numbers.
  // What we want here is the range within which the representation of
  // every integer is exact and unambiguous.
  //
  // The lower bound follows from the way the machine assigns generations:
  // we start counting from zero and only ever advance the counter.
  //
  // @@ We have to make sure the increment on the machine's side respects
  //    the same upper bound. Admittedly, it is difficult to see how we
  //    could get anywhere near it in practice. Still, the correctness of
  //    the generation check depends on this property.
  //
  if (typeof g !== "number" || !Number.isSafeInteger (g) || g < 0)
    return null;

  // At this point we know that g is a number that the machine could
  // have assigned as a generation. We can now turn our attention to
  // the intent.
  //
  // Note that we don't make any assumptions here about the representation
  // of an intent. From the point of view of the message protocol, an
  // intent is a value with a representation established elsewhere. If
  // we were to introduce another kind of intent, for example, there
  // should be nothing to change in this function.
  //
  // There is one other useful property of doing it this way: the rules
  // for what constitutes a valid intent reside in one place. Any code
  // that needs to decode an intent can use try_parse_intent() and get
  // the same interpretation of the value.
  //
  const i = try_parse_intent (o["intent"]);

  // If we managed to decode the intent, then we can construct the message.
  // In particular, we can cast g to generation since we have checked the
  // properties that we expect of a value of this type above.
  //
  // Note that by the time we get here the generation in the message may
  // already be out of date. One way this can happen is if the user clicks
  // on a button twice in quick succession. The machine may have handled
  // the message corresponding to the first click and advanced to the next
  // generation by the time we get to the second message. We expect both
  // messages to decode.
  //
  // The point at which we compare the generation in the message with the
  // current generation is when the machine is about to handle the intent.
  // Doing so here would be of little use since the machine could advance
  // to another generation between decoding and handling the message.
  //
  // There is a further subtlety here in that the renderer can send an
  // intent for the current generation that corresponds to an action we
  // never offered to the user in that generation. So the machine will
  // have to check the intent against its current state in any case.
  //
  return i !== null ? {generation: g as generation, intent: i} : null;
}
