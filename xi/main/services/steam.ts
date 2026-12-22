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
  logger,
  qr_report,
  session_id,
  steam,
  steam_credentials,
  steam_error,
  steam_events,
  steam_license,
  steam_ownership,
  steam_result,
  steam_sign_in,
  steam_sign_in_result,
} from "../core/contract";

// We instantiate a SteamUser for each sign-in and keep it around under the
// sign-in's id for as long as the runtime needs the resulting session. In
// particular, a subsequent sign-in gets a new SteamUser, even if it happens
// to be for the same account.
//
// The somewhat awkward part of interfacing with steam-user is that signing
// in is an event-driven affair. We initiate the sign-in with logOn() and
// wait for either loggedOn or error, with potentially some interaction with
// the user in between. The result of this interaction has to find its way
// back to the callback that steam-user gave us, which could happen quite
// some time after logOn() has returned.
//
// From the operation's point of view, signing in is a single asynchronous
// call. The interaction that takes place during this call goes through the
// runtime independently of the operation's eventual result.
//
// Note that a successful sign-in doesn't necessarily mean that we can
// immediately establish whether the account owns the game. There is some
// more information that steam-user needs to obtain from Steam before we
// can ask it about ownership (see ownership() below).
//

// The subset of SteamUser's interface that we need, expressed in terms of
// our own types. The mapping onto steam-user's interface is in the
// composition root, which is where we deal with the fact that steam-user
// doesn't provide TypeScript declarations.
//
// In particular, the asynchronous calls below give us the part of the
// response that we are interested in. For getManifest() this is the
// manifest of the public branch.
//
export type steam_log_on =
  | {readonly kind:     "password";
     readonly account:  string;
     readonly password: string}
  | {readonly kind: "token"; readonly token: string}
  | {readonly kind: "qr"};

export interface steam_client_events
{
  logged_on (account: string | null): void;
  error (e: unknown): void;
  refresh_token (token: string): void;
  ownership_cached (): void;
  qr (r: qr_report): void;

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
  licenses (): readonly steam_license[];

  manifest (app: number, depot: number, gid: string): Promise<unknown>;
  chunk (app: number, depot: number, sha: string): Promise<Uint8Array>;
}

// The temporary client of a session that we are in the process of
// constructing.
//
// We need the session to exist before we can construct its client since
// the event handlers that we pass to the client's constructor refer to
// the session. At the same time, having constructed the session, we would
// like its client to be usable without having to check for null everywhere.
//
// So we initialize it with this client and replace it with the real one
// as soon as make_client() returns. See sign_in() for the assumptions we
// make about the events that can be delivered during construction.
//
const no_client: steam_client = {
  log_on:     () => {},
  log_off:    () => {},
  owns_app:   () => false,
  owns_depot: () => false,
  licenses:   () => [],
  manifest:   () => Promise.reject (new Error ("no client")),
  chunk:      () => Promise.reject (new Error ("no client")),
};

// The options of the SteamUser we create, in our names (dataDirectory,
// enablePicsCache, autoRelogin, renewRefreshTokens).
//
// Note that steam-user keeps the depot keys in its dataDirectory, and
// without one it asks Steam for the key before every chunk it downloads.
// Steam answers enough of these requests late (steam-user gives each 10
// seconds) that the download keeps stalling and eventually fails. So we
// give it a directory of Xi's, where it also keeps the Steam Guard machine
// token, unencrypted.
//
// We disable automatic relogin since it is the runtime that decides when
// to establish another session. In particular, we don't want a client that
// the runtime considers unusable to start establishing a new connection
// sometime later.
//
export interface steam_client_options
{
  readonly data_directory:       string;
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
  readonly directory:   string;
  readonly clock:       clock;
  readonly log:         logger;
}

// The amount of time we are prepared to wait for Steam to make progress on
// signing in and for an individual request made through the resulting
// session.
//
// Left to its own devices, steam-user can keep trying to connect to an
// unreachable Steam indefinitely. Its product info request can take up to
// an hour to time out and there is no such limit on the chunk download.
// Neither is particularly useful to us if, for example, the user has
// lost their Internet connection halfway through the installation.
//
// Note that this is a limit on how long we wait for an answer. In the
// case of an already established session, the request itself may still
// be outstanding when we give up waiting for it (see bounded() below).
//
// @@ 45 seconds is more or less a guess at how long a reasonably slow
//    connection may take to give us something back. We may have to revisit
//    this once we have some experience with actual installations.
//
const timeout_ms = 45_000;

// Translate a steam-user error into the error representation used by the
// operations.
//
export function
steam_error_of (e: unknown): steam_error
{
  // The most useful piece of information we can get from a Steam error is
  // its EResult. If we have one, preserve it as is and let the operation
  // that was dealing with Steam decide what it means in its context.
  //
  // Note that we don't insist on this being an instance of Error. All we
  // require here is an object with the numeric property that steam-user
  // uses for the EResult.
  //
  if (typeof e === "object" && e !== null && "eresult" in e &&
      typeof e.eresult === "number")
    return {kind: "eresult", eresult: e.eresult};

  // There is one other error that we need to recognize. In the course of
  // downloading a chunk, steam-user decrypts its contents and checks the
  // resulting data against the expected SHA-1. A failure of this check
  // is reported with an ordinary Error and there is no EResult associated
  // with it (see downloadChunk() in steam-user's components/cdn.js).
  //
  // @@ Unfortunately, the message is all we have to go on here. Keep this
  //    in mind when upgrading steam-user.
  //
  if (e instanceof Error && e.message === "Checksum mismatch")
    return {kind: "corrupt"};

  // We couldn't establish anything more useful about this error. Keep the
  // original value so that whoever ends up reporting the failure still
  // has something to work with.
  //
  return {kind: "other", cause: e};
}

// The EResults for which we have a separate course of action in the
// sign-in view.
//
const eresults = {
  no_connection:    3,
  invalid_password: 5,
  rate_limit:       84,
  throttle:         87,
} as const;

// Translate a failure to sign in into something the runtime can present
// to the user.
//
export function
sign_in_failure_of (e: unknown): sign_in_failure
{
  // During sign-in we know what the user was trying to do and can give
  // some of the EResults a more useful meaning than we could give them
  // in the context of an arbitrary Steam request.
  //
  // For example, if Steam rejected the credentials, there is little point
  // in presenting the user with a generic installation failure. We can
  // take them back to the sign-in view and give them a chance to correct
  // what they entered.
  //
  const x = steam_error_of (e);
  const r = x.kind === "eresult" ? x.eresult : null;

  switch (r)
  {
    case null:
    {
      // In this case we couldn't get an EResult out of steam-user.
      // Presumably something went wrong in the course of communicating
      // with Steam.
      //
      // @@ This is somewhat of a guess. An internal error in steam-user
      //    could end up here too. For now the XI-2000 code at least gives
      //    us a way to recognize this particular case.
      //
      return {reason: "other", failure: {code: "XI-2000", class: "network"}};
    }
    case eresults.invalid_password:
      return {reason: "credentials"};

    case eresults.rate_limit:
    case eresults.throttle:
    {
      // Steam can tell us that it is limiting the sign-in attempts in
      // more than one way. From the user's point of view the course of
      // action is the same in either case (give Steam some time before
      // trying to sign in again).
      //
      return {reason: "attempts"};
    }
    case eresults.no_connection:
      return {reason: "network"};

    default:
    {
      // We don't have a specific interpretation of this EResult. We
      // can still make it part of the failure code, which gives us
      // something reasonably useful to go on if the user reports it.
      //
      return {reason:  "other",
              failure: {code: `XI-1${String (r).padStart (3, "0")}`,
                        class: "other"}};
    }
  }
}

function
log_on_of (x: steam_sign_in): steam_log_on
{
  // The distinction between steam_sign_in and steam_log_on is primarily
  // in how we represent the credentials. Up to this point we have been
  // able to pass the credentials around in their wrapped form. The Steam
  // client, presumably, will need their actual values to initiate the
  // authentication session.
  //
  // So unwrap them here, as part of constructing the log-on parameters.
  // Note that the resulting object contains the credentials in plain text
  // and should only be retained for as long as necessary to pass them to
  // the Steam client.
  //
  // @@ If we ever find ourselves retaining the log-on parameters beyond
  //    the initial call to the client, it will probably make sense to
  //    move the unwrapping into the client implementation itself.
  //
  switch (x.kind)
  {
    case "password":
      return {kind:     "password",
              account:  x.account,
              password: x.password.reveal ()};

    case "token":
      return {kind: "token", token: x.token.reveal ()};

    // With QR authentication there are no credentials for us to supply
    // at this point. We ask Steam to establish an authentication session
    // and subsequently receive the challenge which we present to the
    // user.
    //
    // The account associated with the session will become known once
    // the user authorizes it.
    //
    case "qr":
      return {kind: "qr"};
  }
}

// The state associated with a SteamUser from the time we start signing in
// until the runtime is done with the session.
//
// Note that some of this state is only of interest during the sign-in.
// Keeping it here makes it possible for the runtime to respond to a Steam
// Guard prompt using the same id that it will use for subsequent calls
// through the session.
//
interface session
{
  client: steam_client;

  // Steam Guard interaction.
  //
  // The callback is the means by which we continue the sign-in that
  // steam-user has suspended pending a code from the user. We keep it
  // until the user submits a code, at which point we consume it.
  //
  // We keep track of the method Steam is currently asking for and the
  // method for which we last submitted a code. It turns out that we need
  // the latter to recognize a rejected email code (see the steam_guard
  // handler in sign_in()).
  //
  guard:     ((code: string) => void) | null;
  asked:     "email" | "device" | null;
  submitted: "email" | "device" | null;

  // Resume timing the sign-in once the user has responded to a Steam
  // Guard prompt. This belongs to the sign-in operation and its lifetime
  // is tied to that of the operation's promise.
  //
  restart: () => void;

  // The account under which we are signing in and the most recent refresh
  // token we have for it.
  //
  // If we are signing in with a password, the token becomes available
  // sometime during the sign-in. If we already have a token, it may get
  // replaced with a renewed one in the course of signing in.
  //
  account: string | null;
  token:   secret | null;

  // Whether steam-user has obtained enough information from Steam for
  // us to ask it about ownership.
  //
  // There is no particular ordering between the completion of the sign-in
  // as seen by the runtime and the ownership_cached event. So we remember
  // the event here and arrange for any operation that gets to this point
  // before the event to wait for it.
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
      // There are several ways in which the sign-in can come to an end
      // and there is no guarantee that only one of them will materialize.
      // For example, we could give up waiting for Steam just before it
      // tells us that we have successfully signed in.
      //
      // Once we have decided what the outcome of the sign-in is, it is
      // final as far as the operation is concerned. Note that relying on
      // the promise ignoring subsequent calls to resolve() would be
      // insufficient here since settling the sign-in has side effects.
      //
      let settled = false;
      let cancel  = (): void => {};

      // Arrange for all the ways of completing the sign-in to go through
      // here so that the cleanup takes place exactly once.
      //
      const settle = (r: steam_sign_in_result): void =>
      {
        if (settled)
          return;

        // Mark it settled before doing anything that could cause another
        // event to be delivered. In particular, disconnecting the client
        // below may result in steam-user calling one of our handlers.
        //
        settled = true;

        // At this point neither the timer nor the operation's abort signal
        // has any business affecting the session. This is especially
        // relevant in the successful case where the session will outlive
        // the operation that established it.
        //
        cancel ();
        sig.removeEventListener ("abort", on_abort);

        // A successfully established session is what the subsequent
        // operations will be working with. In all the other cases we are
        // done with this SteamUser and any subsequent attempt to sign in
        // will get a new one.
        //
        if (r.kind !== "done")
          this.disconnect (ss);

        resolve (r);
      };

      const on_abort = (): void => {settle ({kind: "cancelled"});};

      // Start measuring the time we have been waiting for Steam to do
      // something.
      //
      // The interesting distinction here is between waiting for Steam
      // and waiting for the user. We can reasonably put a limit on the
      // former. The latter could take an arbitrarily long time (consider
      // someone having to regain access to their email account in order
      // to get the Steam Guard code).
      //
      // So we stop the timer when Steam asks for a code and start it afresh
      // once the user submits one. In effect, each response to a Steam
      // Guard prompt gives Steam another timeout_ms milliseconds to come
      // back with something.
      //
      const arm = (): void =>
      {
        cancel ();

        cancel = this.#deps.clock.at (
          this.#deps.clock.now_ms () + timeout_ms,
          () => {settle ({kind: "failed", failure: {reason: "network"}});});
      };

      // Establish the state that the client's event handlers are going
      // to refer to. For the time being the client is just a placeholder
      // (see no_client above).
      //
      // Note that if we are signing in using an existing refresh token,
      // then this token is already the current credential. We should be
      // able to get it back from current() without having to wait for
      // Steam to issue us another one.
      //
      const s: session = {
        client:    no_client,
        guard:     null,
        asked:     null,
        submitted: null,
        restart:   arm,
        account:   x.kind === "qr" ? null : x.account,
        token:     x.kind === "token" ? x.token : null,
        owned:     false,
        on_owned:  [],
      };

      // Now that we have somewhere to keep the state, construct the actual
      // client and arrange for its events to find their way into either
      // this state or the runtime, as appropriate.
      //
      // Note that we ask steam-user to renew the refresh token when signing
      // in with one we already have. When signing in with a password we
      // expect to get a newly issued token anyway.
      //
      // @@ We assume make_client() doesn't deliver any sign-in events
      //    before returning. At this point the session is yet to be put
      //    into the map and, in particular, settle() wouldn't be able to
      //    disconnect it.
      //
      s.client = this.#deps.make_client ({
        data_directory:       this.#deps.directory,
        enable_pics_cache:    true,
        auto_relogin:         false,
        renew_refresh_tokens: x.kind === "token",
      }, {
        logged_on: (account) =>
        {
          // This is as far as the sign-in operation needs to take us. We
          // now have an authenticated Steam session which we leave in the
          // map for subsequent operations to use.
          //
          // In particular, we don't have to wait for Steam to finish
          // supplying the ownership information. The operation that needs
          // this information will wait for it if it hasn't arrived by the
          // time we get there.
          //
          // Depending on how we got here, we may already know the account
          // associated with the session. With QR authentication, for
          // example, we don't know which account the user is going to use
          // when we initiate the sign-in. So if we don't have an account
          // recorded in the session yet, use the one supplied by the
          // client.
          //
          // @@ Should we check that the two accounts agree in case both
          //    are available? Currently we give preference to the one
          //    already recorded in the session.
          //
          const a = s.account ?? account;

          // It is somewhat peculiar to have successfully logged on without
          // knowing which account we logged on to. In any case, we cannot
          // return a successful result from this operation without the
          // account, so treat this as a sign-in failure.
          //
          if (a === null)
          {
            settle ({kind:    "failed",
                     failure: {reason:  "other",
                               failure: {code: "XI-2000", class: "other"}}});
            return;
          }

          // Record the account before completing the operation. The caller
          // may proceed to use the session as soon as it receives the
          // result and should find the account information available at
          // that point, irrespective of how we authenticated.
          //
          const held = s.account === null && s.token !== null;

          s.account = a;

          if (held && s.token !== null)
            this.#deps.events.token (ss, s.token);

          settle ({kind: "done", account: a});
        },

        error: (e) =>
        {
          // For the duration of the sign-in, an error from Steam means
          // that we have failed to establish the session.
          //
          // Note that this handler remains installed after the sign-in
          // has settled. Errors that arrive at that point have no effect
          // here since settle() will bail out.
          //
          // @@ Should we notify the runtime if an established session
          //    loses its connection to Steam? For now the requests made
          //    through the session have to establish that something is
          //    wrong for themselves.
          //
          settle ({kind: "failed", failure: sign_in_failure_of (e)});
        },

        ownership_cached: () =>
        {
          // We can now ask steam-user about ownership. Remember this
          // before waking anyone up so that a subsequent call to
          // ownership() can complete immediately.
          //
          // Note that there may be nobody waiting for this information
          // yet. In fact, the runtime may still be dealing with the
          // result of the sign-in.
          //
          s.owned = true;

          // Take the callbacks out of the session before invoking them.
          // Each represents a wait for this particular information to
          // become available and, having satisfied it, we have no further
          // use for the callback.
          //
          for (const f of s.on_owned.splice (0))
            f ();
        },

        refresh_token: (t) =>
        {
          // Keep the most recent token with the session and let the runtime
          // know that we have a credential worth keeping.
          //
          // There is no requirement here for the sign-in to still be in
          // progress. In particular, we don't tie the availability of a
          // new token to the completion of the sign-in's promise. The
          // runtime gets to hear about the token whenever we get it from
          // steam-user.
          //
          // Note that the token crosses into our part of the application
          // as a secret. We only need its cleartext representation when
          // handing it back to something that actually has to use it as
          // a credential.
          //
          s.token = new secret (t);

          if (s.account !== null)
            this.#deps.events.token (ss, s.token);

          // @@ We rely on the runtime recognizing the session id if this
          //    event happens to arrive after the session was disconnected.
          //    The handler itself doesn't check whether the session is
          //    still in the map.
        },

        qr: (r) =>
        {
          // We could still get a notification from the client after the
          // sign-in operation has completed (for example, as a result of
          // some interaction with the session that was already in progress
          // when we settled the operation). Ignore such notifications.
          //
          if (settled)
            return;

          // The timer here pertains to the challenge currently presented
          // to the user. Every time we receive a challenge from Steam,
          // including a replacement for the previous one, arm the timer
          // again.
          //
          // Once the user has scanned the code we are waiting for them to
          // approve the sign-in on their phone. At this point there is
          // little sense in timing out the challenge that they have already
          // scanned, so cancel the timer.
          //
          // @@ Do we want a separate timeout for the period between
          //    scanning the code and approving the sign-in? For now we
          //    appear to be relying on the Steam client to tell us if
          //    this part of the authentication doesn't go anywhere.
          //
          if (r.kind === "challenge")
            arm ();
          else
            cancel ();

          // Pass the notification on once we have dealt with the timer.
          // The recipient can then act on the change in the authentication
          // state with the corresponding timer already in place (or
          // canceled, as the case may be).
          //
          this.#deps.events.qr (ss, r);
        },

        steam_guard: (domain, callback, last_code_wrong) =>
        {
          // Steam tells us which kind of code it wants by supplying the
          // email domain for an email code and null for a code from the
          // authenticator.
          //
          // There is a wrinkle here in how we establish that the previous
          // code was rejected. For the authenticator code we can go by
          // last_code_wrong. For an email code, Steam can simply ask us
          // for another email code without setting this flag.
          //
          // So if we have already submitted an email code and are being
          // asked for one again, assume that the previous one didn't take.
          // Note that it is the method of the submitted code that matters
          // here. Just having received an earlier prompt doesn't mean
          // the user has responded to it yet.
          //
          const method = domain === null ? "device" : "email";
          const wrong  = last_code_wrong ||
                         (method === "email" && s.submitted === "email");

          // Remember how to continue this particular exchange with
          // steam-user. The runtime will eventually get a code from the
          // user and call submit_code() using this session's id.
          //
          // If we happened to have a callback from an earlier prompt,
          // then the new prompt supersedes it.
          //
          s.guard = callback;
          s.asked = method;

          // At this point there is nothing more that we expect Steam to
          // do until the user gives us a code. Give the user as much time
          // as they need to do this (though they can still cancel the
          // sign-in in the meantime).
          //
          cancel ();

          // Make the prompt visible to the runtime only after we have
          // saved everything that submit_code() will need to respond to
          // it.
          //
          this.#deps.events.guard (
            ss,
            domain === null ? {method: "device"} : {method: "email", domain},
            wrong);

          // @@ As with the refresh token event, we currently rely on the
          //    runtime to disregard a prompt from a session it no longer
          //    considers current.
        },
      });

      // Make the session reachable before initiating the sign-in. From
      // this point on, an event from steam-user may result in the runtime
      // doing something with the session and it should be able to find it.
      //
      // We assume the caller has given us an id that isn't in use by
      // another session.
      //
      this.#sessions.set (ss, s);

      // The operation may have been cancelled before we got here. In this
      // case we already have a client but there is no point in asking it
      // to connect to Steam. Go through the normal cancellation path so
      // that we dispose of the session we have just constructed.
      //
      if (sig.aborted)
      {
        on_abort ();
        return;
      }

      // Set everything up for waiting for the result before calling
      // log_on(). This way we are prepared for an error delivered in the
      // course of log_on() itself and have something in place to deal
      // with Steam failing to give us an answer at all.
      //
      sig.addEventListener ("abort", on_abort);

      arm ();

      // Finally, initiate the sign-in. This is the point where we actually
      // need the cleartext credential and, for the purposes of this
      // adapter, the only place where we need to reveal it.
      //
      // Once log_on() returns, we are at the mercy of steam-user's events
      // as far as the completion of this promise is concerned.
      //
      // @@ We assume synchronous failures from log_on() don't occur under
      //    normal circumstances. If one does, the promise constructor
      //    will turn it into a rejection without going through settle(),
      //    leaving the cleanup to the timer or a subsequent abort.
      //
      s.client.log_on (log_on_of (x));
    });
  }

  submit_code (ss: session_id, code: secret): void
  {
    const s = this.#sessions.get (ss);

    // The prompt that the user was responding to may no longer be of
    // interest by the time we get the response. For example, the sign-in
    // may have been cancelled, or we may have already consumed the
    // callback in response to an earlier submission.
    //
    // In either case there is nothing for us to continue, so just bail
    // out.
    //
    if (s?.guard === undefined || s.guard === null)
      return;

    // Take the callback out of the session before invoking it. As far
    // as we are concerned, the callback can only be used once. If Steam
    // needs another code, it will give us another callback along with the
    // corresponding prompt.
    //
    // In particular, invoking the callback could conceivably result in
    // another Steam Guard event being delivered. We want that event to
    // see that we have submitted a code and we don't want to accidentally
    // overwrite the state of the new prompt when the callback returns.
    //
    const f = s.guard;

    s.guard     = null;
    s.submitted = s.asked;

    // We are about to give control back to Steam, so start measuring the
    // time it takes to respond again.
    //
    // Do this before invoking the callback for much the same reason as
    // above: if the callback results in another prompt, the handler of
    // that prompt should be able to stop the timer we are starting here.
    //
    s.restart ();

    f (code.reveal ());
  }

  ownership (ss: session_id,
             sig: AbortSignal): Promise<steam_result<steam_ownership>>
  {
    const s = this.#session (ss);

    // Having signed in successfully doesn't necessarily mean that we
    // can ask steam-user whether the account owns a particular app yet.
    //
    // In particular, steam-user needs to know which packages the account
    // has licenses for and what those packages entitle the account to.
    // Asking it about ownership before it has obtained this information
    // could give us a negative answer for a game the user actually owns.
    //
    // So wait for the ownership_cached event, if we haven't seen it yet.
    // If the event has already come in, there is nothing to wait for.
    //
    const p = s.owned
      ? Promise.resolve ()
      : new Promise<void> ((resolve) => {s.on_owned.push (resolve);});

    // Note that the result of this operation is a means of asking about
    // ownership through this particular session. We leave it to the
    // caller to decide which apps and depots it is interested in.
    //
    // The wait itself is subject to the usual timeout. We could have
    // successfully signed in and subsequently lost the connection before
    // Steam got around to giving us the ownership information.
    //
    // @@ If the wait is cancelled or times out, its callback remains in
    //    on_owned until we get the event. Repeated attempts to establish
    //    ownership on a session that never receives the event can
    //    accumulate callbacks here. Perhaps we should arrange to remove
    //    them as part of giving up on the wait.
    //
    return this.#bounded ("ownership", p.then (() => ({
      owns_app:   (id: number) => s.client.owns_app (id),
      owns_depot: (id: number) => s.client.owns_depot (id),
      licenses:   () => s.client.licenses (),
    })), sig);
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

    // By the time we get here the caller has established which version
    // of the depot it is interested in (identified by gid).
    //
    // Note that we pass this gid through as is. It is the caller that
    // decides which version of the game's contents constitutes the
    // installation. We simply obtain the corresponding manifest through
    // the account's Steam session.
    //
    return this.#bounded ("manifest",
                          s.client.manifest (app, depot, gid),
                          sig);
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

    // At this point the caller knows which chunk of which depot it needs.
    // It is steam-user that takes care of obtaining the chunk from Steam
    // and turning it into data that we can actually put into a file.
    //
    // In particular, a failure to verify the chunk's contents will come
    // back through here as an error (see steam_error_of()).
    //
    // Note that timing out a chunk request doesn't necessarily mean
    // steam-user has stopped downloading the chunk. All we can do at
    // this level is stop waiting for it.
    //
    return this.#bounded ("chunk", s.client.chunk (app, depot, sha), sig);
  }

  current (ss: session_id): steam_credentials | null
  {
    const s = this.#sessions.get (ss);

    // There are two cases in which we have no credential to give the
    // caller. The session may be gone by now, or we may still be waiting
    // for Steam to issue a refresh token in the course of a password
    // sign-in.
    //
    // Both are legitimate states to find the session in when inquiring
    // about its current credentials, which is why we don't use session()
    // here.
    //
    // If we do have a token, then it is the most recent one we have seen
    // for this account, including any renewal that may have happened
    // since we started signing in.
    //
    return s === undefined || s.token === null || s.account === null
      ? null
      : {account: s.account, token: s.token};
  }

  disconnect (ss: session_id): void
  {
    const s = this.#sessions.get (ss);

    // The session may have already been disposed of as part of failing
    // or cancelling the sign-in. There is no harm in being asked to
    // disconnect it again.
    //
    if (s === undefined)
      return;

    // From this point on the session should be considered gone as far as
    // the rest of the application is concerned.
    //
    // Remove it from the map before asking steam-user to log off. Logging
    // off may result in further events from the client and any attempt
    // to find the session in response to such an event should establish
    // that we are already done with it.
    //
    this.#sessions.delete (ss);

    // Note that we don't wait for Steam to acknowledge the logoff. The
    // client is no longer available for use through this adapter, which
    // is the extent of what disconnect() promises.
    //
    // @@ The client's event handlers can still refer to s after this
    //    point. Should we arrange to explicitly detach them as part of
    //    disposing of the session?
    //
    s.client.log_off ();
  }

  #session (ss: session_id): session
  {
    const s = this.#sessions.get (ss);

    // The operations that go through here are supposed to have been
    // given an id of a session that the runtime has established and
    // hasn't yet disposed of.
    //
    // If there is no such session, then presumably something went wrong
    // with how we are managing the lifetime of the session in the runtime.
    // Treat this as a violation of the contract with the caller. There
    // is little that retrying the request with the same id could achieve.
    //
    if (s === undefined)
      throw new contract_error (`no session ${String (ss)}`);

    return s;
  }

  // Wait for a request made through a session, subject to the operation's
  // cancellation and our own notion of how long a request to Steam can
  // reasonably take.
  //
  // The problem here is that steam-user doesn't give us a way to cancel
  // these requests individually. The best we can do is arrange for the
  // operation to stop waiting for the result. The underlying request may
  // still complete sometime later, at which point we have no further
  // use for whatever it gives us.
  //
  #bounded<value> (request: string,
                   p: Promise<value>,
                   sig: AbortSignal): Promise<steam_result<value>>
  {
    return new Promise ((resolve) =>
    {
      // There is no point in setting up the wait if the caller has
      // already lost interest in the result.
      //
      // Note that by this point the request has already been initiated
      // since p is the promise returned by the call to steam-user.
      //
      // @@ If we bail out here and p subsequently rejects, we have no
      //    rejection handler installed on it. We probably need to arrange
      //    for the promise to be observed irrespective of whether we are
      //    going to wait for its result. Perhaps bounded() should take
      //    something that initiates the request once we are ready for it?
      //
      if (sig.aborted)
      {
        resolve ({kind: "cancelled"});
        return;
      }

      let cancel  = (): void => {};
      let settled = false;

      // Much like with the sign-in, the first thing that brings our wait
      // to an end determines the result seen by the caller.
      //
      // For example, a chunk download may finish just after we have timed
      // it out. As far as the operation is concerned, the request has
      // already failed and it may have started another attempt to get
      // the chunk by now.
      //
      const settle = (r: steam_result<value>): void =>
      {
        if (settled)
          return;

        settled = true;

        // We have the answer that we are going to give the caller, so
        // stop listening for anything that could give us another one.
        //
        // The handlers attached to p below will still run if the request
        // eventually completes. There is no way to unregister these
        // handlers from a promise. The settled flag is what makes their
        // subsequent invocation harmless.
        //
        cancel ();
        sig.removeEventListener ("abort", on_abort);

        resolve (r);
      };

      const on_abort = (): void => {settle ({kind: "cancelled"});};

      // Arrange for the caller to be able to stop waiting at any point
      // from here on. The cancellation is local to this particular call.
      // There may be other calls in progress through the same session
      // which we have no reason to interfere with.
      //
      sig.addEventListener ("abort", on_abort);

      // Give the request some finite amount of time to come back with
      // an answer. In particular, we don't want the caller to have to
      // know how long each of steam-user's requests can remain outstanding
      // before it decides that something is wrong.
      //
      // Note that in this context a timeout is a property of the request.
      // We leave it to the operation to decide what this implies about
      // the usability of the session itself.
      //
      cancel = this.#deps.clock.at (
        this.#deps.clock.now_ms () + timeout_ms,
        () =>
        {
          if (!settled)
            this.#deps.log.warn ("steam request timed out", {request});

          settle ({kind: "failed", error: {kind: "timeout"}});
        });

      // Observe both possible outcomes of the underlying request. We need
      // the rejection handler even if, by the time the request fails,
      // we are no longer waiting for it. Otherwise such a failure could
      // turn into an unhandled promise rejection.
      //
      // If the request completes before we give up waiting, translate
      // its outcome into the corresponding operation result. If we have
      // already settled, there is nothing further to do with the result
      // (including a failure of the request).
      //
      p.then ((v) => {settle ({kind: "done", value: v});},
              (e: unknown) =>
              {
                const x = steam_error_of (e);

                if (!settled && x.kind === "other")
                  this.#deps.log.error ("steam request failed", e, {request});

                settle ({kind: "failed", error: x});
              });
    });
  }
}
