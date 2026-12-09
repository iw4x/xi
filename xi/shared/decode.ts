// A few primitives used in decoding values that come in over IPC.
//
// There is an assumption that we make throughout this implementation which
// is worth spelling out. By the time we get to look at a value, it has been
// through Electron's implementation of the structured clone algorithm.
// In particular, if what we get back is an ordinary object, then we know
// that its own properties are data properties. So once we have established
// that a property belongs to the object, we can read its value without
// having to worry about executing code supplied by the sender.
//
// The same holds for what JSON.parse() returns, which is how we get the
// documents we fetch from the CDN.
//
// @@ If we ever need to use these functions on values that haven't been
//    through IPC (or JSON.parse()), we will have to revisit this. In the
//    case of a proxy, for example, even querying the object's prototype
//    can execute code.
//

// Return the value as a record whose fields have yet to be checked, or
// null if it isn't an ordinary object.
//
// Note that it is still up to the caller to establish that the fields it
// is going to access actually belong to the object (normally with exact()
// below).
//
export function
try_plain (v: unknown): Readonly<Record<string, unknown>> | null
{
  if (typeof v !== "object" || v === null || Array.isArray (v))
    return null;

  // At this point we know we have an object, though it could be one of
  // the other kinds of objects that the structured clone algorithm knows
  // how to reconstruct (a Date, for example). For the purposes of decoding
  // a message, we are only interested in objects that serve as records.
  //
  // We admit objects without a prototype here since there is no reason
  // for an object to have one for us to be able to decode its fields.
  //
  const p: unknown = Object.getPrototypeOf (v);

  if (p !== Object.prototype && p !== null)
    return null;

  // What we know about the object at this point is sufficient for the
  // purposes of the cast below. In particular, we make no assertions
  // about the type of any of its field values.
  //
  // Note that if the object has Object.prototype as its prototype, then
  // looking up a field that isn't present in the object itself may still
  // yield a value. This is why we expect the caller to check which fields
  // the object actually contains before proceeding with their decoding.
  //
  return v as Readonly<Record<string, unknown>>;
}

// Check that the object's own properties correspond exactly to the
// specified set of fields. We assume there are no duplicates in fields.
//
export function
exact (o: Readonly<Record<string, unknown>>,
       fields: readonly string[]): boolean
{
  // We want to account for every property of the object itself. In
  // particular, if there is a property that wouldn't be picked up by
  // Object.keys(), then we still want its presence to result in a failed
  // check (though we don't expect such properties in an object received
  // over IPC).
  //
  const k = Reflect.ownKeys (o);

  // Note that since the object's own keys are necessarily distinct and
  // we require the same of fields, it is sufficient to check that the two
  // have the same number of elements and that every key in the object is
  // accounted for in fields. If both conditions hold, then we know that
  // every specified field is present in the object and that there are no
  // other properties.
  //
  // One useful property of doing the check this way is that we establish
  // all of this without having to look at any of the field values. The
  // caller can proceed with decoding them once we know that the object
  // has the expected shape.
  //
  return k.length === fields.length &&
         k.every ((f) => typeof f === "string" && fields.includes (f));
}

// As exact() but also allow any of the optional fields, which the object
// may have or not. We assume there are no duplicates in fields and optional
// taken together.
//
export function
exact_optional (o: Readonly<Record<string, unknown>>,
                fields: readonly string[],
                optional: readonly string[]): boolean
{
  const k = Reflect.ownKeys (o);

  // Every key must be one we know, and every required field must be among
  // them. Again, we don't look at any of the values.
  //
  return k.every ((f) => typeof f === "string" &&
                         (fields.includes (f) || optional.includes (f))) &&
         fields.every ((f) => k.includes (f));
}

// Return the value if it is a non-empty string, and null otherwise.
//
// The idea here is to establish the minimum that we normally require of
// a textual field in a message. We leave the string alone since what
// constitutes a valid string beyond this depends on what the field is
// meant to represent. In particular, whether whitespace is significant
// is something that the caller will have to decide.
//
export function
try_text (v: unknown): string | null
{
  return typeof v === "string" && v !== "" ? v : null;
}

// Return the boolean value or null if the value isn't a boolean.
//
// Note that false is a perfectly valid result here, so the caller should
// check the result against null when deciding whether decoding succeeded.
//
export function
try_flag (v: unknown): boolean | null
{
  return typeof v === "boolean" ? v : null;
}
