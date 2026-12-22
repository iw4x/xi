export const eresult_ok = 1;

export class steam_error extends Error
{
  readonly eresult: number | null;

  constructor (message: string, eresult: number | null = null)
  {
    // Quite often when Steam refuses a request there is something we can
    // do about it depending on why the request was refused (for example,
    // ask the user for another guard code).
    //
    // Keep the original EResult around so that the code dealing with
    // the failure doesn't have to infer its meaning from the diagnostic
    // text, which may itself have come from Steam.
    //
    // We use the same exception for failures that occur on our side,
    // such as being unable to interpret a response. In this case there
    // isn't necessarily a corresponding Steam result that we could
    // reasonably associate with the failure, hence null.
    //
    super (message);
    this.name = "steam_error";
    this.eresult = eresult;
  }
}

export function
abort_reason (sig: AbortSignal): Error
{
  // Ordinarily the reason associated with an aborted signal will already
  // be an exception of some sort. If this is the case, preserve it since
  // the code that initiated the abort may have had something more
  // specific to say about why it did so.
  //
  // There is nothing preventing the caller from aborting a signal with
  // some arbitrary JavaScript value as its reason, though. We would
  // like the code dealing with a failed operation to be able to assume
  // that it has received an Error.
  //
  // In the absence of one, all we can reasonably say about the operation
  // is that it was cancelled.
  //
  const r: unknown = sig.reason;
  return r instanceof Error ? r : new steam_error ("cancelled");
}

export function
check_eresult (eresult: number, message: string): void
{
  // Steam uses the EResult value to indicate whether it has managed to
  // do what we asked of it. Depending on which part of Steam we are
  // talking to, it may have supplied some text describing the failure.
  //
  // Use that text if we have it. Otherwise include the result code in
  // the diagnostic since it may be the only indication we have of what
  // went wrong.
  //
  // Note that irrespective of what we choose to say in the diagnostic,
  // we retain the original result code in the exception. The caller
  // may know how to deal with this particular failure.
  //
  if (eresult !== eresult_ok)
  {
    const s = message === "" ? `eresult ${String (eresult)}` : message;
    throw new steam_error (s, eresult);
  }
}
