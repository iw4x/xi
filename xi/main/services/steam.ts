import {
  contract_error,
} from "../../shared/contract-error";

import {
  secret,
} from "../../shared/secret";

import type {
  sign_in_failure,
} from "../../shared/view";

import type {
  clock,
  session_id,
  steam,
  steam_credentials,
  steam_error,
  steam_events,
  steam_ownership,
  steam_result,
  steam_sign_in,
  steam_sign_in_result,
} from "../core/contract";

// The Steam sessions, which we get from steam-user, one SteamUser per
// sign-in, kept by the sign-in's id until the session ends.
//
// steam-user tells us how a sign-in goes through events, which we turn into
// the sign-in's outcome: the first of signed in, an error, and a timeout.
// A Steam Guard prompt in between goes to the runtime as an event, and the
// code the user gives comes back through submit_code().
//

// The part of a SteamUser we use, in our names, which the composition root
// maps onto steam-user's (logOn() with accountName and password, and with
// refreshToken; logOff(); ownsApp(); ownsDepot(); getProductInfo() with
// access tokens, each app's appinfo by its id; getManifest() on the public
// branch, its manifest; downloadChunk(), its chunk; the events of the same
// names). steam-user has no types, so that is also where its objects get
// theirs.
//
export type steam_log_on =
  | {readonly account: string; readonly password: string}
  | {readonly token: string};

export interface steam_client_events
{
  logged_on (): void;
  error (e: unknown): void;
  refresh_token (token: string): void;
  ownership_cached (): void;
  steam_guard (
    domain:          string | null,
    callback:        (code: string) => void,
    last_code_wrong: boolean
  ): void;
}

export interface steam_client
{
  log_on (details: steam_log_on): void;
  log_off (): void;
  owns_app (id: number): boolean;
  owns_depot (id: number): boolean;
  app_info (apps: readonly number[]): Promise<ReadonlyMap<number, unknown>>;
  manifest (app: number, depot: number, gid: string): Promise<unknown>;
  chunk (app: number, depot: number, sha: string): Promise<Uint8Array>;
}

// The client of a session while its SteamUser is being made.
//
const no_client: steam_client = {
  log_on:     () => {},
  log_off:    () => {},
  owns_app:   () => false,
  owns_depot: () => false,
  app_info:   () => Promise.reject (new Error ("no client")),
  manifest:   () => Promise.reject (new Error ("no client")),
  chunk:      () => Promise.reject (new Error ("no client")),
};

// The options of the SteamUser we create, in our names (dataDirectory,
// enablePicsCache, autoRelogin, renewRefreshTokens).
//
// The data directory is none: steam-user otherwise writes Steam Guard's
// machine token, a credential, unencrypted into a directory of its own.
//
export interface steam_client_options
{
  readonly data_directory:       null;
  readonly enable_pics_cache:    true;
  readonly auto_relogin:         false;
  readonly renew_refresh_tokens: boolean;
}

export interface steam_deps
{
  readonly make_client: (
    o:  steam_client_options,
    on: steam_client_events
  ) => steam_client;
  readonly events:      steam_events;
  readonly clock:       clock;
}

// steam-user keeps trying with a backoff for as long as it can't reach
// Steam (and gives the product info an hour), and we would rather tell the
// user than show a spinner forever. A sign-in takes a couple of seconds,
// and the ownership cache a few more for a large library: 45 seconds is a
// guess that covers a slow connection, for each of them.
//
const timeout_ms = 45_000;

// Return the error as what a call through a session ends with. A chunk
// that fails its SHA-1 check after decryption is an Error of its own
// message (see downloadChunk() in steam-user's components/cdn.js).
//
export function
steam_error_of (e: unknown): steam_error
{
  if (typeof e === "object" && e !== null && "eresult" in e &&
      typeof e.eresult === "number")
    return {kind: "eresult", eresult: e.eresult};

  if (e instanceof Error && e.message === "Checksum mismatch")
    return {kind: "corrupt"};

  return {kind: "other", cause: e};
}

// The EResults that a user can do something about.
//
const eresults = {
  no_connection:    3,
  invalid_password: 5,
  rate_limit:       84,
  throttle:         87,
} as const;

// Return the failure of a sign-in error.
//
export function
sign_in_failure_of (e: unknown): sign_in_failure
{
  const x = steam_error_of (e);
  const r = x.kind === "eresult" ? x.eresult : null;

  switch (r)
  {
    case null:
      return {reason: "other", failure: {code: "XI-2000", class: "network"}};
    case eresults.invalid_password:
      return {reason: "credentials"};
    case eresults.rate_limit:
    case eresults.throttle:
      return {reason: "attempts"};
    case eresults.no_connection:
      return {reason: "network"};
    default:
      return {reason:  "other",
              failure: {code: `XI-1${String (r).padStart (3, "0")}`,
                        class: "other"}};
  }
}

interface session
{
  client: steam_client;

  // The Steam Guard callback while Steam waits for a code, the method it
  // asked for, and the method of the last code submitted (a wrong email
  // code comes back as a new email prompt, without saying it was wrong).
  //
  guard:     ((code: string) => void) | null;
  asked:     "email" | "device" | null;
  submitted: "email" | "device" | null;

  // Restart the sign-in's timeout, which a code submitted does.
  //
  restart: () => void;

  // The account, and its latest token.
  //
  readonly account: string;
  token:            secret | null;

  // Whether steam-user has the account's licenses and their packages, and
  // who waits for them.
  //
  owned:    boolean;
  on_owned: (() => void)[];
}

export class steam_sessions implements steam
{
  readonly #deps:     steam_deps;
  readonly #sessions = new Map<session_id, session> ();

  constructor (deps: steam_deps)
  {
    this.#deps = deps;
  }

  sign_in (ss: session_id,
           x: steam_sign_in,
           sig: AbortSignal): Promise<steam_sign_in_result>
  {
    return new Promise ((resolve) =>
    {
      let settled = false;
      let cancel  = (): void => {};

      // Settle the sign-in once. Anything but done ends the session.
      //
      const settle = (r: steam_sign_in_result): void =>
      {
        if (settled)
          return;

        settled = true;
        cancel ();
        sig.removeEventListener ("abort", on_abort);

        if (r.kind !== "done")
          this.disconnect (ss);

        resolve (r);
      };

      const on_abort = (): void => {settle ({kind: "cancelled"});};

      // Time the sign-in out, from its start and from each code submitted.
      // Steam waiting for a code has no limit: the user takes their time.
      //
      const arm = (): void =>
      {
        cancel ();
        cancel = this.#deps.clock.at (
          this.#deps.clock.now_ms () + timeout_ms,
          () => {settle ({kind: "failed", failure: {reason: "network"}});});
      };

      const s: session = {
        client:    no_client,
        guard:     null,
        asked:     null,
        submitted: null,
        restart:   arm,
        account:   x.account,
        token:     x.kind === "token" ? x.token : null,
        owned:     false,
        on_owned:  [],
      };

      s.client = this.#deps.make_client ({
        data_directory:       null,
        enable_pics_cache:    true,
        auto_relogin:         false,
        renew_refresh_tokens: x.kind === "token",
      }, {
        logged_on: () => {settle ({kind: "done", account: x.account});},

        error: (e) =>
        {
          settle ({kind: "failed", failure: sign_in_failure_of (e)});
        },

        ownership_cached: () =>
        {
          s.owned = true;

          for (const f of s.on_owned.splice (0))
            f ();
        },

        refresh_token: (t) =>
        {
          s.token = new secret (t);
          this.#deps.events.token (ss, s.token);
        },

        steam_guard: (domain, callback, last_code_wrong) =>
        {
          const method = domain === null ? "device" : "email";
          const wrong  = last_code_wrong ||
                         (method === "email" && s.submitted === "email");

          s.guard = callback;
          s.asked = method;
          cancel ();

          this.#deps.events.guard (
            ss,
            domain === null ? {method: "device"} : {method: "email", domain},
            wrong);
        },
      });

      this.#sessions.set (ss, s);

      if (sig.aborted)
      {
        on_abort ();
        return;
      }

      sig.addEventListener ("abort", on_abort);
      arm ();

      s.client.log_on (x.kind === "password"
        ? {account: x.account, password: x.password.reveal ()}
        : {token: x.token.reveal ()});
    });
  }

  submit_code (ss: session_id, code: secret): void
  {
    const s = this.#sessions.get (ss);

    if (s?.guard === undefined || s.guard === null)
      return;

    const f = s.guard;

    s.guard     = null;
    s.submitted = s.asked;
    s.restart ();
    f (code.reveal ());
  }

  ownership (ss: session_id,
             sig: AbortSignal): Promise<steam_result<steam_ownership>>
  {
    const s = this.#session (ss);

    const p = s.owned
      ? Promise.resolve ()
      : new Promise<void> ((resolve) => {s.on_owned.push (resolve);});

    return this.#bounded (p.then (() => ({
      owns_app:   (id: number) => s.client.owns_app (id),
      owns_depot: (id: number) => s.client.owns_depot (id),
    })), sig);
  }

  app_info (
    ss:   session_id,
    apps: readonly number[],
    sig:  AbortSignal
  ): Promise<steam_result<ReadonlyMap<number, unknown>>>
  {
    const s = this.#session (ss);

    return this.#bounded (s.client.app_info (apps), sig);
  }

  manifest (
    ss:    session_id,
    app:   number,
    depot: number,
    gid:   string,
    sig:   AbortSignal
  ): Promise<steam_result<unknown>>
  {
    const s = this.#session (ss);

    return this.#bounded (s.client.manifest (app, depot, gid), sig);
  }

  chunk (
    ss:    session_id,
    app:   number,
    depot: number,
    sha:   string,
    sig:   AbortSignal
  ): Promise<steam_result<Uint8Array>>
  {
    const s = this.#session (ss);

    return this.#bounded (s.client.chunk (app, depot, sha), sig);
  }

  current (ss: session_id): steam_credentials | null
  {
    const s = this.#sessions.get (ss);

    return s?.token === undefined || s.token === null
      ? null
      : {account: s.account, token: s.token};
  }

  disconnect (ss: session_id): void
  {
    const s = this.#sessions.get (ss);

    if (s === undefined)
      return;

    this.#sessions.delete (ss);
    s.client.log_off ();
  }

  #session (ss: session_id): session
  {
    const s = this.#sessions.get (ss);

    if (s === undefined)
      throw new contract_error (`no session ${String (ss)}`);

    return s;
  }

  // Settle with the promise's value, its error, a timeout, and an abort,
  // whichever comes first. steam-user's calls can't be cancelled, so the
  // promise runs on and whatever it ends with later is dropped.
  //
  #bounded<value> (p: Promise<value>,
                   sig: AbortSignal): Promise<steam_result<value>>
  {
    return new Promise ((resolve) =>
    {
      if (sig.aborted)
      {
        resolve ({kind: "cancelled"});
        return;
      }

      let cancel  = (): void => {};
      let settled = false;

      const settle = (r: steam_result<value>): void =>
      {
        if (settled)
          return;

        settled = true;
        cancel ();
        sig.removeEventListener ("abort", on_abort);
        resolve (r);
      };

      const on_abort = (): void => {settle ({kind: "cancelled"});};

      sig.addEventListener ("abort", on_abort);
      cancel = this.#deps.clock.at (
        this.#deps.clock.now_ms () + timeout_ms,
        () => {settle ({kind: "failed", error: {kind: "timeout"}});});

      p.then ((v) => {settle ({kind: "done", value: v});},
              (e: unknown) =>
              {
                settle ({kind: "failed", error: steam_error_of (e)});
              });
    });
  }
}
