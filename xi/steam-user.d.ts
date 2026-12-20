// The subset of the steam-user (5.3.0) interface that we use in Xi. The
// package does not come with TypeScript declarations, so we provide our
// own here, as we come across things that we need from it.
//
// The idea is to keep this declaration close to what the library actually
// exposes. In particular, we preserve its terminology here since otherwise
// it becomes quite difficult to relate a call to the corresponding code in
// steam-user when investigating a problem. The composition root takes care
// of adapting this interface to the one used by the rest of Xi (see
// main/services/steam.ts).
//
// Note that we only describe as much of the returned objects as is necessary
// to get the data out of steam-user and into the adapter. The fact that we
// have a declaration for a function returning data from Steam does not
// establish anything about the validity of that data. This is something
// that we still have to establish when processing the result of the call.
//
// @@ Perhaps revisit this if steam-user starts shipping its own declarations.
//    For now there seems to be little benefit in maintaining a description
//    of the entire library.
//
declare module "steam-user"
{
  export default class SteamUser
  {
    constructor (options: {
      // We always pass a directory of Xi's. Otherwise steam-user will
      // use a platform-dependent directory in which it can keep information
      // from previous sessions, independently of anything Xi does with
      // its own persistent state.
      //
      readonly dataDirectory: string;

      // The somewhat unfortunate part about checking ownership of an app
      // or depot is that having successfully logged on to Steam is not
      // sufficient. Steam-user needs to populate its product information
      // cache before it can work out what the licenses associated with
      // the account actually entitle us to.
      //
      // See the ownershipCached event below.
      //
      readonly enablePicsCache: boolean;

      // Steam-user can try to establish another session on its own if the
      // connection to Steam goes away. We expose the option here so that
      // the composition root can arrange for the lifetime of the session
      // to be governed by Xi's notion of the operation that is using it.
      //
      readonly autoRelogin: boolean;

      // Whether to attempt to obtain a new refresh token when logging on
      // with an existing one. Note that the token, if renewed, comes back
      // to us separately via the refreshToken event.
      //
      readonly renewRefreshTokens: boolean;
    });

    // There are two ways in which we establish a session with Steam. The
    // first is when the user supplies their credentials and we have to go
    // through the authentication procedure. Once we have a refresh token,
    // we can use it to establish another session without asking the user
    // for their password again.
    //
    // Note that logOn() merely initiates this procedure. Returning from
    // the call tells us nothing about whether we have managed to establish
    // a session. We have to wait for one of the relevant events below and,
    // potentially, arrange for the user to complete a Steam Guard challenge
    // before we get there.
    //
    logOn (details: {readonly accountName: string;
                     readonly password:    string} |
                    {readonly refreshToken: string}): void;

    // Initiate the termination of the session. As with logOn(), there is
    // no completion value here for the caller to wait on.
    //
    logOff (): void;

    // There are two points during logon that are of interest to us. The
    // first is when Steam has accepted the logon and the session has been
    // established. The second is when steam-user has accumulated enough
    // information about the account's licenses to answer ownership queries.
    //
    // It is tempting to proceed with the ownership check from the loggedOn
    // handler since, from the user's point of view, we have already signed
    // in at that point. In fact, there may still be some work going on in
    // steam-user to populate the cache on which these queries depend.
    //
    // We thus have to wait for ownershipCached before calling ownsApp()
    // or ownsDepot() (which is why we need enablePicsCache above).
    //
    on (event: "loggedOn" | "ownershipCached", f: () => void): this;

    // Note that a failure to establish a session can be reported here
    // after the call to logOn() has returned. The adapter has to arrange
    // for such an error to reach the operation on whose behalf we initiated
    // the logon.
    //
    // We keep the library's Error at this level. The interpretation of
    // what went wrong belongs in the adapter, where we have enough context
    // to decide what the failure means to Xi.
    //
    on (event: "error", f: (e: Error) => void): this;

    // The refresh token is delivered to us independently of the event
    // indicating that the session has been established. In particular, we
    // should avoid making the delivery of a new token a prerequisite for
    // considering a logon with an existing token successful.
    //
    // Note that possession of this value allows us to establish another
    // session with the account. As soon as it makes its way into Xi it
    // should be subject to the same handling as the other authentication
    // secrets.
    //
    on (event: "refreshToken", f: (token: string) => void): this;

    // Steam-user has a somewhat unusual way of dealing with Steam Guard.
    // When it gets to the point where it needs a code from the user, it
    // gives us a function to call once we have obtained the code.
    //
    // In other words, there is already an authentication procedure in
    // progress at this point and what the callback does is allow us to
    // continue it. There is no need to initiate another logon with the
    // credentials and the code that the user has just supplied.
    //
    // The domain, if present, identifies the mail domain to which Steam
    // sent the code. If it is absent, then we are dealing with an
    // authenticator code.
    //
    // We can get here again if the code supplied on the previous attempt
    // was incorrect, in which case last_code_wrong will be true. From
    // Xi's point of view this is still the same authentication procedure
    // and we need to give the user another opportunity to supply the code.
    //
    // Note that the callback belongs to the challenge that produced this
    // event. We should only retain it for as long as that challenge is
    // outstanding.
    //
    on (event: "steamGuard",
      f: (domain: string | null,
        callback: (code: string) => void,
        last_code_wrong: boolean) => void): this;

    // Both of these functions consult the ownership information that
    // steam-user has accumulated for the account in the course of
    // establishing the session with Steam.
    //
    // Note that there is no communication with Steam involved in
    // answering either of these queries. This is why we can get an
    // answer synchronously and, more importantly, why we have to be
    // somewhat careful about when we start calling these functions.
    //
    // In particular, the caller must wait for ownershipCached before
    // attempting to establish ownership of anything. Up until that
    // point a negative answer could simply mean that steam-user has
    // yet to obtain the information from which it can derive an answer.
    //
    // We need the depot ownership query in addition to the application
    // one since there can be some variation in which depots of an
    // application Steam makes available to an account depending on
    // which package the account owns.
    //
    ownsApp (id: number): boolean;
    ownsDepot (id: number): boolean;

    // Steam reports the account's licenses in terms of package IDs.
    // To establish what a particular license entitles the account to,
    // we need to obtain the information about the corresponding package
    // (see picsCache below).
    //
    // We are primarily interested in this information for diagnostic
    // purposes. Should ownsApp() return a surprising result for an
    // account, it would be useful to be able to see what licenses
    // Steam has issued to it in connection with the game.
    //
    readonly licenses: readonly {
      readonly package_id:            number;
      readonly flags:                 number;
      readonly territory_code:        number;
      readonly purchase_country_code: string;
    }[];

    // The portion of the PICS cache that is of interest to us.
    //
    // Note that having a license for a package doesn't necessarily mean
    // that steam-user has a corresponding entry in this cache. And the
    // presence of an entry doesn't necessarily mean that it contains
    // package information.
    //
    // We account for these cases separately when extracting information
    // from the cache. In particular, we want to be able to distinguish
    // a package that we have established to contain no depots from one
    // for which we have been unable to obtain the list of depots.
    //
    readonly picsCache: {
      readonly packages: Readonly<Record<string, {
        readonly packageinfo?: {
          readonly appids?:   readonly number[];
          readonly depotids?: readonly number[];
        } | null;
      } | undefined>>;
    };

    // Retrieve a particular revision of a depot. By the time we get here
    // we already know the manifest ID: Xi pins the one it installs.
    //
    // The manifest describes how the contents of the depot are laid out.
    // In particular, it gives us enough information to work out which
    // chunks we need to download and where the contents of each chunk
    // belong in the corresponding file.
    //
    // Note that the manifest ID (gid) is a string. Steam uses a 64-bit
    // integer for this which we cannot in general represent exactly
    // using a JavaScript number. It must make its way from Xi's table of
    // pinned depots to this call without going through such a conversion.
    //
    // We leave the actual manifest as unknown.
    // Steam-user has taken care of retrieving and parsing it by this
    // point, but we still need to establish that its contents describe
    // something that we can safely materialize on the local filesystem.
    //
    getManifest (
      app:    number,
      depot:  number,
      gid:    string,
      branch: string
    ): Promise<{readonly manifest: unknown}>;

    // Download a single chunk identified by the SHA1 hash found in the
    // depot manifest.
    //
    // There is quite a bit going on behind this seemingly straightforward
    // interface. Steam-user takes care of getting access to the content
    // server and processing the downloaded data to produce the original
    // contents of the chunk. It verifies the hash of these contents
    // before returning them to us.
    //
    // This leaves us with the part of the download procedure that has
    // to be coordinated with the rest of the installation. In particular,
    // it is up to Xi to decide when a chunk is needed and when it can be
    // considered to have been committed to the file being assembled.
    //
    // Note that steam-user actually returns a Node Buffer here. All we
    // require from it at this level is the byte array interface, so there
    // is no reason to describe the result in terms of Buffer.
    //
    downloadChunk (
      app:   number,
      depot: number,
      sha:   string
    ): Promise<{readonly chunk: Uint8Array}>;
  }
}

// The implementation of the LZMA decoder that comes with lzma (2.3.2).
//
// Normally we would get at this functionality by importing the lzma package
// itself. The complication here is that steam-user works out the name of
// the decoder package at runtime, which webpack cannot follow when putting
// together the application bundle.
//
// We arrange for the decoder used by steam-user to be supplied by a small
// shim of our own (see steam-user-lzma.ts). Since the lzma package's entry
// point ultimately gets the decoder from this file anyway, we can get at
// the function we need directly.
//
// There is very little of the worker's interface that we need to describe
// here. As far as steam-user is concerned, it needs to be able to give the
// decoder some compressed data and receive the result through a callback.
//
declare module "lzma/src/lzma_worker.js"
{
  const worker: {
    readonly LZMA_WORKER: {
      // Note that this is the callback form of decompress(). We preserve
      // this form since the function exported by the shim is going to be
      // called by steam-user as if it came from the decoder package itself.
      //
      // We leave the callback arguments as unknown. The shim has no
      // business interpreting either of these values since the callback
      // that receives them belongs to steam-user.
      //
      readonly decompress: (
        data:     Uint8Array,
        callback: (result: unknown, error: unknown) => void
      ) => void;
    };
  };

  export default worker;
}
