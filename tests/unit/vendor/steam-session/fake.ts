import {
  make_codec,
} from "../../../../vendor/steam-session/src/codec";

import descriptor from "../../../../vendor/steam-session/src/protobufs.json";

import type {
  fields,
} from "../../../../vendor/steam-session/src/fields";

import type {
  service_response,
  transport,
} from "../../../../vendor/steam-session/src/transport";

export interface pending
{
  readonly method:  string;
  readonly request: fields;
  readonly sig:     AbortSignal;

  answer (v: fields): void;
  refuse (eresult: number, message?: string): void;
  fail (e: unknown): void;
}

export interface service
{
  readonly transport: transport;

  next (): Promise<pending>;
}

const messages: Readonly<Record<string, string>> = {
  GetPasswordRSAPublicKey:             "GetPasswordRSAPublicKey",
  BeginAuthSessionViaCredentials:      "BeginAuthSessionViaCredentials",
  BeginAuthSessionViaQR:               "BeginAuthSessionViaQR",
  UpdateAuthSessionWithSteamGuardCode: "UpdateAuthSessionWithSteamGuardCode",
  PollAuthSessionStatus:               "PollAuthSessionStatus",
  GenerateAccessTokenForApp:           "AccessToken_GenerateForApp",
};

const codec = make_codec<string> (descriptor);

function
message_of (method: string): string
{
  const m = /^Authentication\.(\w+)#1$/.exec (method)?.[1];
  const n = m === undefined ? undefined : messages[m];

  if (n === undefined)
    throw new Error (`unexpected method '${method}'`);

  return `CAuthentication_${n}`;
}

export function
make_service (): service
{
  const queue: pending[]                               = [];
  const waiters: ((p: pending) => void)[]              = [];

  const transport: transport = {
    call: (rq, sig): Promise<service_response> =>
    {
      const n = message_of (rq.method);
      const d = Promise.withResolvers<service_response> ();

      const p: pending = {
        method:  rq.method,
        request: codec.decode (`${n}_Request`, rq.body),
        sig,
        answer:  (v): void =>
        {
          d.resolve ({eresult: 1,
                      message: "",
                      body:    codec.encode (`${n}_Response`, v)});
        },
        refuse:  (eresult, message = ""): void =>
        {
          d.resolve ({eresult, message, body: new Uint8Array ()});
        },
        fail:    (e): void => {d.reject (e);},
      };

      const w = waiters.shift ();

      if (w === undefined)
        queue.push (p);
      else
        w (p);

      return d.promise;
    },
  };

  return {
    transport,
    next: (): Promise<pending> =>
    {
      const p = queue.shift ();

      if (p !== undefined)
        return Promise.resolve (p);

      return new Promise<pending> ((resolve) => {waiters.push (resolve);});
    },
  };
}

export interface sleeper
{
  readonly sleep: (ms: number, sig: AbortSignal) => Promise<void>;

  next (): Promise<{readonly ms: number; wake (): void}>;
}

export function
make_sleeper (): sleeper
{
  const waiting: {ms: number; wake (): void}[]                 = [];
  const waiters: ((s: {ms: number; wake (): void}) => void)[] = [];

  return {
    sleep: (ms, sig): Promise<void> =>
    {
      const d = Promise.withResolvers<undefined> ();
      const s = {ms, wake: (): void => {d.resolve (undefined);}};

      sig.addEventListener ("abort", () => {d.reject (sig.reason);},
                            {once: true});

      const w = waiters.shift ();

      if (w === undefined)
        waiting.push (s);
      else
        w (s);

      return d.promise;
    },

    next: (): Promise<{readonly ms: number; wake (): void}> =>
    {
      const s = waiting.shift ();

      if (s !== undefined)
        return Promise.resolve (s);

      return new Promise ((resolve) => {waiters.push (resolve);});
    },
  };
}
