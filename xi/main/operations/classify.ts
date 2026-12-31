import type {
  failure,
} from "../../shared/view";

import type {
  cdn_error,
  library_result,
  steam_error,
  tree_error,
} from "../core/contract";

// Convert the error encountered in the course of performing an operation
// to the failure that we can present to the user.
//
// We do this at the operation boundary where we still know enough about
// what we were doing to make sense of the error. By the time the machine
// gets the failure, it should have all the information it needs to decide
// what to do with it. In particular, it shouldn't need to know anything
// about the error reporting conventions of Node or the Steam library.
//
// Note that the code identifies what went wrong with some degree of
// precision whereas the class describes the nature of the failure as far
// as the machine is concerned. There can thus be quite a few different
// codes that all fall into the same class.
//

// The file system errors for which we have something more useful to tell
// the user than that a file system operation has failed.
//
// Note that running out of the space available to the user (EDQUOT) is
// much the same as running out of space on the file system (ENOSPC) as
// far as we are concerned. In either case we cannot proceed with the
// installation until some more space is made available.
//
// Similarly, the distinction between a file that we don't have permission
// to write to and one that resides on a read-only file system is of little
// use to the user at this point.
//
// The interesting one here is EBUSY. On Windows, Node maps a sharing
// violation to this code. In particular, this is something we can run
// into when trying to replace a file that IW4x still has open.
//
// @@ We may have to revisit the treatment of EACCES/EPERM on Windows if
//    there are circumstances in which having a file open in another
//    process results in one of these.
//
const file_errors: readonly (readonly [string, failure])[] = [
  ["ENOSPC", {code: "XI-3000", class: "no_space"}],
  ["EDQUOT", {code: "XI-3000", class: "no_space"}],
  ["EACCES", {code: "XI-3001", class: "other"}],
  ["EPERM",  {code: "XI-3001", class: "other"}],
  ["EROFS",  {code: "XI-3001", class: "other"}],
  ["EBUSY",  {code: "XI-3003", class: "in_use"}],
];

// Return the failure corresponding to an exception caught in the course
// of a file system operation.
//
export function
classify_error (e: unknown): failure
{
  // What we are normally dealing with here is an exception thrown by one
  // of the Node file system functions. Such an exception is an Error
  // with a code property containing a symbolic name of the error (for
  // example, ENOSPC).
  //
  // Of course, the fact that we caught an exception in the course of
  // performing a file system operation doesn't necessarily mean that
  // it came from the file system. It could have come from some other
  // code involved in performing the operation.
  //
  // So see if what we got at least looks like the sort of exception we
  // expect from Node before trying to make sense of its code.
  //
  const code = e instanceof Error && "code" in e && typeof e.code === "string"
    ? e.code
    : null;

  // If there is no code that we can work with, then there is very little
  // we can say about the nature of the failure. In particular, we don't
  // even know whether it was a file system error in the first place.
  //
  // Note that we don't try to infer anything from the exception's
  // message. The wording of the message is an implementation detail
  // of whatever happened to throw the exception.
  //
  if (code === null)
    return {code: "XI-0000", class: "other"};

  // See if this is one of the errors that we know how to deal with (see
  // above). We don't expect the table to grow particularly large since
  // there is little point in assigning a separate failure to every
  // error the underlying file system can return.
  //
  // For example, ENOENT here could mean any number of things depending
  // on which file system operation failed. We would need to know what
  // we were trying to do with the file to say anything useful about
  // its absence.
  //
  // If an operation knows enough about such an error to give it a more
  // useful meaning, then presumably it should have dealt with it before
  // calling us. Here we fall back to the generic file system failure.
  //
  return file_errors.find (([c]) => c === code)?.[1] ??
         {code: "XI-3002", class: "other"};
}

// Return the failure corresponding to an error from the CDN.
//
// Note that by the time we get here the operation must have established
// that the request has actually failed. In particular, an aborted request
// is dealt with by the operation as part of its cancellation handling
// (hence the somewhat peculiar argument type).
//
export function
classify_cdn (e: Exclude<cdn_error, {readonly kind: "aborted"}>): failure
{
  switch (e.kind)
  {
    // We couldn't complete the request. As far as we are concerned this
    // may well be a transient problem that will have gone away by the
    // time the user tries again.
    //
    case "network":
      return {code: "XI-4000", class: "network"};

    // We got something back from the CDN but couldn't make sense of it
    // according to the format we expect.
    //
    // One way we could end up here, for example, is if an older version
    // of the installer is presented with a document that uses a format
    // it doesn't know about.
    //
    case "invalid":
      return {code: "XI-4001", class: "other"};

    // We got some content from the CDN but couldn't establish that it
    // was the content we requested.
    //
    // Keep this separate from the above case since here we know enough
    // about what we were supposed to get to establish that something is
    // wrong with the content itself.
    //
    case "corrupt":
      return {code: "XI-4002", class: "other"};

    // The server responded to the request but with an HTTP status that
    // the CDN implementation couldn't deal with.
    //
    // Note that we can get here with a perfectly functional network
    // connection (for example, if a document refers to an object that
    // hasn't made it onto the CDN).
    //
    // @@ Perhaps we should distinguish some of the status codes here
    //    (503 in particular). For now we treat any such response as
    //    a failure on the CDN side.
    //
    case "status":
      return {code: "XI-4003", class: "other"};
  }
}

// Return the failure corresponding to an error encountered by one of
// the file tree operations.
//
export function
classify_tree (e: tree_error): failure
{
  switch (e.kind)
  {
    // The tree operation came across a link where it couldn't permit
    // one. We have a separate failure for this since the file system
    // itself may have been perfectly happy to let us proceed.
    //
    // It is the tree operation that has decided it cannot proceed
    // without potentially operating on something outside the tree
    // it was supposed to be dealing with.
    //
    case "link":
      return {code: "XI-3004", class: "other"};

    // Something at the path prevents the tree operation from doing
    // what it intended to do.
    //
    // Note that the operation may have been able to establish this
    // without attempting the actual modification of the file system.
    // So here too we have a failure that originates in the semantics
    // of the tree operation itself.
    //
    case "blocked":
      return {code: "XI-3005", class: "other"};

    // The tree operation failed trying to do something with the file
    // system. In this case it has preserved the original exception for
    // us and we can classify it in the same way as if the operation
    // had made the file system call itself.
    //
    // In particular, wrapping the exception in a tree error shouldn't
    // cause us to lose the fact that we ran out of disk space.
    //
    case "io":
      return classify_error (e.cause);
  }
}

// Return the failure corresponding to an error from a call made through
// a Steam session.
//
// Here we have the somewhat interesting situation where Steam has its
// own rather extensive set of error codes (EResult) that we would like
// to preserve in some form in the failure presented to the user.
//
export function
classify_steam (e: steam_error): failure
{
  switch (e.kind)
  {
    // Steam got back to us with an EResult indicating that it couldn't
    // do what we asked it to do.
    //
    // Since these values are already assigned by Steam, we reserve the
    // XI-1xxx range for them and use the EResult value to derive the
    // failure code. This way, if a user reports one of these codes,
    // we can work out what Steam told us without having to maintain
    // a separate table of the corresponding failure codes.
    //
    // For example, EResult 15 becomes XI-1015.
    //
    // Note that we currently classify all such results as "other".
    // Presumably an operation that knows how to deal with a particular
    // EResult will already have done so by the time we get here.
    //
    // @@ This assumes that EResult values continue to fit into three
    //    decimal digits. Should Steam ever assign one that doesn't,
    //    we will have to revisit how we derive these codes.
    //
    case "eresult":
      return {code:  `XI-1${String (e.eresult).padStart (3, "0")}`,
              class: "other"};

    // We couldn't obtain a good copy of a depot chunk. Note that by
    // the time this error gets to us, the Steam implementation has
    // already exhausted whatever attempts it makes to obtain the
    // chunk again.
    //
    // There is little point in interpreting this as an ordinary
    // network failure here since we did manage to receive the data
    // and establish that it wasn't what we expected.
    //
    case "corrupt":
      return {code: "XI-2002", class: "other"};

    // In both of these cases we couldn't complete the call to Steam
    // and don't have an EResult that would tell us why.
    //
    // For now we assume that something went wrong communicating with
    // Steam and present it to the user as a network failure.
    //
    // @@ The "other" case is perhaps a bit too broad for this. We
    //    should revisit it once we have some idea of what exceptions
    //    actually make their way here from the Steam implementation.
    //    In particular, there could be errors for which trying the
    //    operation again is unlikely to accomplish anything.
    //
    case "timeout":
    case "other":
      return {code: "XI-2000", class: "network"};
  }
}

export function
classify_library (r: library_result): failure | null
{
  switch (r.kind)
  {
    case "done":           return null;
    case "steam_running":  return {code: "XI-6001", class: "other"};
    case "access_refused": return {code: "XI-6002", class: "other"};
  }
}
