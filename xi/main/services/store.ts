import {
  readFile,
  rename,
} from "node:fs/promises";

import {
  node_atomic_ops,
  replace_file,
} from "../platform/atomic-file";

import {
  not_found,
} from "../platform/file-error";

import {
  format_record,
  newer_record,
  try_parse_record,
} from "./record";

import type {
  atomic_ops,
} from "../platform/atomic-file";

import type {
  commit_result,
  record,
  store,
  store_load,
} from "../core/contract";

// The installation record's store: state.json in the directory given.
//
// Commits are applied in call order, one at a time: each waits for the one
// before it, whatever its outcome, so a commit never overwrites a later one.
//
export class file_store implements store
{
  readonly #path: string;
  readonly #ops:  atomic_ops;

  // The last commit, which the next one waits for. It never rejects.
  //
  #tail: Promise<unknown> = Promise.resolve ();

  constructor (path: string, ops: atomic_ops = node_atomic_ops)
  {
    this.#path = path;
    this.#ops  = ops;
  }

  // Read the record. A damaged file is renamed out of the way first, so
  // that no commit replaces it before the user has been told.
  //
  async load (): Promise<store_load>
  {
    let text: string;

    try
    {
      text = await readFile (this.#path, "utf8");
    }
    catch (e)
    {
      return not_found (e) ? {kind: "missing"} : {kind: "failed", error: e};
    }

    let v: unknown = undefined;
    let json       = true;

    try
    {
      v = JSON.parse (text);
    }
    catch
    {
      json = false;
    }

    if (json && newer_record (v))
      return {kind: "newer"};

    const r = json ? try_parse_record (v) : null;

    if (r !== null)
      return {kind: "loaded", record: r};

    const kept = `${this.#path}.damaged`;

    try
    {
      await rename (this.#path, kept);
    }
    catch (e)
    {
      return {kind: "failed", error: e};
    }

    return {kind: "damaged", kept};
  }

  commit (r: record): Promise<commit_result>
  {
    const data = format_record (r);
    const done = this.#tail.then (() => this.#write (data));

    this.#tail = done;
    return done;
  }

  async #write (data: string): Promise<commit_result>
  {
    try
    {
      await replace_file (this.#path, data, this.#ops);
      return {kind: "done"};
    }
    catch (e)
    {
      return {kind: "failed", error: e};
    }
  }
}
