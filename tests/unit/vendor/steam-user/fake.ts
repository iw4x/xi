import {
  make_codec,
} from "../../../../vendor/steam-session/src/codec";

import d from "../../../../vendor/steam-session/src/protobufs.json";

import {
  steam_client,
} from "../../../../vendor/steam-user/src/client";

import {
  codec,
  decode_packet,
  job_none,
} from "../../../../vendor/steam-user/src/message";

import type {
  fields,
} from "../../../../vendor/steam-session/src/fields";

import type {
  client_handlers,
  guard_prompt,
  qr_event,
} from "../../../../vendor/steam-user/src/client";

import type {
  socket,
  socket_events,
} from "../../../../vendor/steam-user/src/connection";

import type {
  message,
  packet,
} from "../../../../vendor/steam-user/src/message";

export const auth = make_codec<string> (d);

export interface cm_socket
{
  readonly url:  string;
  readonly sent: packet[];
  closed:        boolean;

  open (): void;
  drop (): void;
  deliver (data: Uint8Array): void;
  record (data: Uint8Array): void;
  next (): Promise<packet>;
}

export interface server_header
{
  readonly emsg:        number;
  readonly job_target?: string;
  readonly steam_id?:   string;
  readonly session_id?: number;
  readonly eresult?:    number;
  readonly message?:    string;
}

export function
server_packet (h: server_header, body: Uint8Array): Uint8Array
{
  const p = codec.encode ("CMsgProtoBufHeader", {
    steamid:          h.steam_id ?? "0",
    client_sessionid: h.session_id ?? 0,
    jobid_source:     job_none,
    jobid_target:     h.job_target ?? job_none,
    eresult:          h.eresult ?? 1,
    error_message:    h.message ?? "",
  });

  const r = Buffer.alloc (8 + p.length + body.length);
  r.writeUInt32LE ((h.emsg | 0x80000000) >>> 0, 0);
  r.writeUInt32LE (p.length, 4);
  r.set (p, 8);
  r.set (body, 8 + p.length);
  return r;
}

export function
server_message (h: server_header, m: message, v: fields): Uint8Array
{
  return server_packet (h, codec.encode (m, v));
}

function
wake<value> (ws: ((v: value) => void)[], v: value): void
{
  const w = ws.shift ();

  if (w !== undefined)
    w (v);
}

function
make_socket (url: string, on: socket_events): cm_socket
{
  const sent: packet[]                   = [];
  const waiters: ((p: packet) => void)[] = [];
  let read                               = 0;

  const s: cm_socket = {
    url,
    sent,
    closed:  false,
    open:    (): void => {on.open ();},
    drop:    (): void =>
    {
      s.closed = true;
      on.close ();
    },
    deliver: (d): void => {on.message (d);},
    record:  (d): void =>
    {
      if (s.closed)
        return;

      const p = decode_packet (d);
      sent.push (p);
      wake (waiters, p);
    },
    next:    (): Promise<packet> =>
    {
      const p = sent[read];

      if (p !== undefined)
      {
        read++;
        return Promise.resolve (p);
      }

      return new Promise ((resolve) =>
      {
        waiters.push ((x) =>
        {
          read++;
          resolve (x);
        });
      });
    },
  };

  return s;
}

export interface timer
{
  readonly ms: number;
  readonly f:  () => void;
  stopped:     boolean;
}

export interface world
{
  readonly client:  steam_client;
  readonly sockets: cm_socket[];
  readonly files:   Map<string, Uint8Array>;
  readonly fetched: string[];
  readonly timers:  timer[];
  readonly tokens:  string[];
  readonly qr:      qr_event[];
  readonly closed:  Error[];
  readonly guards:  {readonly g: guard_prompt;
                     readonly wrong: boolean;
                     readonly answer: (code: string) => void}[];
  now_ms:           number;
  cdn:              Map<string, Uint8Array>;
  servers:          {readonly host: string; readonly https_support: string}[];
  cms:              readonly string[];

  socket (): Promise<cm_socket>;
  guard (): Promise<world["guards"][number]>;
}

export interface world_options
{
  readonly renew?:   boolean;
  readonly sleep?:   (ms: number, sig: AbortSignal) => Promise<void>;
}

function
json (v: unknown): Response
{
  return new Response (JSON.stringify (v), {status: 200});
}

export function
make_world (o: world_options = {}): world
{
  const sockets: cm_socket[]                       = [];
  const socket_waiters: ((s: cm_socket) => void)[] = [];
  const guard_waiters: ((g: world["guards"][number]) => void)[] = [];

  const w: world = {
    client:  new steam_client ({
      files: {
        read:  (n): Promise<Uint8Array | null> =>
          Promise.resolve (w.files.get (n) ?? null),
        write: (n, d): Promise<void> =>
        {
          w.files.set (n, Uint8Array.from (d));
          return Promise.resolve ();
        },
      },
      socket: (url, on): socket =>
      {
        const s = make_socket (url, on);
        sockets.push (s);

        wake (socket_waiters, s);

        return {
          send:  (d): void => {s.record (d);},
          close: (): void => {s.closed = true;},
        };
      },
      fetch: (url): Promise<Response> =>
      {
        w.fetched.push (url);

        if (url.includes ("GetCMListForConnect"))
        {
          return Promise.resolve (json ({response: {
            serverlist: w.cms.map ((e, i) => ({endpoint: e,
                                               type:     "websockets",
                                               realm:    "steamglobal",
                                               wtd_load: i})),
          }}));
        }

        if (url.includes ("GetServersForSteamPipe"))
        {
          return Promise.resolve (json ({response: {servers:
            w.servers.map ((s, i) => ({...s,
                                       type:          "SteamCache",
                                       weighted_load: i}))}}));
        }

        const b = w.cdn.get (url);

        return Promise.resolve (b === undefined
          ? new Response (null, {status: 404})
          : new Response (Uint8Array.from (b), {status: 200}));
      },
      clock: {
        now_ms: (): number => w.now_ms,
        every:  (ms, f): (() => void) =>
        {
          const t: timer = {ms, f, stopped: false};
          w.timers.push (t);
          return (): void => {t.stopped = true;};
        },
        sleep:  o.sleep ?? ((): Promise<void> => Promise.resolve ()),
      },
      random:  (): number => 0,
      host:    "soap-pc",
      os_type: -203,
      renew:   o.renew ?? false,
    }, handlers ()),
    sockets,
    files:   new Map (),
    fetched: [],
    timers:  [],
    tokens:  [],
    qr:      [],
    closed:  [],
    guards:  [],
    now_ms:  1_700_000_000_000,
    cdn:     new Map (),
    servers: [{host: "cache.example", https_support: "mandatory"}],
    cms:     ["cm1.example:443", "cm2.example:443", "cm3.example:443"],

    socket: (): Promise<cm_socket> =>
    {
      const s = sockets.find ((x) => !x.closed && !opened.has (x));

      if (s !== undefined)
      {
        opened.add (s);
        return Promise.resolve (s);
      }

      return new Promise ((resolve) =>
      {
        socket_waiters.push ((x) =>
        {
          opened.add (x);
          resolve (x);
        });
      });
    },

    guard: (): Promise<world["guards"][number]> =>
    {
      const g = w.guards[taken];

      if (g !== undefined)
      {
        taken++;
        return Promise.resolve (g);
      }

      return new Promise ((resolve) =>
      {
        guard_waiters.push ((x) =>
        {
          taken++;
          resolve (x);
        });
      });
    },
  };

  const opened = new Set<cm_socket> ();
  let taken    = 0;

  function
  handlers (): client_handlers
  {
    return {
      guard:  (g, wrong, answer): void =>
      {
        const x = {g, wrong, answer};
        w.guards.push (x);
        wake (guard_waiters, x);
      },
      token:  (t): void => {w.tokens.push (t);},
      qr:     (e): void => {w.qr.push (e);},
      closed: (e): void => {w.closed.push (e);},
    };
  }

  return w;
}

export function
make_token (sub: string, aud: readonly string[] = ["client", "web"]): string
{
  const part = (v: object): string =>
    Buffer.from (JSON.stringify (v)).toString ("base64url");

  return `${part ({typ: "JWT"})}.${part ({iss: "steam", sub, aud})}.sig`;
}

export function
decode_auth (p: packet, m: string): fields
{
  return auth.decode (m, p.body);
}

export function
answer_auth (s: cm_socket,
             p: packet,
             m: string,
             v: fields,
             eresult = 1): void
{
  s.deliver (server_packet ({emsg:       147,
                             job_target: p.header.job_source,
                             eresult},
                            eresult === 1 ? auth.encode (m, v)
                              : new Uint8Array ()));
}
