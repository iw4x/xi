import {
  Root,
} from "protobufjs";

import type {
  INamespace,
} from "protobufjs";

import type {
  fields,
} from "./fields";

export interface codec<message extends string>
{
  readonly encode: (m: message, v: fields) => Uint8Array;
  readonly decode: (m: message, b: Uint8Array) => fields;
}

export function
make_codec<message extends string> (d: INamespace): codec<message>
{
  // We already have the protobuf definitions in the JSON descriptor
  // representation understood by protobufjs. Construct the namespace
  // hierarchy once so that we can subsequently look up the individual
  // message types as we encounter them.
  //
  // Note that the set of message names we expose to the caller is
  // supplied as a type parameter. The descriptor may contain other
  // message types (in particular, those referenced by the messages
  // we are interested in) which the caller has no reason to encode or
  // decode directly.
  //
  const root = Root.fromJSON (d);

  return {
    encode: (m, v): Uint8Array =>
    {
      // We use ordinary JavaScript objects to represent the messages on
      // our side. Some of the values in these objects may have a slightly
      // different representation from what the protobuf encoder expects
      // to find in a message of the corresponding type.
      //
      // For example, we normally represent 64-bit integers as decimal
      // strings. There is no reason for the caller constructing such a
      // message to know how protobufjs represents a 64-bit integer
      // internally.
      //
      // Let fromObject() do whatever conversion is necessary according
      // to the message definition before attempting to encode it.
      //
      // @@ Note that fromObject() is fairly permissive about what it
      //    accepts. Perhaps we should do some verification of our own
      //    if we end up relying on this interface to encode information
      //    obtained from less controlled sources.
      //
      const t = root.lookupType (m);
      return t.encode (t.fromObject (v)).finish ();
    },

    decode: (m, b): fields =>
    {
      const t = root.lookupType (m);

      // There are some decisions we have to make about how the values
      // decoded by protobufjs should be represented to the rest of the
      // code.
      //
      // In particular, a fair number of the IDs we encounter in the
      // Steam protocol are 64-bit integers. We are mostly interested
      // in retaining these values and being able to tell them apart.
      // Occasionally we may have to put one into a URL.
      //
      // A decimal string is sufficient for all these purposes and avoids
      // the loss of precision that converting such a value to a
      // JavaScript number could entail.
      //
      // For enumerations we are normally interested in the underlying
      // numeric value. This is particularly useful when dealing with
      // result codes from Steam, some of which may have been introduced
      // since we obtained our copy of the protobuf definitions.
      //
      // Another convenience afforded by toObject() is that it can
      // supply the default values for fields that weren't explicitly
      // present in the encoded message. Similarly, we can have it
      // represent an absent repeated field as an empty array.
      //
      // This saves the callers from having to account for the omission
      // of such fields every time they examine a message.
      //
      // @@ As a consequence of supplying defaults here, we may no
      //    longer be able to tell whether the sender actually supplied
      //    a particular value or we obtained it from the message
      //    definition. So far we haven't needed this distinction.
      //
      const r: fields = t.toObject (t.decode (b), {
        longs:    String,
        enums:    Number,
        defaults: true,
        arrays:   true,
      });
      return r;
    },
  };
}
