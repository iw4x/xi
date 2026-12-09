// Contract violations: a broken invariant, which is a bug in Xi and never
// an expected failure. Expected failures are values (see an operation's
// outcome), so nothing but the runtime's last-resort handler catches a
// contract_error.
//

export class contract_error extends Error
{
  constructor (what: string)
  {
    super (what);
    this.name = "contract_error";
  }
}

// Throw contract_error with the description of what we expected unless the
// condition holds.
//
export function
expect (condition: boolean, what: string): asserts condition
{
  if (!condition)
    throw new contract_error (what);
}

// End an exhaustive switch over a union. The parameter's type makes a
// missing case a type error. If a value gets here anyway (one that the type
// says can't exist, from a cast at a boundary, say), throw contract_error.
//
export function
unreachable (v: never): never
{
  throw new contract_error (`unexpected value ${JSON.stringify (v)}`);
}
