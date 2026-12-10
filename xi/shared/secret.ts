// A value whose contents must remain private to the part of the main
// process that deals with credentials.
//
// The idea here is to make it reasonably difficult to disclose a credential
// inadvertently. For example, it is quite natural to include the arguments
// to an operation in a diagnostic when trying to figure out why the
// operation has failed. If one of those arguments happens to contain a
// password, then we would like such a diagnostic to be safe without the
// code issuing it having to know anything about credentials.
//
// Note that wrapping a value in secret does not make it permissible to
// include it in the machine's state. In particular, a presentation should
// be constructed such that there is no credential in it to begin with.
// The same applies to the installation record.
//
// There are places where we do need the actual string (when passing a
// password to steam-user, for example). We make such places apparent in
// the code by requiring an explicit call to reveal().
//
// @@ We could conceivably arrange for the lifetime of the underlying value
//    to be shorter than that of the object. With JavaScript strings being
//    immutable and the lifetime of their storage being outside of our
//    control, it is unclear how much this would buy us.
//
export class secret
{
  readonly #value: string;

  constructor (value: string)
  {
    // Note that this has to be a JavaScript private field. A TypeScript
    // private member would still be an ordinary property of the object
    // as far as the runtime is concerned and any code that enumerates
    // the object's properties would be able to get at its value.
    //
    // Another useful property of a private field is that the structured
    // clone algorithm does not copy it. So if we inadvertently pass a
    // secret to Electron's IPC machinery, the resulting object on the
    // receiving end will have no credential in it.
    //
    this.#value = value;
  }

  reveal (): string
  {
    // As a rule, defer this call until we are about to pass the value to
    // the code that actually needs it. For example, if an operation needs
    // a password at some later point in its execution, then have it keep
    // the secret around until that point.
    //
    // Once we return the string from here, there is nothing this class
    // can do to prevent it from finding its way into a diagnostic.
    //
    return this.#value;
  }

  toString (): string
  {
    // Consider what happens if someone includes a secret in a diagnostic
    // by interpolating it into a string. We want the resulting text to
    // indicate that there was a value here which we intentionally did not
    // print.
    //
    // In particular, the representation should be the same regardless of
    // what the underlying string contains (including the empty string).
    //
    return "[redacted]";
  }

  toJSON (): string
  {
    // Normally JSON.stringify() would produce an empty object for an
    // instance of secret since there are no enumerable own properties.
    // This is safe as far as the contents of the credential are concerned
    // but makes for a somewhat confusing diagnostic.
    //
    // Return the same representation as toString() so that, when looking
    // at the JSON representation of an object, we can tell which of its
    // values were deliberately withheld.
    //
    return "[redacted]";
  }

  [Symbol.for ("nodejs.util.inspect.custom")] (): string
  {
    // Node's object inspection machinery does not normally go through
    // toString() when printing an object. In particular, logging a secret
    // with console.log() is a different case from interpolating it into
    // the string passed to console.log().
    //
    // And since we can quite easily end up inspecting a secret indirectly
    // (as a member of the object we are interested in, for example), it
    // seems appropriate to handle this at the level of secret itself.
    //
    // Normally we would specify this member using util.inspect.custom.
    // Note, though, that this class is in shared/ where we cannot depend
    // on Node. The symbol in question is registered in the global symbol
    // registry under a documented key, so we can obtain the same symbol
    // without importing anything from node:util.
    //
    return "[redacted]";
  }
}
