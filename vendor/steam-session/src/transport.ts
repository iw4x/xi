// The authentication code is concerned with invoking Steam service
// methods and interpreting their responses. How these requests actually
// make their way to Steam is something we leave to the caller.
//
// In particular, we already know which protobuf messages represent
// the arguments and results of the methods we invoke. So there is no
// reason for the transport to have any knowledge of their contents.
//
export interface service_request
{
  readonly method: string;
  readonly body:   Uint8Array;
}

// There is a distinction between failing to obtain a response from Steam
// and obtaining a response in which Steam tells us that it has refused
// the request.
//
// We expect the transport to propagate the former as an exception and
// make the latter available to us through the result code. Depending
// on the operation being performed, a result other than success may
// be something we know how to deal with (an incorrect guard code, for
// example).
//
// The body may be empty, particularly if Steam has refused the request.
//
export interface service_response
{
  readonly eresult: number;
  readonly message: string;
  readonly body:    Uint8Array;
}

export interface transport
{
  // Issue the request and wait for the corresponding response.
  //
  // Note that there is nothing requiring successive calls to be made
  // over the same underlying connection. The particulars of maintaining
  // the connection belong to the transport implementation.
  //
  // We expect to be able to abandon the wait for the response through
  // the supplied signal. Whether the transport can cancel the request
  // itself is a separate matter since it may have already made its
  // way to Steam.
  //
  call (rq: service_request, sig: AbortSignal): Promise<service_response>;
}
