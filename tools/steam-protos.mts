import {
  mkdirSync,
  writeFileSync,
} from "node:fs";

import {
  isAbsolute,
  join,
  resolve,
} from "node:path";

import protobuf from "protobufjs";

interface library
{
  readonly directory: string;
  readonly protos:    readonly string[];
  readonly messages:  readonly string[];
}

const libraries: readonly library[] = [
  {
    directory: "vendor/steam-session",
    protos:    ["steammessages_auth.steamclient.proto"],
    messages:  [
      "CAuthentication_GetPasswordRSAPublicKey_Request",
      "CAuthentication_GetPasswordRSAPublicKey_Response",
      "CAuthentication_BeginAuthSessionViaCredentials_Request",
      "CAuthentication_BeginAuthSessionViaCredentials_Response",
      "CAuthentication_BeginAuthSessionViaQR_Request",
      "CAuthentication_BeginAuthSessionViaQR_Response",
      "CAuthentication_UpdateAuthSessionWithSteamGuardCode_Request",
      "CAuthentication_UpdateAuthSessionWithSteamGuardCode_Response",
      "CAuthentication_PollAuthSessionStatus_Request",
      "CAuthentication_PollAuthSessionStatus_Response",
      "CAuthentication_AccessToken_GenerateForApp_Request",
      "CAuthentication_AccessToken_GenerateForApp_Response",
    ],
  },
  {
    directory: "vendor/steam-user",
    protos:    [
      "steammessages_base.proto",
      "steammessages_clientserver_login.proto",
      "steammessages_clientserver.proto",
      "steammessages_clientserver_2.proto",
      "steammessages_clientserver_appinfo.proto",
      "steammessages_contentsystem.steamclient.proto",
      "content_manifest.proto",
    ],
    messages:  [
      "CMsgProtoBufHeader",
      "CMsgMulti",
      "CMsgClientHeartBeat",
      "CMsgClientHello",
      "CMsgClientLogon",
      "CMsgClientLogonResponse",
      "CMsgClientLogOff",
      "CMsgClientLoggedOff",
      "CMsgClientLicenseList",
      "CMsgClientPICSProductInfoRequest",
      "CMsgClientPICSProductInfoResponse",
      "CMsgClientGetDepotDecryptionKey",
      "CMsgClientGetDepotDecryptionKeyResponse",
      "CContentServerDirectory_GetManifestRequestCode_Request",
      "CContentServerDirectory_GetManifestRequestCode_Response",
      "ContentManifestPayload",
      "ContentManifestMetadata",
    ],
  },
];

const kept_options: readonly string[] = ["packed", "default"];

function
top (o: protobuf.ReflectionObject): protobuf.ReflectionObject
{
  let r = o;

  while (r.parent !== null && !(r.parent instanceof protobuf.Root))
    r = r.parent;

  return r;
}

function
collect (o: protobuf.ReflectionObject,
         r: Set<protobuf.ReflectionObject>): void
{
  const t = top (o);

  if (r.has (t))
    return;

  r.add (t);

  const visit = (x: protobuf.ReflectionObject): void =>
  {
    if (x instanceof protobuf.Type)
    {
      for (const f of x.fieldsArray)
      {
        f.resolve ();

        if (f.resolvedType !== null)
          collect (f.resolvedType, r);
      }

      for (const n of x.nestedArray)
        visit (n);
    }
  };

  visit (t);
}

function
strip (v: unknown): unknown
{
  if (Array.isArray (v))
    return v.map (strip);

  if (typeof v !== "object" || v === null)
    return v;

  const r: Record<string, unknown> = {};

  const entries: [string, unknown][] = Object.entries (v);

  for (const [k, x] of entries)
  {
    if (k === "comment")
      continue;

    if (k === "options" && typeof x === "object" && x !== null)
    {
      const o: Record<string, unknown> = {};

      const options: [string, unknown][] = Object.entries (x);

      for (const [ok, ov] of options)
      {
        if (kept_options.includes (ok) &&
            (typeof ov !== "number" ||
             Math.abs (ov) <= Number.MAX_SAFE_INTEGER))
          o[ok] = ov;
      }

      if (Object.keys (o).length !== 0)
        r[k] = o;

      continue;
    }

    r[k] = strip (x);
  }

  return r;
}

function
generate (l: library): void
{
  const d = resolve (l.directory, "protobufs");

  const root = new protobuf.Root ();
  root.resolvePath = (_origin, target): string =>
    isAbsolute (target) ? target : join (d, target);
  root.loadSync (l.protos.map ((p) => join (d, p)), {keepCase: true});
  root.resolveAll ();

  const kept = new Set<protobuf.ReflectionObject> ();

  for (const m of l.messages)
    collect (root.lookupType (m), kept);

  const nested: Record<string, unknown> = {};

  for (const o of [...kept].toSorted ((x, y) => x.name < y.name ? -1 : 1))
    nested[o.name] = strip (o.toJSON ());

  mkdirSync (join (l.directory, "src"), {recursive: true});
  writeFileSync (join (l.directory, "src", "protobufs.json"),
                 JSON.stringify ({nested}, null, 2) + "\n");
}

for (const l of libraries)
  generate (l);
