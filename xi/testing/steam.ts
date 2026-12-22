import {
  createHash,
} from "node:crypto";

import type {
  steam_client,
  steam_client_events,
  steam_client_options,
} from "../main/services/steam";

export interface test_steam
{
  readonly files:    number;
  readonly size:     number;
  readonly chunk:    number;
  readonly delay_ms: number;
}

const owned_depots: readonly number[] = [10182, 10183, 10184];

export function
parse_test_steam (s: string): test_steam
{
  const v: unknown = JSON.parse (s);

  if (typeof v !== "object" || v === null)
    throw new Error ("XI_TEST_STEAM is not an object");

  const field = (n: string): number =>
  {
    const x: unknown = Reflect.get (v, n);

    if (typeof x !== "number" || !Number.isSafeInteger (x) || x < 0)
      throw new Error (`XI_TEST_STEAM ${n} is not a count`);

    return x;
  };

  const r = {files:    field ("files"),
             size:     field ("size"),
             chunk:    field ("chunk"),
             delay_ms: field ("delay_ms")};

  if (r.chunk === 0)
    throw new Error ("XI_TEST_STEAM chunk is zero");

  return r;
}

export function
make_test_steam (t: test_steam): (o:  steam_client_options,
  on: steam_client_events) => steam_client
{
  const chunks = new Map<string, Uint8Array> ();
  const files  = new Map<number, unknown[]> ();

  for (const d of owned_depots)
  {
    const fs: unknown[] = [];

    for (let i = 0; i !== t.files; ++i)
    {
      const cs: unknown[] = [];

      for (let o = 0; o < t.size; o += t.chunk)
      {
        const b = Buffer.alloc (Math.min (t.chunk, t.size - o),
                                (d + i * 7 + o / t.chunk) % 251);
        const h = createHash ("sha1").update (b).digest ("hex");

        chunks.set (h, b);
        cs.push ({sha: h, offset: String (o), cb_original: b.length});
      }

      fs.push ({filename:   `test\\${String (d)}\\${String (i)}.bin`,
                size:       String (t.size),
                flags:      0,
                linktarget: null,
                chunks:     cs});
    }

    files.set (d, fs);
  }

  const later = async <value> (v: () => value): Promise<value> =>
  {
    await new Promise ((resolve) => {setTimeout (resolve, t.delay_ms);});
    return v ();
  };

  return (_o, on) => ({
    log_on: (d): void =>
    {
      if (d.kind === "qr")
      {
        setTimeout (() =>
        {
          on.qr ({kind: "challenge", url: "https://s.team/q/1/1"});
        }, 0);

        return;
      }

      setTimeout (() =>
      {
        on.logged_on (null);
        on.refresh_token ("test-token");
        on.ownership_cached ();
      }, 0);
    },

    log_off: (): void => {},

    owns_app:   (id) => id === 10190,
    owns_depot: (id) => owned_depots.includes (id),
    licenses:   () => [],

    manifest: (_app, depot, gid): Promise<unknown> =>
      later (() =>
      {
        const fs = files.get (depot);

        if (fs === undefined)
          throw new Error (`no depot ${String (depot)}`);

        return {depot_id: depot, gid_manifest: gid, files: fs};
      }),

    chunk: (_app, _depot, sha): Promise<Uint8Array> =>
      later (() =>
      {
        const b = chunks.get (sha);

        if (b === undefined)
          throw new Error (`no chunk ${sha}`);

        return b;
      }),
  });
}
