import {
  abort_reason,
  begin_credentials,
  begin_qr,
  bytes,
  flag,
  friendly_name,
  jwt_audiences,
  jwt_subject,
  long,
  machine_id,
  number,
  poll,
  renew,
  steam_error,
  submit_code,
  text,
} from "steam-session";

import {
  decompress,
  decrypt,
  sha1_hex,
} from "./chunk";

import {
  closed_error,
  connection,
} from "./connection";

import {
  find_cms,
  find_content_servers,
} from "./directory";

import {
  depot_key_file,
  machine_token_file,
} from "./files";

import {
  kv_numbers,
  parse_keyvalues,
} from "./keyvalues";

import {
  decrypt_filenames,
  parse_manifest,
} from "./manifest";

import {
  codec,
  decode_body,
  emsg,
  entries,
  job_none,
  job_present,
} from "./message";

import type {
  auth_session,
  fields,
  guard,
  poll_deps,
  poll_event,
  service_request,
  service_response,
  transport,
} from "steam-session";

import type {
  socket_factory,
} from "./connection";

import type {
  cm,
  content_server,
  fetcher,
} from "./directory";

import type {
  files,
} from "./files";

import type {
  kv_object,
} from "./keyvalues";

import type {
  depot_manifest,
} from "./manifest";

import type {
  message,
  packet,
} from "./message";

export type sign_in =
  | {
    readonly kind:     "password";
    readonly account:  string;
    readonly password: string;
  }
  | {readonly kind: "token"; readonly token: string}
  | {readonly kind: "qr"};

export type guard_prompt =
  | {readonly kind: "email"; readonly domain: string | null}
  | {readonly kind: "device"};

export type qr_event =
  | {readonly kind: "challenge"; readonly url: string}
  | {readonly kind: "scanned"};

export type guard_handler = (
  g:      guard_prompt,
  wrong:  boolean,
  answer: (code: string) => void
) => void;

export interface client_handlers
{
  readonly guard:  guard_handler;
  readonly token:  (token: string) => void;
  readonly qr:     (e: qr_event) => void;
  readonly closed: (e: steam_error) => void;
}

export interface client_clock
{
  now_ms (): number;
  every (ms: number, f: () => void): () => void;
  sleep (ms: number, sig: AbortSignal): Promise<void>;
}

export interface client_deps
{
  readonly files:   files;
  readonly socket:  socket_factory;
  readonly fetch:   fetcher;
  readonly clock:   client_clock;
  readonly random:  () => number;
  readonly host:    string;
  readonly os_type: number;
  readonly renew:   boolean;
}

export interface license
{
  readonly package:   number;
  readonly flags:     number;
  readonly territory: number;
  readonly country:   string;
  readonly apps:      readonly number[] | null;
  readonly depots:    readonly number[] | null;
}

export interface signed_in
{
  readonly steam_id: string;
  readonly account:  string | null;
}

interface server_list
{
  readonly at_ms: number;
  readonly list:  readonly content_server[];
}

type job_take<value> = (p: packet, done: (v: value) => void) => void;

interface job
{
  readonly take: (p: packet) => void;
  readonly fail: (e: steam_error) => void;
}

const protocol_version   = 65580;
const license_expired    = 8;
const depot_key_age_ms   = 14 * 24 * 60 * 60 * 1000;
const content_server_ms  = 60 * 60 * 1000;
const cm_attempts        = 3;
const cm_choices         = 5;
const retry_logon        = [2, 20, 48];

function
abortable<value> (p: Promise<value>, sig: AbortSignal): Promise<value>
{
  // We have a number of places below where someone wants to wait for an
  // operation whose lifetime extends beyond that of the caller. A good
  // example of this is obtaining a depot key: several chunk downloads may
  // end up waiting for the same key and cancelling one of them should
  // have no effect on the others.
  //
  // What we cancel here is the wait for the result. The original operation
  // is left to run to completion and someone else may still obtain its
  // result from p.
  //
  sig.throwIfAborted ();

  return new Promise ((resolve, reject) =>
  {
    const abort = (): void => {reject (abort_reason (sig));};

    sig.addEventListener ("abort", abort, {once: true});

    // We have to account for the case where p completes long before the
    // signal is aborted (the signal could, for example, belong to the
    // entire download). In that case there is no reason for the signal to
    // keep a reference to this particular wait.
    //
    // In the other case the listener removes itself when the signal is
    // aborted and the eventual completion of p has no effect on the
    // already rejected promise.
    //
    p.then ((v) =>
    {
      sig.removeEventListener ("abort", abort);
      resolve (v);
    }, (e: unknown) =>
    {
      sig.removeEventListener ("abort", abort);
      reject (e instanceof Error ? e : new steam_error ("failed"));
    });
  });
}

function
deferred<value> (): PromiseWithResolvers<value>
{
  // Some results become available to us as a consequence of receiving
  // an unsolicited message from Steam. In particular, we may find
  // ourselves having to complete a promise from the packet handler before
  // the code interested in the result has got around to waiting for it.
  //
  // The same applies to failures. For example, we could lose the connection
  // before anyone has asked us for the ownership information.
  //
  // Install an empty rejection handler for such promises. This leaves the
  // original promise rejected (which is what the eventual waiter will
  // observe) and prevents the rejection from being reported as unhandled
  // in the meantime.
  //
  const d = Promise.withResolvers<value> ();
  d.promise.catch (() => {});
  return d;
}

function
prompt_of (gs: readonly guard[]): guard_prompt | null
{
  // Steam can give us several ways of confirming the same authentication
  // session. We are interested here in the ones that require us to ask
  // the user for a code.
  //
  // If Steam tells us that no confirmation is necessary, there is little
  // point in looking any further.
  //
  if (gs[0]?.kind === "none")
    return null;

  // Prefer the email confirmation if it is available. Steam sometimes
  // supplies a portion of the email address with it which we can pass on
  // to the user interface as a hint.
  //
  for (const g of gs)
  {
    if (g.kind === "email_code")
      return {kind: "email", domain: g.domain === "" ? null : g.domain};
  }

  // In the absence of an email confirmation, see if the user can supply
  // a code from the mobile authenticator.
  //
  // Note that returning null here only means that we have no code to ask
  // the user for. There may still be a confirmation to be performed on
  // the Steam side which we will have to wait for during polling.
  //
  return gs.some ((g) => g.kind === "device_code") ? {kind: "device"} : null;
}

export class steam_client
{
  readonly #deps:     client_deps;
  readonly #on:       client_handlers;
  readonly #jobs      = new Map<string, job> ();
  readonly #keys      = new Map<string, Promise<Uint8Array>> ();
  #conn:              connection | null = null;
  #steam_id           = "0";
  #session_id         = 0;
  #next_job           = 0;
  #stop_heartbeat:    (() => void) | null = null;
  #logon:             PromiseWithResolvers<fields> | null = null;
  #signed_in          = false;
  #used               = false;
  #licenses:          readonly license[] | null = null;
  #owned              = deferred<readonly license[]> ();
  #servers:           server_list | null = null;
  #pick:              (() => cm) | null = null;

  constructor (deps: client_deps, on: client_handlers)
  {
    this.#deps = deps;
    this.#on   = on;
  }

  async sign_in (x: sign_in, sig: AbortSignal): Promise<signed_in>
  {
    // A client corresponds to one attempt at establishing a Steam session
    // and whatever use we subsequently make of that session. We may go
    // through several connections in the process of establishing it, but
    // we shouldn't try to start the whole thing over on the same client.
    //
    // In particular, there may still be code holding on to promises that
    // belong to the previous session. Starting another session here would
    // make it considerably harder to establish which session any given
    // operation belongs to.
    //
    if (this.#used)
      throw new steam_error ("client already used");

    this.#used = true;

    try
    {
      return await this.#sign_in (x, sig);
    }
    catch (e)
    {
      // We can fail at pretty much any point in the sign-in process. By
      // the time we get here we may have an open connection with requests
      // outstanding on it. We may even have started sending heartbeats
      // (for example, if it was the token renewal that failed).
      //
      // Deal with whatever portion of the session we have managed to
      // establish before propagating the original failure to the caller.
      //
      this.#end (null);
      throw e;
    }
  }

  sign_off (): void
  {
    // If we have managed to log on, give Steam some indication that we are
    // deliberately going away. There is nothing useful to send if all we
    // have managed to establish is the connection used for authentication.
    //
    // We don't wait for a response to this message. From our point of
    // view the session is finished once we have decided to sign off.
    //
    if (this.#conn !== null && this.#signed_in)
      this.#send (emsg.log_off, "CMsgClientLogOff", {});

    this.#end (null);
  }

  ownership (sig: AbortSignal): Promise<readonly license[]>
  {
    // We may have successfully logged on by the time the caller gets here
    // without yet having received enough information from Steam to say
    // what the account owns.
    //
    // The work necessary to obtain this information is initiated as part
    // of receiving the license list. So all we have to do here is wait
    // for that work to finish.
    //
    // Note that cancelling this wait should have no effect on the actual
    // ownership determination. Someone else may still be interested in
    // its result.
    //
    return abortable (this.#owned.promise, sig);
  }

  licenses (): readonly license[]
  {
    // The license list can be useful before we have managed to associate
    // its packages with the corresponding apps and depots.
    //
    // The caller interested in knowing whether a particular app is owned
    // should wait for ownership() first.
    //
    return this.#licenses ?? [];
  }

  owns_app (id: number): boolean
  {
    return this.#owned_licenses ().some ((l) => l.apps?.includes (id));
  }

  owns_depot (id: number): boolean
  {
    return this.#owned_licenses ().some ((l) => l.depots?.includes (id));
  }

  async manifest (app: number,
                  depot: number,
                  gid: string,
                  branch: string,
                  sig: AbortSignal): Promise<depot_manifest>
  {
    // Knowing the manifest ID is insufficient to construct a usable
    // content server URL. There is an additional request code that we have
    // to obtain from Steam for the manifest we intend to download.
    //
    // This is one of the operations for which we need the authenticated
    // CM session even though the manifest itself will be obtained over
    // HTTP from a content server.
    //
    const r = await this.#call (
      "ContentServerDirectory.GetManifestRequestCode#1",
      "CContentServerDirectory_GetManifestRequestCode_Request",
      "CContentServerDirectory_GetManifestRequestCode_Response",
      {app_id: app, depot_id: depot, manifest_id: gid, app_branch: branch},
      sig);

    // Both the manifest ID and its request code are 64-bit values. We
    // already have the former in its textual representation and do the
    // same for the latter so we can put them into the URL without going
    // through a JavaScript number and potentially losing some bits.
    //
    const code = long (r, "manifest_request_code");
    const data = await this.#download (
      app,
      `/depot/${String (depot)}/manifest/${gid}/5/${code}`,
      sig);

    // The manifest itself comes in a compressed form. Once we have
    // decompressed it, we can examine its contents to see if there is
    // any further work necessary before giving it to the caller.
    //
    const m = parse_manifest (await decompress (data));

    // Steam may encrypt the individual file names contained in the
    // manifest. We need the depot key to recover these names, which is
    // incidentally the same key we will need when downloading the chunks
    // belonging to these files.
    //
    // There is no reason to obtain the key at this point if the file
    // names are already available to us.
    //
    if (!m.filenames_encrypted)
      return m;

    return decrypt_filenames (m, await this.depot_key (app, depot, sig));
  }

  async chunk (app: number,
               depot: number,
               sha: string,
               sig: AbortSignal): Promise<Uint8Array>
  {
    // We need a key for the depot before we can make use of any of its
    // chunks. Normally we will have gone through the trouble of obtaining
    // it by the time we start downloading, so we expect this call to be
    // satisfied from the cache most of the time.
    //
    const key  = await this.depot_key (app, depot, sig);

    // Chunks are addressed by the SHA-1 digest recorded in the manifest.
    // At this point the content server has no reason to know which file
    // we intend to reconstruct from the chunk.
    //
    const data = await this.#download (
      app,
      `/depot/${String (depot)}/chunk/${sha.toLowerCase ()}`,
      sig);

    // The chunk was compressed before it was encrypted. So first recover
    // the compressed stream using the depot key, then let the compression
    // handling code figure out what Steam used to compress it.
    //
    const r = await decompress (decrypt (data, key));

    // The decompressor will have verified the data against the checksum
    // that came with the compressed chunk itself. There is still the
    // question of whether we have got the particular chunk we asked for.
    //
    // For that we have the SHA-1 recorded in the manifest, which is
    // calculated over the original, uncompressed contents of the chunk.
    //
    if (sha1_hex (r) !== sha.toLowerCase ())
      throw new steam_error ("chunk checksum mismatch");

    return r;
  }

  depot_key (app: number,
             depot: number,
             sig: AbortSignal): Promise<Uint8Array>
  {
    // We are likely to have several chunk downloads asking for the same
    // depot key at more or less the same time. It would be somewhat
    // unfortunate if they all went off to Steam to obtain the very same
    // key independently.
    //
    // So what we keep in the cache is the operation that obtains the
    // key. This way we can share the work from the moment it starts and
    // continue using its result once it has completed.
    //
    const k = `${String (app)}_${String (depot)}`;
    let p   = this.#keys.get (k);

    if (p === undefined)
    {
      p = this.#find_depot_key (app, depot);
      this.#keys.set (k, p);

      // In the case of a failure there is little sense in remembering
      // the result indefinitely. For example, we may have failed to get
      // the key on account of a temporary issue with Steam.
      //
      // Forget the failed operation so the next person asking for this
      // key has a chance of obtaining it.
      //
      p.catch (() => {this.#keys.delete (k);});
    }

    // Note that the operation above has a lifetime of its own. We don't
    // want to tie it to whichever chunk download happened to ask for the
    // key first since we may already have other downloads waiting for it.
    //
    return abortable (p, sig);
  }

  async #sign_in (x: sign_in, sig: AbortSignal): Promise<signed_in>
  {
    // First find out which connection managers Steam would like us to
    // connect to. We will need to pick a CM again if something goes wrong
    // during authentication or the subsequent logon.
    //
    // Pick from the first few entries in the directory response. This
    // should give us a reasonable chance of ending up at one of the
    // preferred servers without everybody necessarily connecting to the
    // very same one.
    //
    const cms = await find_cms (this.#deps.fetch, sig);
    const top = cms.slice (0, cm_choices);

    const pick = (): cm =>
    {
      const c = top[Math.floor (this.#deps.random () * top.length)];

      if (c === undefined)
        throw new steam_error ("no Steam servers available");

      return c;
    };

    // Keep the picker around since the authentication transport may have
    // to establish another connection independently of the code here.
    //
    // Note that subsequent picks are made from the same directory
    // response. We currently don't go back to the directory service in
    // the middle of authentication.
    //
    this.#pick = pick;

    await this.#connect (pick, sig);

    // There are two somewhat distinct stages to signing in to Steam.
    // We first have to obtain something that identifies the authenticated
    // account to Steam in the form of a suitable token. We subsequently
    // use this token to log on to a CM and establish the actual client
    // session.
    //
    // In the case of a password or QR sign-in we have to go through the
    // first stage ourselves. For a token sign-in the caller has already
    // gone through it at some earlier point.
    //
    let token: string;
    let account: string | null;

    switch (x.kind)
    {
      case "password":
      {
        const a = await this.#authenticate (x.account, x.password, sig);
        token   = a;
        account = x.account;
        break;
      }
      case "qr":
      {
        // There is a slight difference here in that we don't know the
        // account at the time we begin authentication. We can only find
        // this out once someone has approved the challenge on the Steam
        // side.
        //
        const a = await this.#authenticate_qr (sig);
        token   = a.token;
        account = a.account;
        break;
      }
      case "token":
      {
        // Steam issues tokens for several purposes and having a token
        // issued by Steam does not necessarily mean it can be used to
        // establish a client session.
        //
        // Check the intended audience before attempting the logon.
        // Steam will still have to verify the token itself.
        //
        if (!jwt_audiences (x.token).includes ("client"))
          throw new steam_error ("token not valid for the Steam client");

        token   = x.token;
        account = null;
        break;
      }
    }

    // We need some account-specific input when constructing the machine
    // identity used during logon. In the token case we may have nothing
    // identifying the account other than the contents of the token
    // itself, so use its subject in that case.
    //
    // @@ Perhaps the machine identity should be derived from the SteamID
    //    irrespective of how we obtained the token. Currently the same
    //    account may end up with a different machine identity on the
    //    subsequent token-based sign-in.
    //
    const identity = account ?? jwt_subject (token);

    for (let i = 0;; i++)
    {
      try
      {
        await this.#log_on (token, identity, sig);
        break;
      }
      catch (e)
      {
        // A failure to log on does not necessarily mean there is anything
        // wrong with the token we have obtained. We may have ended up at
        // a CM which, for one reason or another, cannot establish the
        // session at this point.
        //
        // For the particular results we know about here, it makes sense
        // to try establishing the session again on another connection.
        // Anything else we leave for the caller to deal with.
        //
        if (!(e instanceof steam_error) ||
            e.eresult === null ||
            !retry_logon.includes (e.eresult) ||
            i + 1 >= cm_attempts)
          throw e;

        // There is potentially some state associated with the unsuccessful
        // logon which belongs to the connection we are about to discard.
        // In particular, we must not carry any outstanding requests from
        // that connection into the next logon attempt.
        //
        // Note that we retain the authentication token. There is no reason
        // to put the user through another authentication at this point.
        //
        this.#end (null);
        this.#logon = null;
        await this.#connect (pick, sig);
      }
    }

    // From this point on we have an authenticated client session at our
    // disposal and can make the service calls that require one.
    //
    this.#signed_in = true;

    // One of the reasons for keeping the token is to avoid having to
    // involve the user every time we start the installer. It would be
    // unfortunate if the token expired in between runs when we had an
    // opportunity to renew it here.
    //
    // For a password or QR sign-in we have just obtained a fresh token,
    // so there would be little point in attempting to renew it straight
    // away.
    //
    if (x.kind === "token" && this.#deps.renew)
    {
      const n = await renew (this.#transport (), token, sig);

      if (n !== null)
        this.#on.token (n);
    }

    return {steam_id: this.#steam_id, account};
  }

  async #connect (pick: () => cm, sig: AbortSignal): Promise<void>
  {
    // There are two fairly independent things that can go wrong when
    // establishing a session. We may have trouble getting a connection
    // to a CM in the first place and, once we have one, we may have
    // trouble persuading the CM to establish a session for us.
    //
    // We deal with the former here. In particular, a connection failure
    // is a good reason to try our luck with another entry from the CM
    // directory response.
    //
    let last: unknown = closed_error ();

    for (let i = 0; i < cm_attempts; i++)
    {
      const c = pick ();

      try
      {
        this.#conn = await connection.open (
          this.#deps.socket,
          `wss://${c.endpoint}/cmsocket/`,
          {packet: (p): void => {this.#receive (p);},
           close:  (e): void => {this.#lost (e);}},
          sig);

        return;
      }
      catch (e)
      {
        // If it was the caller who lost interest in establishing the
        // connection, there is little sense in trying another CM.
        //
        // Otherwise keep the error around so that, if we run out of
        // attempts, we can give the caller some indication of what went
        // wrong during the last one.
        //
        sig.throwIfAborted ();
        last = e;
      }
    }

    throw last;
  }

  async #authenticate (account: string,
                       password: string,
                       sig: AbortSignal): Promise<string>
  {
    // As yet we haven't logged on to the CM. We can, nevertheless, use
    // the connection to make the unauthenticated service calls necessary
    // to obtain a token.
    //
    // Introduce ourselves to the CM before making any such calls.
    //
    this.#send (emsg.hello, "CMsgClientHello", {protocol_version});

    const t = this.#transport ();

    // Steam may have given us some machine-specific authentication data
    // as a result of a previous sign-in. If we have it, pass it back to
    // Steam when beginning the next authentication session. This may save
    // the user from having to go through the same confirmation again.
    //
    // Note that we keep this data on a per-account basis since the same
    // installation may have been used with several Steam accounts.
    //
    const g = await this.#deps.files.read (machine_token_file (account));

    const s = await begin_credentials (t, {
      account,
      password,
      name:       friendly_name (this.#deps.host),
      machine:    machine_id (account),
      guard_data: g === null
        ? null
        : Buffer.from (g).toString ("utf8").trim (),
    }, sig);

    // At this point Steam has established an authentication session for
    // us. Depending on what Steam knows about this machine and what the
    // account requires, we may have to obtain some additional information
    // from the user before the authentication can proceed.
    //
    await this.#answer_guard (t, s, sig);

    // Having answered the guard challenge does not immediately give us
    // the token. We still have to ask Steam for the state of the
    // authentication session until its result becomes available.
    //
    const a = await poll (t, s, this.#poll_deps (), () => {}, sig);

    // If Steam has given us replacement machine authentication data, keep
    // it for the next credential-based sign-in.
    //
    // Note that the absence of guard data in the result doesn't necessarily
    // invalidate whatever we had saved previously.
    //
    if (a.guard_data !== null)
    {
      await this.#deps.files.write (machine_token_file (account),
                                    Buffer.from (a.guard_data, "utf8"));
    }

    // Let the owner of the client decide what to do with the refresh
    // token. We only need it here for the next stage of establishing the
    // Steam client session.
    //
    this.#on.token (a.refresh_token);
    return a.refresh_token;
  }

  async #authenticate_qr (
    sig: AbortSignal): Promise<{readonly token: string;
                                readonly account: string}>
  {
    // The QR authentication starts in much the same way as the credential
    // authentication above. The interesting difference is that there is
    // no account known to us yet, so there is nothing account-specific we
    // can supply when establishing the authentication session.
    //
    this.#send (emsg.hello, "CMsgClientHello", {protocol_version});

    const t = this.#transport ();
    const s = await begin_qr (t, friendly_name (this.#deps.host), sig);

    // What we get from Steam is the challenge URL associated with the
    // authentication session. How we present this challenge to the user
    // is of no interest to the client itself.
    //
    // Give it to whoever is handling the user interaction and start
    // waiting for Steam to tell us what has become of the authentication
    // session.
    //
    this.#on.qr ({kind: "challenge", url: s.challenge_url});

    // Note that there may be a fair amount of time between someone
    // scanning the challenge and actually approving the sign-in. The
    // polling code can give us some indication of what is happening on
    // the Steam side during this period, so pass it on to the caller.
    //
    // We still have to keep polling until we have the actual result of
    // the authentication.
    //
    const a = await poll (t,
                          s,
                          this.#poll_deps (),
                          (e: poll_event) => {this.#on.qr (e);},
                          sig);

    // Only now do we know which account was used to approve the sign-in.
    // This gives us enough information to save any machine authentication
    // data Steam may have supplied against the corresponding account.
    //
    if (a.guard_data !== null)
    {
      await this.#deps.files.write (machine_token_file (a.account),
                                    Buffer.from (a.guard_data, "utf8"));
    }

    this.#on.token (a.refresh_token);
    return {token: a.refresh_token, account: a.account};
  }

  #poll_deps (): poll_deps
  {
    // Use the same notion of time as the rest of the client. In particular,
    // the delay between two authentication status requests should remain
    // under the control of whoever supplied the clock.
    //
    return {sleep: (ms, sig): Promise<void> => this.#deps.clock.sleep (ms,
                                                                       sig)};
  }

  async #answer_guard (t: transport,
                       s: auth_session,
                       sig: AbortSignal): Promise<void>
  {
    // See if there is something we have to obtain from the user. If Steam
    // is waiting for a confirmation that takes place entirely on its side,
    // there is nothing we can submit here and we can leave the waiting to
    // the polling code.
    //
    const prompt = prompt_of (s.guards);

    if (prompt === null)
      return;

    // There is a bit of an impedance mismatch between the way we interact
    // with Steam and the way the caller may interact with the user. From
    // our point of view we need to suspend the authentication until we
    // have a code to submit. From the caller's point of view the user
    // may take an arbitrary amount of time to provide it.
    //
    // Give the caller a means of completing the wait once it has a code.
    // We must still be able to get out of the wait if the user decides
    // to abandon the sign-in altogether.
    //
    for (let wrong = false;; wrong = true)
    {
      const code = await abortable (new Promise<string> ((resolve) =>
      {
        this.#on.guard (prompt, wrong, resolve);
      }), sig);

      const r = await submit_code (t, s, prompt.kind, code, sig);

      // If Steam accepts the code, we have done everything necessary on
      // our side and can proceed to polling the authentication session.
      //
      // Otherwise go back to the caller for another code. We retain the
      // existing authentication session since we haven't been told that
      // there is anything wrong with the session itself.
      //
      // Let the caller know on subsequent iterations that we are asking
      // again on account of the previous code having been refused.
      //
      if (r === "accepted")
        return;
    }
  }

  async #log_on (token: string,
                 identity: string,
                 sig: AbortSignal): Promise<void>
  {
    // We know the identity of the Steam account from the token. What we
    // don't yet have is the session identity that the CM will assign to
    // this particular logon.
    //
    // Note that we may have already tried to log on using another
    // connection, so make sure no session ID from the previous attempt
    // finds its way into the new logon message.
    //
    this.#steam_id   = jwt_subject (token);
    this.#session_id = 0;

    // The response to the logon does not come back as a response to a
    // job in the sense used by the service calls below. We have to wait
    // for the corresponding message to arrive in the packet handler.
    //
    // Set up the promises before sending the logon since we may have
    // already received the relevant messages by the time we get around
    // to waiting for them.
    //
    this.#logon      = deferred<fields> ();
    this.#owned      = deferred<readonly license[]> ();

    // Supply the client information expected by the CM when establishing
    // a session.
    //
    // @@ The ping value here is somewhat artificial since we haven't
    //    actually measured the CM latency during the directory lookup.
    //    Perhaps we should eventually supply the measured value.
    //
    this.#send (emsg.log_on, "CMsgClientLogon", {
      protocol_version,
      client_language:              "english",
      client_os_type:               this.#deps.os_type,
      should_remember_password:     true,
      obfuscated_private_ip:        {v4: 0},
      supports_rate_limit_response: true,
      machine_name:                 "",
      ping_ms_from_cell_search:     4 + Math.floor (this.#deps.random () *
                                                    30),
      machine_id:                   machine_id (identity),
      chat_mode:                    2,
      access_token:                 token,
    });

    // What we are waiting for here is the result of Steam establishing
    // the client session. Obtaining the authentication token earlier
    // does not imply that the CM will necessarily agree to establish
    // a session using it.
    //
    const r  = await abortable (this.#logon.promise, sig);
    const er = number (r, "eresult");

    if (er !== 1)
      throw new steam_error (`sign-in refused (eresult ${String (er)})`, er);

    // Now that we have a session, we have to periodically give Steam
    // some indication that the client is still there. The interval at
    // which it expects us to do this comes back as part of the logon
    // response.
    //
    // Don't let a zero interval from Steam result in us continuously
    // sending heartbeat messages.
    //
    const s = Math.max (number (r, "heartbeat_seconds"), 1);

    this.#stop_heartbeat = this.#deps.clock.every (s * 1000, () =>
    {
      this.#send (emsg.heartbeat, "CMsgClientHeartBeat", {});
    });
  }

  #transport (): transport
  {
    // The authentication code needs a way of making service calls without
    // having to concern itself with the particulars of a CM connection.
    //
    // There is a distinction we have to make on this side, though. Before
    // logon we may have to establish another connection as part of getting
    // through authentication. Once we have logged on, losing the CM
    // connection means losing the session that we established on it.
    //
    // Note that we make this decision at the point of issuing the request.
    // The transport itself doesn't embody a particular session state.
    //
    return {
      call: (rq, sig): Promise<service_response> => this.#signed_in
        ? this.#service_call (rq, sig)
        : this.#auth_call (rq, sig),
    };
  }

  #service_call (rq: service_request,
                 sig: AbortSignal): Promise<service_response>
  {
    // The service request already contains its encoded body. All that
    // remains for us to do is to send it to the CM using the appropriate
    // service call message and associate its eventual response with the
    // request.
    //
    // Leave the interpretation of the response, including its result code,
    // to the code which made the service request. It may have some
    // context-specific use for a result other than success.
    //
    return this.#request (this.#service_emsg (),
                          rq.method,
                          rq.body,
                          sig,
                          (p) => ({eresult: p.header.eresult,
                                   message: p.header.message,
                                   body:    p.body}));
  }

  async #auth_call (rq: service_request,
                    sig: AbortSignal): Promise<service_response>
  {
    // During authentication we are making calls pertaining to a Steam
    // authentication session which can outlive the CM connection used to
    // make those calls.
    //
    // This is somewhat convenient in our case since the user may spend
    // quite some time entering a guard code or approving a sign-in on
    // another device. By the time we have something to ask Steam, the
    // original CM connection may already have gone away.
    //
    for (let i = 0;; i++)
    {
      if (this.#conn === null)
        await this.#reconnect (sig);

      try
      {
        return await this.#service_call (rq, sig);
      }
      catch (e)
      {
        sig.throwIfAborted ();

        // The case we are trying to deal with here is a connection that
        // was lost in the process of making the authentication call.
        //
        // If we still have the connection, presumably the failure has
        // something to do with the request itself and establishing another
        // connection is unlikely to be of much use.
        //
        // We must stop doing this once we have established an authenticated
        // client session since a new CM connection won't have that session.
        //
        // @@ We may end up repeating a request that Steam has already
        //    processed if the connection was lost before we received its
        //    response. Check which authentication operations can be safely
        //    repeated in this fashion.
        //
        if (this.#signed_in || this.#conn !== null || i + 1 >= cm_attempts)
          throw e;
      }
    }
  }

  async #reconnect (sig: AbortSignal): Promise<void>
  {
    // We normally get here from the authentication transport after losing
    // the connection with which we started authentication.
    //
    // The CM picker should still be available from the original directory
    // lookup. Without it we don't have enough information to establish
    // another connection.
    //
    const p = this.#pick;

    if (p === null)
      throw closed_error ();

    // Introduce ourselves to the new CM just as we did when establishing
    // the original connection. From this CM's point of view we are a
    // previously unknown client making an unauthenticated service call.
    //
    await this.#connect (p, sig);
    this.#send (emsg.hello, "CMsgClientHello", {protocol_version});
  }

  #service_emsg (): number
  {
    // Steam has two variants of the service method call message depending
    // on whether the client has already established a session with the
    // CM.
    //
    // Most notably, we need to make service calls to obtain the very token
    // that will eventually allow us to use the authenticated variant.
    //
    return this.#signed_in
      ? emsg.service_method_call
      : emsg.service_method_call_non_authed;
  }

  async #call (method: string,
               rq: message,
               rs: message,
               v: fields,
               sig: AbortSignal): Promise<fields>
  {
    // This is the interface we use for the client service calls for which
    // we know both the request and response message types.
    //
    // One thing to keep in mind with these calls is that Steam can refuse
    // the request without necessarily supplying a body that we can
    // interpret as the expected response message. So first get hold of
    // the response packet itself and see what Steam has to say about the
    // request.
    //
    const r = await this.#request (emsg.service_method_call,
                                   method,
                                   codec.encode (rq, v),
                                   sig,
                                   (p) => p);

    if (r.header.eresult !== 1)
    {
      // Steam may have supplied some reasonably useful text describing
      // the failure. If that's not the case, we can at least indicate
      // which method the failure pertains to.
      //
      const h = r.header;
      const s = h.message === "" ? `${method} refused` : h.message;
      throw new steam_error (s, h.eresult);
    }

    return decode_body (rs, r);
  }

  #request<value> (e: number,
                   name: string,
                   body: Uint8Array,
                   sig: AbortSignal,
                   f: (p: packet) => value): Promise<value>
  {
    // Most of our requests happen to have a single response packet from
    // which we can immediately obtain the result we are interested in.
    //
    // There are exceptions to this (see the product information request
    // below), so implement this common case in terms of the slightly
    // more general job interface.
    //
    return this.#job (e, name, body, sig, (p, done) => {done (f (p));});
  }

  #job<value> (e: number,
               name: string,
               body: Uint8Array,
               sig: AbortSignal,
               take: job_take<value>): Promise<value>
  {
    // A Steam job is essentially an association between a request we have
    // sent and whatever response packets Steam will subsequently send us
    // as a consequence of that request.
    //
    // There may be any number of these outstanding on the same connection
    // at a given time. In particular, their responses may arrive in an
    // entirely different order from the one in which we issued them.
    //
    sig.throwIfAborted ();

    const c = this.#conn;

    if (c === null || !c.open)
      return Promise.reject (closed_error ());

    // We supply the source job ID with the request and expect Steam to
    // put it into the target job ID of the corresponding responses.
    //
    // All that matters to us when choosing these IDs is that we can tell
    // our outstanding jobs apart. Keep incrementing the counter for the
    // lifetime of the client so that we don't end up associating a late
    // response with another job.
    //
    // @@ We are unlikely to come anywhere near the limit of JavaScript's
    //    exact integer representation here. Still, perhaps we should use
    //    a bigint since the actual job ID field is 64 bits wide.
    //
    const id = String (++this.#next_job);
    const d  = Promise.withResolvers<value> ();

    // Cancelling a job here means that we are no longer interested in the
    // responses to it. The request may already have made it to Steam and
    // we may continue to receive responses for it on this connection.
    //
    // Remove the association so that when any such response makes it to
    // the packet handler we have no job to deliver it to.
    //
    const abort = (): void =>
    {
      this.#jobs.delete (id);
      d.reject (abort_reason (sig));
    };

    sig.addEventListener ("abort", abort, {once: true});

    // Once a job is finished, there are two ways in which something could
    // still try to reach it: a response from Steam and an abort from the
    // caller. Remove the means by which either can get to it.
    //
    const finish = (): void =>
    {
      this.#jobs.delete (id);
      sig.removeEventListener ("abort", abort);
    };

    this.#jobs.set (id, {
      take: (p): void =>
      {
        // The fact that we have received a response for a job doesn't
        // necessarily mean the job is finished.
        //
        // Leave this determination to the code that understands the
        // particular response message. It can consume as many packets as
        // it needs and eventually call done() once it has gathered enough
        // information to produce its result.
        //
        // We may fail in the process of interpreting a response (for
        // example, if its body cannot be decoded). In this case the job
        // has failed and there is nothing useful we can do with any
        // subsequent response packets.
        //
        try
        {
          take (p, (v) =>
          {
            finish ();
            d.resolve (v);
          });
        }
        catch (x)
        {
          finish ();
          d.reject (x);
        }
      },
      fail: (x): void =>
      {
        finish ();
        d.reject (x);
      },
    });

    // Note that we have to register the job before giving the request
    // to the connection. From the moment the request goes out we should
    // be prepared to deal with a response to it.
    //
    // @@ What happens if send() throws synchronously here? It looks like
    //    we would leave the job registered until its signal is aborted
    //    or the connection goes away. Perhaps we should deal with this
    //    in the same way as a failure reported through the job itself.
    //
    c.send ({emsg:       e,
             steam_id:   this.#header_steam_id (e),
             session_id: this.#header_session_id (e),
             job_source: id,
             job_target: job_none,
             job_name:   name},
            body);

    return d.promise;
  }

  #send (e: number, m: message, v: fields): void
  {
    // There are messages for which we have no response job to establish
    // (a heartbeat is a good example of this).
    //
    // We may receive another message from Steam as a consequence of
    // sending one of these, but it will have to be dealt with according
    // to its message type in the packet handler.
    //
    this.#conn?.send ({emsg:       e,
                       steam_id:   this.#header_steam_id (e),
                       session_id: this.#header_session_id (e),
                       job_source: job_none,
                       job_target: job_none,
                       job_name:   ""},
                      codec.encode (m, v));
  }

  #header_steam_id (e: number): string
  {
    // There is a period of time during sign-in where we know the SteamID
    // of the account we intend to log on as but are still talking to
    // the CM as an unauthenticated client.
    //
    // In particular, having figured out the SteamID from the token does
    // not give us a reason to put it into the header of an anonymous
    // service request.
    //
    return e === emsg.hello || e === emsg.service_method_call_non_authed
      ? "0"
      : this.#steam_id;
  }

  #header_session_id (e: number): number
  {
    // For much the same reason, the messages that belong to the
    // unauthenticated exchange must carry no session ID. We may have one
    // left over from a previous connection that has no bearing on the
    // connection over which the message is about to be sent.
    //
    return e === emsg.hello || e === emsg.service_method_call_non_authed
      ? 0
      : this.#session_id;
  }

  #receive (p: packet): void
  {
    const h = p.header;

    // The CM supplies us with the session identity in the message header.
    // We will need to reproduce it in the headers of subsequent outgoing
    // messages.
    //
    // Note that we receive this information outside of the message body.
    // Deal with it here so that it is available irrespective of which
    // message we happen to be processing.
    //
    // We can still receive messages with an anonymous header, so don't
    // let one of these wipe out the identity we have already obtained.
    //
    if (h.session_id !== 0 && h.steam_id !== "0")
    {
      this.#session_id = h.session_id;
      this.#steam_id   = h.steam_id;
    }

    // If the message is addressed to one of our jobs, we already have
    // code waiting to interpret it. In particular, the job is in a
    // position to know whether this is the last response it expects to
    // receive.
    //
    // It is quite possible that the job no longer exists by the time we
    // receive the response (for example, if its caller cancelled the
    // request). There is nothing left to do with such a response.
    //
    if (job_present (h.job_target))
    {
      this.#jobs.get (h.job_target)?.take (p);
      return;
    }

    // The remaining messages of interest to us are those Steam sends to
    // the client as part of maintaining the session. There isn't
    // necessarily a corresponding request waiting for any of these.
    //
    switch (h.emsg)
    {
      case emsg.log_on_response:
        this.#logon?.resolve (decode_body ("CMsgClientLogonResponse", p));
        break;

      case emsg.logged_off:
      {
        // Steam can terminate the client session without first closing
        // the underlying connection. As far as the client is concerned,
        // the two have much the same implication since the connection
        // can no longer be used for our authenticated requests.
        //
        const r = decode_body ("CMsgClientLoggedOff", p);
        const n = number (r, "eresult");
        this.#lost (new steam_error (`logged off (eresult ${String (n)})`,
                                     n));
        break;
      }

      case emsg.license_list:
        this.#take_licenses (decode_body ("CMsgClientLicenseList", p));
        break;

      default:
        break;
    }
  }

  #take_licenses (r: fields): void
  {
    // The somewhat non-obvious part of determining what an account owns
    // is that Steam gives us a list of licensed packages. What we are
    // normally interested in, on the other hand, is which apps and depots
    // the account has access to.
    //
    // A package may grant access to several of either and there is
    // nothing in the license list itself telling us which they are.
    //
    // We will have to obtain the product information for these packages
    // to make this determination.
    //
    const ls = entries (r, "licenses").map ((l) => ({
      package:      number (l, "package_id"),
      flags:        number (l, "flags"),
      territory:    number (l, "territory_code"),
      country:      text (l, "purchase_country_code"),
      access_token: long (l, "access_token"),
    }));

    // We can make what we already know about the licenses available
    // immediately. Use null for the package contents since, at this
    // point, we simply don't know what the packages contain.
    //
    // There is a meaningful distinction here between having obtained
    // information for a package that contains no depots and having been
    // unable to obtain any information about its depots in the first place.
    //
    this.#licenses = ls.map ((l) => ({package:   l.package,
                                      flags:     l.flags,
                                      territory: l.territory,
                                      country:   l.country,
                                      apps:      null,
                                      depots:    null}));

    // Along with the package IDs Steam may have supplied access tokens
    // for their product information. Include these in the request for
    // the corresponding packages.
    //
    // Since we are going to have to look up product information for each
    // package in the license list, we may as well ask Steam for all of
    // them in one go.
    //
    const info = new Map<number, kv_object | null> ();
    const want = ls.map ((l) => ({packageid:    l.package,
                                  access_token: l.access_token}));

    // Keep hold of the particular promise that we are supposed to
    // complete as a result of processing this license list. The request
    // may still be outstanding when the client's session state changes.
    //
    const owned = this.#owned;

    const take: job_take<null> = (p, done) =>
    {
      // One peculiarity of the product information request is that Steam
      // can break its response up into several messages.
      //
      // In particular, receiving some of the packages we asked for
      // doesn't tell us much about whether there are more responses on
      // the way. Accumulate the information as we receive it and let
      // Steam tell us when we have received the last of it.
      //
      const b = decode_body ("CMsgClientPICSProductInfoResponse", p);

      for (const k of entries (b, "packages"))
      {
        // The package contents themselves are in a KeyValues document
        // embedded in the protobuf message.
        //
        // The document contains an object corresponding to the package
        // ID, which is what we will eventually look at to find out what
        // the package grants access to.
        //
        // Note that we may get a package entry without a usable document
        // in it. Remember this as unavailable product information.
        //
        const id  = number (k, "packageid");
        const buf = bytes (k, "buffer");
        const kv  = buf.length === 0
          ? null
          : parse_keyvalues (buf.subarray (4));
        const o   = kv?.[String (id)];

        info.set (id, typeof o === "object" ? o : null);
      }

      // As long as Steam says there are more responses pending, leave
      // the job in place so we can receive them using the same job ID.
      //
      if (!flag (b, "response_pending"))
        done (null);
    };

    const rq = codec.encode ("CMsgClientPICSProductInfoRequest",
                             {packages: want, apps: []});

    // The ownership determination has a lifetime of its own since it
    // started as a consequence of receiving a message from Steam. There
    // isn't a caller around whose cancellation signal we could reasonably
    // use for it.
    //
    // We should still have some upper bound on how long we are prepared
    // to wait for the product information. Otherwise anyone waiting for
    // ownership() could end up waiting indefinitely for a response that
    // is never going to arrive.
    //
    const sig = AbortSignal.timeout (60_000);

    this.#job (emsg.product_info, "", rq, sig, take).then (
      () => {this.#own (info, owned);},
      (e: unknown) => {owned.reject (e);});
  }

  #own (info: ReadonlyMap<number, kv_object | null>,
        owned: PromiseWithResolvers<readonly license[]>): void
  {
    // We now have both the licenses and whatever information Steam has
    // managed to give us about the corresponding packages.
    //
    // Go over the license list again, this time filling in what we know
    // about the contents of each package.
    //
    // We deliberately retain the entries for which we couldn't obtain
    // product information. We still know something about these licenses,
    // even if we can't currently say what apps or depots they cover.
    //
    // @@ We use the current license list here. If Steam sends another
    //    license list before the product information for the previous
    //    one has arrived, we could end up combining the two. Perhaps
    //    the list should be captured along with the ownership promise.
    //
    const ls = (this.#licenses ?? []).map ((l) =>
    {
      const o = info.get (l.package) ?? null;

      return o === null
        ? l
        : {...l,
           apps:   kv_numbers (o, "appids"),
           depots: kv_numbers (o, "depotids")};
    });

    // Make the completed list available to the synchronous ownership
    // queries before waking up anyone waiting for this information.
    //
    this.#licenses = ls;
    owned.resolve (ls);
  }

  #owned_licenses (): readonly license[]
  {
    // The mere presence of a package in the account's license list
    // doesn't necessarily imply that the license is still in effect.
    //
    // Leave the original list intact since there may be some interest
    // in knowing about such licenses. For the purpose of the ownership
    // queries we only consider licenses that are not marked as expired.
    //
    return (this.#licenses ?? []).filter (
      (l) => (l.flags & license_expired) === 0);
  }

  async #find_depot_key (app: number,
                         depot: number): Promise<Uint8Array>
  {
    // Before involving Steam in obtaining the depot key, see if we have
    // one left over from a previous invocation of the installer.
    //
    // There is little to be gained from repeatedly obtaining the same
    // key on every run. At the same time, we don't want to assume that
    // a key we obtained at some point in the past will remain suitable
    // indefinitely.
    //
    // Keep the time at which we obtained the key alongside the key
    // itself. For our purposes a four-byte Unix timestamp in seconds
    // is sufficient.
    //
    const f = depot_key_file (app, depot);
    const c = await this.#deps.files.read (f);

    if (c !== null && c.length > 4)
    {
      const v  = Buffer.from (c.buffer, c.byteOffset, c.byteLength);
      const at = v.readUInt32LE (0) * 1000;

      // Note that the age limit is a property of our cache. We have no
      // information from Steam saying at what point this particular key
      // will cease to be usable.
      //
      // @@ We could probably be a bit stricter about what we accept here.
      //    In particular, we know the size of a usable AES-256 key and
      //    could reject a cache entry with an implausible timestamp.
      //
      if (this.#deps.clock.now_ms () - at < depot_key_age_ms)
        return v.subarray (4);
    }

    // If the key is absent or sufficiently old, we will have to obtain
    // it from Steam using the authenticated CM session.
    //
    // There may be several callers waiting for the result of this
    // operation (see depot_key() above). Consequently, the timeout here
    // belongs to the key request itself and is independent of how long
    // any particular caller is prepared to wait for it.
    //
    const r = await this.#request (
      emsg.depot_key,
      "",
      codec.encode ("CMsgClientGetDepotDecryptionKey",
                    {depot_id: depot, app_id: app}),
      AbortSignal.timeout (60_000),
      (p) => decode_body ("CMsgClientGetDepotDecryptionKeyResponse", p));

    const er = number (r, "eresult");

    if (er !== 1)
      throw new steam_error (`depot key refused (eresult ${String (er)})`,
                             er);

    // Steam includes the depot ID in the response. Since we are about
    // to remember the key for potentially quite some time, make sure
    // that it pertains to the depot for which we asked.
    //
    if (number (r, "depot_id") !== depot)
      throw new steam_error ("depot key for another depot");

    const key = bytes (r, "depot_encryption_key");

    // Recreate the cache file complete with the time at which we
    // obtained the new key.
    //
    // Note that we only need second granularity here since the age at
    // which we are interested in refreshing the key is on the order of
    // days.
    //
    const out = Buffer.alloc (4 + key.length);
    out.writeUInt32LE (Math.floor (this.#deps.clock.now_ms () / 1000), 0);
    out.set (key, 4);

    await this.#deps.files.write (f, out);
    return key;
  }

  async #download (app: number,
                   path: string,
                   sig: AbortSignal): Promise<Uint8Array>
  {
    const now = this.#deps.clock.now_ms ();

    // The content server directory is something we will be using for
    // practically every chunk we download. We can reasonably expect
    // there to be a considerable number of these, so keep the directory
    // response around for some time.
    //
    // Unlike the manifest contents, the suitability of the servers in
    // this list is something that may change over the course of a lengthy
    // download. Go back to Steam for a fresh list from time to time.
    //
    // @@ Several downloads may find the list expired at the same time
    //    and each go off to obtain a fresh one. We could share the
    //    directory lookup in much the same way as we share the depot
    //    key lookup.
    //
    if (this.#servers === null ||
        now - this.#servers.at_ms > content_server_ms)
    {
      this.#servers = {
        at_ms: now,
        list:  await find_content_servers (this.#deps.fetch, sig),
      };
    }

    // Steam may tell us that a content server is only suitable for a
    // particular set of apps. Account for this before picking from the
    // preferred servers since otherwise we could end up repeatedly
    // selecting a perfectly usable server which simply doesn't serve
    // the content we are interested in.
    //
    const all = this.#servers.list.filter (
      (s) => s.https && (s.apps === null || s.apps.includes (app)));

    // As with the CM directory, pick from the first few suitable servers.
    // In the case of downloading chunks this has the added benefit that
    // successive requests don't necessarily end up at the same server.
    //
    const top = all.slice (0, cm_choices);
    const s   = top[Math.floor (this.#deps.random () * top.length)];

    if (s === undefined)
      throw new steam_error ("no content servers available");

    // At this point all the Steam-specific work necessary to construct
    // the resource path has already been done by the caller. All we have
    // left to do is obtain the resource from the content server over
    // HTTPS.
    //
    const r = await this.#deps.fetch (
      `https://${s.host}${path}`,
      sig);

    if (!r.ok)
    {
      // We have some code further up that may be interested in being
      // able to distinguish a rate limit from an ordinary failure to
      // obtain a resource.
      //
      // Map HTTP 429 to the corresponding Steam result used for rate
      // limiting so this can be dealt with in the same way as a rate
      // limit encountered when making a Steam service call.
      //
      throw new steam_error (`content server status ${String (r.status)}`,
                             r.status === 429 ? 84 : null);
    }

    // The interpretation of the resource depends on what the caller
    // asked us to download. In particular, a chunk will have to go
    // through decryption before we can make much sense of its contents.
    //
    return new Uint8Array (await r.arrayBuffer ());
  }

  #lost (e: steam_error): void
  {
    // Losing a connection during authentication and losing it after we
    // have established a session have somewhat different implications
    // for the caller.
    //
    // In the former case there is already code in the sign-in path
    // dealing with the failure (and possibly establishing another
    // connection). There is no established Steam session for the caller
    // to have lost at this point.
    //
    // Once we have logged on, we may no longer have anyone waiting for
    // the result of a particular request. The caller still needs to find
    // out that the session it was using has gone away.
    //
    const was = this.#signed_in;

    this.#end (e);

    if (was)
      this.#on.closed (e);
  }

  #end (e: steam_error | null): void
  {
    // There may still be a fair amount of work outstanding on the session
    // by the time we decide to bring it to an end.
    //
    // In particular, we shouldn't leave anyone waiting for a response
    // from a connection that we either cannot use any longer or are
    // about to close ourselves.
    //
    // Use the actual reason for losing the session if we have one.
    // Otherwise all we can reasonably say about the outstanding
    // operations is that their connection has been closed.
    //
    const x = e ?? closed_error ();

    // Stop producing heartbeat messages before disposing of the
    // connection over which we were sending them.
    //
    if (this.#stop_heartbeat !== null)
    {
      this.#stop_heartbeat ();
      this.#stop_heartbeat = null;
    }

    // We may still have a connection here even if Steam has already
    // informed us that the session is over. Dispose of it as part of
    // bringing the session to an end.
    //
    // @@ We assume close() cannot synchronously end up back in #lost()
    //    in a way that causes us to try closing the same connection
    //    again. Perhaps it would be clearer to detach the connection
    //    from the client before closing it.
    //
    this.#conn?.close ();
    this.#conn = null;

    this.#signed_in = false;

    // The logon response is handled separately from ordinary jobs.
    // Account for it since it may be precisely this response that the
    // caller was waiting for when we lost the connection.
    //
    this.#logon?.reject (x);

    // Note that failing a job has the effect of removing it from the
    // job map. Take a copy of the values before going through them so
    // the cleanup performed by the individual jobs doesn't interfere
    // with the traversal.
    //
    for (const j of [...this.#jobs.values ()])
      j.fail (x);

    this.#jobs.clear ();

    // Finally, we may have someone waiting for the ownership information
    // without there actually being a corresponding job outstanding yet.
    // For example, we could have logged on successfully and subsequently
    // lost the connection before receiving the license list.
    //
    // Make sure we don't leave that wait outstanding either.
    //
    this.#owned.reject (x);
  }
}
