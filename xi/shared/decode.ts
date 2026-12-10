// A few primitives for decoding values whose representation is outside of
// our control.
//
// The assumption we make throughout this implementation is that the value
// we are asked to decode has already been reconstructed from some external
// representation. In the case of a message received over IPC, this is done
// for us by Electron's implementation of the structured clone algorithm.
// In the case of a document fetched from the CDN, this is done by
// JSON.parse().
//
// This is an important distinction as far as working with objects in
// JavaScript is concerned. If we were handed an arbitrary JavaScript
// object, then something as seemingly innocuous as reading one of its
// properties could result in the execution of code. With the values we
// deal with here, we know that the properties of the records we decode
// are data properties created in the receiving process.
//
// What we still have to be careful about, though, is the distinction
// between a property of the object itself and one that we get by virtue
// of its prototype. For example, the fact that o.toString yields a value
// tells us very little about whether there was a toString field in the
// message that we received. So the way we normally go about decoding a
// record is to establish what kind of object we have, establish which
// fields it actually contains, and only then start decoding their values.
//
// @@ If we ever find ourselves using these functions on arbitrary objects
//    from within the process, we will need to revisit the assumptions
//    made here. In particular, in the case of a proxy, we cannot even
//    establish what its own properties are without potentially executing
//    code supplied by whoever constructed it.
//

// Return the value as a record whose fields have yet to be checked, or
// null if we cannot treat it as such.
//
// Note that a successful result only establishes the kind of object we
// are dealing with. The caller still needs to establish which properties
// belong to the object itself before attempting to decode their values
// (normally with exact() or exact_optional() below).
//
export function
try_plain (v: unknown): Readonly<Record<string, unknown>> | null
{
  // Start with the cases where there is little point in examining the
  // object any further. Note that we need to check for null explicitly
  // since, somewhat unfortunately, typeof null is "object".
  //
  // Arrays are a little different in that they are objects and there is
  // nothing preventing us from accessing their properties by name. But
  // an array has its own representation in the messages that we decode
  // and we want the caller to use the corresponding decoder for it.
  //
  if (typeof v !== "object" || v === null || Array.isArray (v))
    return null;

  // At this point we know we have an object of some kind. It could still
  // be one of the objects for which the structured clone algorithm has
  // special handling (think of a Date, for example).
  //
  // What we are interested in here is an object that serves as a record
  // of named fields. For the values we expect to receive, we can establish
  // this by looking at the object's immediate prototype. An ordinary
  // object reconstructed in this context will have Object.prototype as
  // its prototype.
  //
  // We permit the prototype to be null as well. There is nothing about
  // decoding a record that requires it to inherit anything from
  // Object.prototype and an object without a prototype is perfectly
  // suitable for our purposes.
  //
  const p: unknown = Object.getPrototypeOf (v);

  if (p !== Object.prototype && p !== null)
    return null;

  // What we know about the object at this point is sufficient for the
  // purposes of the cast below. Note that we deliberately leave the type
  // of each field's value unknown. For all we know, the value of a field
  // that is supposed to contain a string could itself be another object
  // which will require decoding.
  //
  // The reason we expose the record as read-only is that we have no
  // business modifying the representation we are in the process of
  // decoding. The caller is expected to construct its result from the
  // values it manages to decode successfully.
  //
  // Note that the cast doesn't make an arbitrary property access valid.
  // In particular, the index signature of Record doesn't convey the fact
  // that a property may be inherited. This is something we establish
  // separately when checking the shape of the record.
  //
  return v as Readonly<Record<string, unknown>>;
}

// Check that the object's own properties correspond exactly to the
// specified set of fields.
//
// The fields argument is supplied by the decoder and we assume that each
// field is named once. A duplicate here would be a mistake in the
// implementation of the decoder.
//
export function
exact (o: Readonly<Record<string, unknown>>,
       fields: readonly string[]): boolean
{
  // What we want here is a complete account of the properties belonging
  // to the object itself. One might be tempted to use Object.keys() for
  // this since, in the normal course of things, it will give us exactly
  // what we need.
  //
  // But consider an object with all the expected fields and an extra
  // property that happens to be non-enumerable. Using Object.keys() we
  // would end up accepting this object as having precisely the expected
  // shape without having accounted for the extra property.
  //
  // Reflect.ownKeys() gives us the complete set, including symbol keys,
  // which we can then check against what the decoder expects. We don't
  // expect to encounter such properties in a record reconstructed from
  // one of the representations described above, but there is little
  // reason to leave them unaccounted for here.
  //
  const k = Reflect.ownKeys (o);

  // There are two things we need to establish about these keys. Every
  // field specified by the decoder must be present in the object and
  // every property of the object must correspond to a field specified
  // by the decoder.
  //
  // We can get away with checking membership in only one direction here.
  // Since the object's own keys are necessarily distinct and we assume
  // the same of fields, checking that the two sets have the same number
  // of elements is sufficient to establish the rest.
  //
  // To see why, suppose the object is missing one of the expected fields.
  // For the number of keys to still match, there would have to be some
  // other property in its place. The membership check would then fail
  // on this property.
  //
  // Note that we have established all of this without having to access
  // any of the object's property values. After a successful check the
  // caller knows that accessing any of the specified fields will give
  // it the value of a property belonging to the object itself.
  //
  // @@ We could make a set out of fields for the membership check, but
  //    the records we decode are normally small enough that constructing
  //    the set would probably amount to more work than simply looking
  //    through the array.
  //
  return k.length === fields.length &&
         k.every ((f) => typeof f === "string" && fields.includes (f));
}

// As exact() but permit the specified optional fields to be absent.
//
// We assume that the names in fields and optional are distinct when
// taken together. In particular, a field is described as either required
// or optional by the decoder.
//
// Note that optionality here concerns the presence of the property itself.
// An optional field that is present with the value undefined still counts
// as a property of the object. Whether such a value is valid is something
// the caller needs to establish when decoding the field.
//
export function
exact_optional (o: Readonly<Record<string, unknown>>,
                fields: readonly string[],
                optional: readonly string[]): boolean
{
  // Get the actual set of properties for the same reasons as in exact().
  // In particular, an inherited property cannot satisfy the requirement
  // that a field be present in the object.
  //
  const k = Reflect.ownKeys (o);

  // Here we can no longer make use of the fact that the two sets of keys
  // must be of the same size. The object may legitimately contain any
  // subset of the optional fields, including none of them.
  //
  // So start by accounting for every property that we actually found in
  // the object. Its name must be one that the decoder specified, either
  // as a required field or as an optional one. Any other property means
  // that we cannot interpret the object according to this description.
  //
  // Once we have established this, check that every required field is
  // actually present. The first check alone would accept an empty object
  // regardless of how many required fields we specified, since there
  // would be no property in the object for it to reject.
  //
  // Note that a successful result still leaves the presence of each
  // optional field to be established by the caller. In particular, if
  // the caller wants to distinguish an absent field from one whose value
  // is undefined, it needs to examine the object's own properties (with
  // Object.hasOwn(), for example). Simply accessing the property would
  // lose this distinction and could pick up an inherited value.
  //
  return k.every ((f) => typeof f === "string" &&
                         (fields.includes (f) || optional.includes (f))) &&
         fields.every ((f) => k.includes (f));
}

// Return the value if it is a non-empty string, and null otherwise.
//
// This establishes the minimum we normally expect of a textual field.
// Any further restrictions on its contents belong in the decoder that
// knows what the string represents.
//
export function
try_text (v: unknown): string | null
{
  // We are interested in a value that was actually represented as a
  // string. For example, if the sender supplied a number for a field
  // whose representation is a string, then we want decoding to fail.
  // Converting the number to a string here would conceal the fact that
  // the field had an unexpected representation.
  //
  // The same reasoning applies to the contents of the string. It might
  // seem reasonable to trim leading and trailing whitespace here, but
  // we don't know what significance that whitespace has to the caller.
  // Think, for example, of a credential whose leading space happens to
  // be part of its value.
  //
  // So for our purposes even a string consisting entirely of whitespace
  // is a valid result. If that makes no sense for the field being decoded,
  // then the decoder of that field is where we should reject it.
  //
  // We do reject the empty string here since the callers of this function
  // expect there to be some text. A field for which the empty string is
  // a meaningful value will need a different check.
  //
  return typeof v === "string" && v !== "" ? v : null;
}

// Return the boolean value or null if the value isn't a boolean.
//
// In particular, false is a successful decoding result. The caller
// should check for null to establish whether decoding failed.
//
export function
try_flag (v: unknown): boolean | null
{
  // There is a fairly important distinction here between a value that
  // represents a boolean and a value that JavaScript would interpret as
  // true or false in a boolean context.
  //
  // For example, consider what would happen if the sender supplied the
  // string "false" for a flag. Converting it with Boolean() would give
  // us true, at which point we would have successfully decoded a message
  // whose meaning is probably the opposite of what its sender intended.
  //
  // We expect the sender to have represented the flag as a boolean in
  // the first place. Both possible values are meaningful to the caller,
  // which is why we use null to indicate that we couldn't decode one.
  //
  return typeof v === "boolean" ? v : null;
}
