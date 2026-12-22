import {
  steam_error,
} from "./error";

// At the point where we have decoded a protobuf message or obtained an
// object from a JSON response, we don't necessarily know much about the
// types of its individual fields.
//
// We could describe each message type in TypeScript, but would still
// have to establish that the data we actually received conforms to that
// description. For now, do this as we extract the information we are
// interested in from the message.
//
export type fields = Readonly<Record<string, unknown>>;

function
malformed (k: string): steam_error
{
  return new steam_error (`malformed field '${k}'`);
}

export function
text (o: fields, k: string): string
{
  const v = o[k];

  // Note that we accept an empty string here. Whether it makes sense
  // for a particular field to contain an empty string is something
  // the caller will have to determine.
  //
  // What we can establish here is that the field actually contains
  // a string (including one supplied by the protobuf decoder as a
  // default value).
  //
  if (typeof v !== "string")
    throw malformed (k);

  return v;
}

export function
number (o: fields, k: string): number
{
  const v = o[k];

  // We expect the decoder to have already converted the numeric fields
  // into a representation suitable for use as JavaScript numbers.
  //
  // In particular, we don't attempt to convert strings here since we
  // may be dealing with the textual representation of an integer that
  // cannot be represented exactly as a number (see long() below).
  //
  // Note that we make no assumptions here about the range of the value
  // or whether it is supposed to represent an integer. This depends
  // on the meaning of the particular field.
  //
  if (typeof v !== "number")
    throw malformed (k);

  return v;
}

export function
long (o: fields, k: string): string
{
  const v = o[k];

  // Quite a few of the values we get from Steam are 64-bit integers.
  // For most of these we are only interested in being able to retain
  // the value and compare it with another such value later.
  //
  // Since a JavaScript number cannot represent all the values of a
  // 64-bit integer exactly, we normally ask the protobuf decoder to
  // give us their decimal string representation.
  //
  // Make sure the string we have been given actually looks like the
  // representation of an integer before passing it on to the caller.
  // There is no particular reason to restrict this to positive values
  // here since we deal with signed 64-bit fields as well.
  //
  if (typeof v === "string" && /^-?\d+$/.test (v))
    return v;

  // We may still encounter these values represented as numbers (for
  // example, in a response from one of the JSON APIs).
  //
  // If the value is an integer within the range in which JavaScript
  // can distinguish individual integers exactly, we can recover its
  // decimal representation without losing any information.
  //
  // Outside of this range there is no reliable way for us to establish
  // what the original integer was. Converting such a number to a
  // string would simply give us the decimal representation of an
  // already potentially rounded value.
  //
  // @@ We don't currently check that the string representation above
  //    denotes a value representable by a 64-bit integer. Perhaps we
  //    should if we start making more assumptions about the range of
  //    these values on the caller's side.
  //
  if (typeof v === "number" && Number.isSafeInteger (v))
    return String (v);

  throw malformed (k);
}

export function
flag (o: fields, k: string): boolean
{
  const v = o[k];

  // We expect the decoder to have interpreted the field as a boolean
  // according to its definition in the message.
  //
  // In particular, an absent field or an integer with the value zero
  // may have a meaning quite different from that of an explicitly
  // supplied false value. Don't try to infer a boolean value from the
  // truthiness of whatever we happen to have received.
  //
  if (typeof v !== "boolean")
    throw malformed (k);

  return v;
}

export function
bytes (o: fields, k: string): Uint8Array
{
  const v = o[k];

  // There are fields for which the protobuf representation contains
  // a sequence of bytes without saying much about how those bytes
  // should be interpreted.
  //
  // For example, they could constitute another encoded message or
  // simply data that we will eventually have to decrypt. As far as
  // this function is concerned, these are all opaque byte sequences.
  //
  // Note that Buffer is itself a Uint8Array, so there is no need to
  // treat the two representations separately or make a copy of the
  // data in order to give it to the caller.
  //
  if (!(v instanceof Uint8Array))
    throw malformed (k);

  return v;
}

export function
object (o: fields, k: string): fields | null
{
  const v = o[k];

  // A field representing another message may simply be absent from
  // the enclosing message. Depending on how we arrived at this object,
  // this may be represented by either an undefined or a null value.
  //
  // From the caller's point of view there isn't much distinction
  // between the two cases since there are no fields of the nested
  // message for it to examine.
  //
  if (v === undefined || v === null)
    return null;

  // If there is a value associated with the field, we expect to be
  // able to interpret it as another collection of fields. Don't
  // mistake an incorrectly represented nested message for one that
  // was simply absent.
  //
  if (!plain (v))
    throw malformed (k);

  return v;
}

export function
list<value> (o: fields,
             k: string,
             f: (v: unknown) => value): value[]
{
  const v = o[k];

  // The fact that a field contains an array tells us something about
  // the representation of the field itself, but still very little
  // about the individual elements of that array.
  //
  // The caller presumably knows what sort of elements it expects to
  // find here. Give it a chance to interpret each of them as we build
  // the resulting collection.
  //
  // Note that we expect the protobuf decoder to have supplied an
  // empty array for a repeated field containing no entries. This
  // allows us to distinguish such a field from one that is not
  // represented as a sequence at all.
  //
  if (!Array.isArray (v))
    throw malformed (k);

  return v.map (f);
}

export function
plain (v: unknown): v is fields
{
  // There is a somewhat unfortunate overlap between the things
  // considered objects in JavaScript and what we normally mean by
  // an object when dealing with a decoded message.
  //
  // In particular, null is reported as having the type "object".
  // Arrays and typed arrays are objects too, and all of these may
  // legitimately appear as values in the messages we deal with.
  //
  // Rule out the representations that have a different meaning to
  // us before treating the value as a collection of named fields.
  //
  // @@ The name plain() is perhaps a bit generous here since we don't
  //    actually examine the prototype of the object. This is probably
  //    sufficient for values coming from our protobuf and JSON decoders,
  //    but may not be sufficient for arbitrary JavaScript objects.
  //
  return typeof v === "object" && v !== null && !Array.isArray (v) &&
         !(v instanceof Uint8Array);
}

export function
entry (v: unknown): fields
{
  // This is much the same check as the one we perform when extracting
  // a nested object using object(), except that here we expect the
  // object to actually be present.
  //
  // Typically we get here when examining an individual element of a
  // repeated message field. A null value in such a sequence is not
  // an absent optional field that the caller can simply account for.
  //
  // There should be an object here whose fields we can examine.
  //
  if (!plain (v))
    throw new steam_error ("malformed entry");

  return v;
}
