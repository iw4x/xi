// A value that must never end up in a log, a view, the state and the
// record: the password, the Steam Guard code and the refresh token.
//
// Everything that turns an object into text gets [redacted]: conversion to a
// string, JSON, and Node's inspection (which console.log() and the loggers
// use). The value itself is in a private field, which enumerating the object
// doesn't see and structured cloning doesn't copy, so it doesn't leave the
// process by accident either. The one way to get at it is reveal(), which we
// call only at the point of handing the value to steam-user and to the
// credential store.
//
export class secret
{
  readonly #value: string;

  constructor (value: string)
  {
    this.#value = value;
  }

  reveal (): string
  {
    return this.#value;
  }

  toString (): string
  {
    return "[redacted]";
  }

  toJSON (): string
  {
    return "[redacted]";
  }

  // Node looks up this symbol when it inspects an object. We can't import
  // util.inspect.custom here (see the policy for shared/), but the symbol is
  // a registered one, so this is the same symbol.
  //
  [Symbol.for ("nodejs.util.inspect.custom")] (): string
  {
    return "[redacted]";
  }
}
