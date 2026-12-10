// The part of steam-user (5.3.0) that Xi uses, which comes without types.
// The names are steam-user's; the composition root maps them onto the
// Steam adapter's (see main/services/steam.ts), where each is explained.
//
declare module "steam-user"
{
  export default class SteamUser
  {
    constructor (options: {
      readonly dataDirectory:      null;
      readonly enablePicsCache:    boolean;
      readonly autoRelogin:        boolean;
      readonly renewRefreshTokens: boolean;
    });

    logOn (details: {readonly accountName: string;
                     readonly password:    string} |
                    {readonly refreshToken: string}): void;
    logOff (): void;

    on (event: "loggedOn" | "ownershipCached", f: () => void): this;
    on (event: "error", f: (e: Error) => void): this;
    on (event: "refreshToken", f: (token: string) => void): this;
    on (event: "steamGuard",
      f: (domain: string | null,
        callback: (code: string) => void,
        last_code_wrong: boolean) => void): this;

    ownsApp (id: number): boolean;
    ownsDepot (id: number): boolean;

    getProductInfo (
      apps:        readonly number[],
      packages:    readonly number[],
      incl_tokens: boolean
    ): Promise<{readonly apps: Readonly<Record<string,
      {readonly appinfo: unknown}>>}>;

    getManifest (
      app:    number,
      depot:  number,
      gid:    string,
      branch: string
    ): Promise<{readonly manifest: unknown}>;

    downloadChunk (
      app:   number,
      depot: number,
      sha:   string
    ): Promise<{readonly chunk: Uint8Array}>;
  }
}

// The worker of lzma (2.3.2), whose decompress () steam-user calls with the
// data and a callback (see steam-user-lzma.ts).
//
declare module "lzma/src/lzma_worker.js"
{
  const worker: {
    readonly LZMA_WORKER: {
      readonly decompress: (
        data:     Uint8Array,
        callback: (result: unknown, error: unknown) => void
      ) => void;
    };
  };

  export default worker;
}
