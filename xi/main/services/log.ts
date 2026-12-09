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

// The log: one JSON object per line, written to the sinks given (the log
// file, and standard error in a development build).
//
// A record has the time, the level and what happened first, then its
// fields, which can't replace those three, and an error goes through an
// allow-list of its properties: an error object can carry anything,
// credentials included, and only these are known to be safe.
//

// Where the lines go. A sink never throws: there is nowhere left to report
// a failure to log.
//
export interface log_sink
{
  write (line: string): void;
}

type level = "debug" | "info" | "warn" | "error";

const error_fields = [
  "name", "message", "code", "errno", "eresult", "stack",
] as const satisfies readonly string[];

// Return the error's allowed properties that have a plain value, and for a
// thrown value that isn't an Error, its type alone.
//
export function
serialize_error (e: unknown): Record<string, string | number>
{
  if (!(e instanceof Error))
    return {type: e === null ? "null" : typeof e};

  const r: Record<string, string | number> = {};

  for (const k of error_fields)
  {
    const v: unknown = Reflect.get (e, k);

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
    this.#record ("error", what, fields, {error: serialize_error (e)});
  }

  #record (l: level,
           what: string,
           fields: log_fields | undefined,
           extra: Readonly<Record<string, unknown>> | null): void
  {
    const r: Record<string, unknown> = {
      time:  this.#now ().toISOString (),
      level: l,
      what,
    };

    for (const [k, v] of Object.entries ({...fields, ...extra}))
    {
      if (!Object.hasOwn (r, k))
        r[k] = v;
    }

    const line = JSON.stringify (r) + "\n";

    for (const s of this.#sinks)
      s.write (line);
  }
}

// The log file, which is closed (and its lines flushed) at exit.
//
export interface log_file extends log_sink
{
  close (): Promise<void>;
}

// The largest log we keep before starting a new one at start.
//
const max_log_size = 1024 * 1024;

// Open xi.log in the directory, after moving one above the size limit to
// xi.old.log. A failure to do either leaves us without a log file, which
// isn't a reason to fail the start.
//
export async function
open_log_file (dir: string): Promise<log_file>
{
  const path = join (dir, "xi.log");

  try
  {
    await mkdir (dir, {recursive: true});

    if ((await stat (path)).size > max_log_size)
      await rename (path, join (dir, "xi.old.log"));
  }
  catch (e)
  {
    if (!not_found (e))
      return {write: (): void => {}, close: () => Promise.resolve ()};
  }

  const s = createWriteStream (path, {flags: "a"});

  s.on ("error", () => {});

  return {
    write: (line): void => {s.write (line);},
    close: () => new Promise<void> ((resolve) => {s.end (resolve);}),
  };
}

export const stderr_sink: log_sink = {
  write: (line) => {process.stderr.write (line);},
};
