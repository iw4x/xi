import {
  createWriteStream,
} from "node:fs";

import {
  mkdir,
  rename,
  stat,
} from "node:fs/promises";

import {
  join,
} from "node:path";

import {
  not_found,
} from "../platform/file-error";

import type {
  log_fields,
  logger,
} from "../core/contract";

// The implementation of the logger contract used by the application. We
// represent each occurrence as a single JSON object terminated with a
// newline. This way we can read the log one record at a time without having
// to parse the entire file (which may be incomplete if the process didn't
// get a chance to exit normally).
//
// The logger itself has no notion of where the log ends up. Normally we
// write it to a file and, in a development build, to standard error as
// well. Both destinations receive the same representation of a record.
//
// There is some care involved in what we put into the log, especially in
// the case of errors originating in the libraries we use. See
// serialize_error() for details.
//

// A destination for the serialized log records. We expect write() to be
// non-throwing since the caller may already be in the process of handling
// an error. Failing to write the log should leave that caller free to
// finish whatever it was doing.
//
export interface log_sink
{
  write (line: string): void;
}

type level = "debug" | "info" | "warn" | "error";

// The error properties that we are prepared to examine. Note that some of
// these come from Node while eresult, for example, comes from Steam.
//
const error_fields = [
  "name", "message", "code", "errno", "eresult", "stack",
] as const satisfies readonly string[];

// Extract the part of an error object that we can reasonably include in
// the log.
//
export function
serialize_error (e: unknown): Record<string, string | number>
{
  // JavaScript allows throwing pretty much anything. In particular, the
  // thrown value could be an object belonging to the operation that failed
  // and could contain information that was never meant to leave that
  // operation (think of the Steam sign-in request, for example).
  //
  // We have no convention governing such values and so the only thing we
  // record about them is their type. Note that typeof null gives us
  // "object", which would be somewhat misleading here.
  //
  if (!(e instanceof Error))
    return {type: e === null ? "null" : typeof e};

  const r: Record<string, string | number> = {};

  // One might be tempted to simply copy the error object's properties.
  // Apart from the problem of including arbitrary application data in the
  // log, this would miss some of the more useful information. For example,
  // message and stack are normally non-enumerable and name may come from
  // the prototype.
  //
  // So we look up each property that we know something about individually.
  // We use Reflect.get() here since some of these properties are extensions
  // to Error provided by the library that produced the error.
  //
  for (const k of error_fields)
  {
    const v: unknown = Reflect.get (e, k);

    // We only take the value if it has the representation we expect. There
    // is nothing preventing a library from putting, say, another object
    // into code, in which case we have the same problem as with the
    // original error object.
    //
    // @@ The property name and type are about as much as we can check here.
    //    A library could include sensitive information in the message
    //    itself (and, by extension, in the stack). We may need to sanitize
    //    errors from certain services before passing them to the logger.
    //
    // @@ Note that looking up the property may execute a getter supplied by
    //    the error's implementation. Should we guard against exceptions
    //    from such getters here?
    //
    if (typeof v === "string" || typeof v === "number")
      r[k] = v;
  }

  return r;
}

export class json_logger implements logger
{
  readonly #sinks: readonly log_sink[];
  readonly #now:   () => Date;

  constructor (sinks: readonly log_sink[], now: () => Date = () => new Date ())
  {
    // The set of destinations is established by whoever creates the logger.
    // In particular, the logger can be used before the log file is
    // available, including with no destinations at all.
    //
    // We make obtaining the current time part of the construction of the
    // logger so that a test can produce records whose contents are known
    // in advance.
    //
    this.#sinks = sinks;
    this.#now   = now;
  }

  debug (what: string, fields?: log_fields): void
  {
    this.#record ("debug", what, fields, null);
  }

  info (what: string, fields?: log_fields): void
  {
    this.#record ("info", what, fields, null);
  }

  warn (what: string, fields?: log_fields): void
  {
    this.#record ("warn", what, fields, null);
  }

  error (what: string, e: unknown, fields?: log_fields): void
  {
    // The error is the one piece of information supplied to the logger for
    // which we don't know the representation in advance. Deal with it here
    // so that by the time we get to assembling the record it has the same
    // form regardless of where the error came from.
    //
    // Note that we supply it as an extra field, which takes precedence over
    // the fields supplied by the caller (see record() below).
    //
    this.#record ("error", what, fields, {error: serialize_error (e)});
  }

  #record (l: level,
           what: string,
           fields: log_fields | undefined,
           extra: Readonly<Record<string, unknown>> | null): void
  {
    // There is a distinction between the part of a record that describes
    // the occurrence itself and the information that the caller supplies
    // about it. The former is established here and has the same meaning in
    // every record we produce.
    //
    // Put this part first so that, when reading the log by hand, we can
    // normally tell what happened without having to look very far into
    // the line. The timestamp is in UTC so that records from different
    // machines can be interpreted without knowing their local time zones.
    //
    const r: Record<string, unknown> = {
      time:  this.#now ().toISOString (),
      level: l,
      what,
    };

    // There are potentially two sources of additional information about
    // this occurrence. The caller supplies fields relevant to the
    // operation it is performing and the logger itself may have something
    // to say about the occurrence (the serialized error, for example).
    //
    // We merge the two here with the logger's contribution coming last.
    // This way an error record always gets the error that was passed to
    // error(), even if the caller happened to use the same field name for
    // something else.
    //
    for (const [k, v] of Object.entries ({...fields, ...extra}))
    {
      // We still need to keep the result of the above merge from
      // replacing anything we have already put into the record. For
      // example, an operation may have a level field with a meaning that
      // has nothing to do with the severity of the occurrence.
      //
      // Note that we check for an own property since the record inherits
      // the usual Object properties, none of which are part of the
      // record as far as the log format is concerned.
      //
      // @@ We are relying on the field names being under application
      //    control here. In particular, assigning to __proto__ on an
      //    ordinary object has special semantics. Perhaps we should
      //    construct the record without a prototype?
      //
      if (!Object.hasOwn (r, k))
        r[k] = v;
    }

    // Serialize the record once, including its terminating newline. Note
    // that JSON.stringify() takes care of newlines in the field values
    // (the error stack will normally contain quite a few of them), so the
    // record still occupies exactly one line in the resulting log.
    //
    // Doing this before writing to any of the destinations means they all
    // see precisely the same record.
    //
    // @@ This assumes the fields satisfy the serialization requirements
    //    of the logger contract. Should that assumption prove too easy
    //    to violate, we may need to deal with serialization failures here.
    //
    const line = JSON.stringify (r) + "\n";

    for (const s of this.#sinks)
      s.write (line);
  }
}

// A log destination that needs to be closed as part of shutting down the
// application. There may still be records queued for writing when we get
// to close(), so the caller waits for the stream to finish before exiting.
//
export interface log_file extends log_sink
{
  close (): Promise<void>;
}

// The size above which we retire the existing log file on the next start.
//
// Note that this is the threshold for retaining a log from a previous
// invocation of the application. A log can grow beyond this size in the
// course of a single invocation.
//
const max_log_size = 1024 * 1024;

// Open the application's log file, retiring the previous one if necessary.
//
// We consider having a log file optional as far as starting the application
// is concerned. As a result, the returned destination may effectively
// discard everything written to it.
//
export async function
open_log_file (dir: string): Promise<log_file>
{
  const path = join (dir, "xi.log");

  try
  {
    // The directory may not exist yet (for example, on the first start
    // after installing Xi). It is fine for it to already exist and so
    // there is no need to check for that separately.
    //
    await mkdir (dir, {recursive: true});

    // We rotate the log here, before opening it for writing. The idea is
    // to retain some information from previous invocations without
    // accumulating log files indefinitely.
    //
    // In particular, the previous invocation may have failed in some way
    // that prompted the user to start the application again. Starting
    // with an empty log unconditionally would make investigating such
    // failures rather difficult.
    //
    // Once the file has grown large enough, keep it under a separate name
    // and let the current invocation start a new one. We only keep one
    // such file for now.
    //
    // @@ This should be sufficient for the amount of information we
    //    currently expect to log. If an invocation can be sufficiently
    //    long-lived for the log to become a problem in its own right,
    //    then we will probably need to revisit this arrangement.
    //
    if ((await stat (path)).size > max_log_size)
      await rename (path, join (dir, "xi.old.log"));
  }
  catch (e)
  {
    // A missing log file is quite normal here since this may be the first
    // invocation of the application. We will let the stream create the
    // file when we open it below.
    //
    // For other file system errors we give up on using a log file. There
    // is little sense in failing to start an otherwise usable application
    // just for the sake of recording what it is doing. In particular,
    // there may still be another log destination available.
    //
    // Return a destination with the same interface so that the code
    // responsible for shutting down the application need not distinguish
    // this case from the normal one.
    //
    // @@ Strictly speaking, ENOENT could have come from one of the other
    //    file system operations above. In that case opening the stream
    //    may well fail too, which we deal with below.
    //
    if (!not_found (e))
      return {write: (): void => {}, close: () => Promise.resolve ()};
  }

  // Open the file for appending. In the usual case we still have the log
  // from the previous invocation and want the first record from this
  // invocation to follow whatever was recorded there.
  //
  // Note that createWriteStream() opens the file asynchronously. The
  // fact that it returned a stream doesn't yet mean that we have managed
  // to open the file.
  //
  // @@ If the previous invocation was interrupted in the middle of
  //    writing a record, the file may not end with a newline. In this
  //    case the first record we append will be part of that incomplete
  //    line. Should we check for this before opening the file?
  //
  const s = createWriteStream (path, {flags: "a"});

  // A failure to open the file and a failure to write to an already open
  // file are reported in the same way, via the stream's error event.
  // Install the handler before handing the stream over to the caller.
  //
  // For now we simply ignore such errors. There may be no other
  // destination to which we could report them and attempting to report
  // them through the logger itself would potentially bring us back here.
  //
  // Note that without this handler Node would treat an emitted error as
  // an unhandled exception, which is particularly undesirable considering
  // that having a log file is optional in the first place.
  //
  s.on ("error", () => {});

  return {
    write: (line): void =>
    {
      // The stream takes care of queuing the records and writing them in
      // the order in which it receives them. This lets the caller record
      // an occurrence without having to wait for the corresponding file
      // system operation.
      //
      // Note that write() may tell us that there is more data queued than
      // the stream would normally like to keep in memory. For now we
      // assume that the rate at which we produce log records is modest
      // enough for this not to be a concern.
      //
      // @@ If this assumption turns out to be incorrect, we will need
      //    some provision for bounding the amount of pending log data.
      //    The logger contract gives us no way to ask the caller to wait.
      //
      s.write (line);
    },

    close: () => new Promise<void> ((resolve) =>
    {
      // By the time we get here the application should have finished
      // producing log records. Tell the stream that there will be no more
      // data coming and give it a chance to finish writing whatever it
      // still has queued.
      //
      // Note that we are waiting for the stream to finish its writes.
      // We make no provision for synchronizing the file's contents with
      // the underlying storage.
      //
      // @@ We should probably revisit what happens here if the stream
      //    has already failed. In particular, we want to make sure the
      //    application can still finish shutting down.
      //
      s.end (resolve);
    }),
  };
}

export const stderr_sink: log_sink = {
  write: (line) =>
  {
    // This destination is primarily useful during development, where we
    // want to see what the application is doing from the terminal in
    // which it was started.
    //
    // The lifetime of this stream is managed by Node and so there is
    // nothing corresponding to log_file::close() that we need to do here.
    //
    // @@ The non-throwing sink contract may need some attention here,
    //    especially if standard error is redirected to a pipe whose
    //    reading end has been closed.
    //
    process.stderr.write (line);
  },
};
