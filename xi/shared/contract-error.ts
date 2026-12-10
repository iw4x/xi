// An exception that indicates a violation of an internal contract. The
// idea here is that an operation which can legitimately fail describes
// that failure as part of its outcome (see the respective operation's
// contract). The caller can then decide how to proceed based on that
// outcome.
//
// If we end up throwing a contract_error, then something has gone wrong
// with the implementation itself. In particular, we may no longer be in
// a state in which it is safe to proceed with the operation.
//
// For this reason a contract_error should propagate all the way to the
// runtime's last-resort exception handler. Be careful when catching
// exceptions from the underlying implementation of an operation not to
// inadvertently turn one of these into an ordinary operation failure.
//
export class contract_error extends Error
{
  constructor (what: string)
  {
    super (what);

    // Give the exception its own name so that it is apparent from the
    // exception's textual representation that we have a contract
    // violation (for example, when looking at a stack trace in the log).
    //
    this.name = "contract_error";
  }
}

// Check an invariant that the rest of the implementation relies on. The
// description should preferably tell us what was expected at this point
// in the code so that we have some idea of which assumption no longer
// holds when looking at the resulting exception.
//
export function
expect (condition: boolean, what: string): asserts condition
{
  // Note that this check is performed in production builds as well.
  // Once we have established an invariant with expect(), the code that
  // follows is free to rely on it for the remainder of its validity.
  //
  // The assertion in the return type allows us to express this to the
  // TypeScript compiler. For example, if we expect an optional value
  // to be present, then the compiler knows that it is present on return
  // from this function and we don't need to assert this again at each
  // subsequent use of the value.
  //
  if (!condition)
    throw new contract_error (what);
}

// Normally used at the end of a switch over a discriminated union where
// we expect to have dealt with every member of the union.
//
// The idea is to let the compiler check this for us. If we subsequently
// extend the union and forget to account for the new member in one of
// the switches, then the argument at that particular call to
// unreachable() will no longer be of type never and we will get a
// compilation error.
//
export function
unreachable (v: never): never
{
  // So how could we actually end up here? Note that the fact that the
  // compiler has narrowed the type of a value to never doesn't mean
  // that such a value cannot make its way here at runtime. For example,
  // we could have incorrectly asserted the type of a value obtained
  // from some external source earlier on.
  //
  // Presumably there is a bug somewhere in the code that established
  // the type of this value. Include the value itself in the exception
  // since it may give us a better idea of where it came from.
  //
  // @@ For now we assume the value can be represented as JSON. If this
  //    turns out to be too optimistic, we may need to make an allowance
  //    for JSON.stringify() itself throwing an exception (a circular
  //    object, for example). Ideally we would still report this as a
  //    contract violation in that case.
  //
  throw new contract_error (`unexpected value ${JSON.stringify (v)}`);
}
