import {
  promisify,
} from "node:util";

import {
  gunzip,
} from "node:zlib";

import {
  bytes,
  entry,
  long,
  make_codec,
  number,
  steam_error,
  text,
} from "steam-session";

import descriptor from "./protobufs.json";

import type {
  fields,
} from "steam-session";

export type message =
  | "CMsgProtoBufHeader"
  | "CMsgMulti"
  | "CMsgClientHeartBeat"
  | "CMsgClientHello"
  | "CMsgClientLogon"
  | "CMsgClientLogonResponse"
  | "CMsgClientLogOff"
  | "CMsgClientLoggedOff"
  | "CMsgClientLicenseList"
  | "CMsgClientPICSProductInfoRequest"
  | "CMsgClientPICSProductInfoResponse"
  | "CMsgClientGetDepotDecryptionKey"
  | "CMsgClientGetDepotDecryptionKeyResponse"
  | "CContentServerDirectory_GetManifestRequestCode_Request"
  | "CContentServerDirectory_GetManifestRequestCode_Response"
  | "ContentManifestPayload"
  | "ContentManifestMetadata";

export const codec = make_codec<message> (descriptor);

export const emsg = {
  multi:                          1,
  service_method:                 146,
  service_method_response:        147,
  service_method_call:            151,
  heartbeat:                      703,
  log_off:                        706,
  log_on_response:                751,
  logged_off:                     757,
  license_list:                   780,
  depot_key:                      5438,
  depot_key_response:             5439,
  log_on:                         5514,
  product_info:                   8903,
  product_info_response:          8904,
  service_method_call_non_authed: 9804,
  hello:                          9805,
} as const;

// Steam represents the absence of a job ID as an unsigned 64-bit value
// with all its bits set. Keep this in its decimal representation just
// as we do with the actual job IDs.
//
export const job_none = "18446744073709551615";

// Steam uses the high bit of the message ID to distinguish messages
// employing the protobuf representation of the header.
//
const proto_mask = 0x80000000;

export interface header
{
  readonly emsg:       number;
  readonly steam_id:   string;
  readonly session_id: number;
  readonly job_source: string;
  readonly job_target: string;
  readonly job_name:   string;
  readonly eresult:    number;
  readonly message:    string;
}

export interface packet
{
  readonly header: header;
  readonly body:   Uint8Array;
}

export interface outgoing
{
  readonly emsg:       number;
  readonly steam_id:   string;
  readonly session_id: number;
  readonly job_source: string;
  readonly job_target: string;
  readonly job_name:   string;
}

export function
job_present (id: string): boolean
{
  // There are two representations of an absent job ID that we have to
  // account for when examining a message header.
  //
  // Besides the value Steam explicitly uses for this purpose, we may
  // end up with a zero if the corresponding field was absent from the
  // protobuf header.
  //
  // As far as dispatching responses to our outstanding jobs is
  // concerned, both amount to the same thing. In particular, we never
  // allocate zero as one of our own job IDs.
  //
  return id !== "0" && id !== job_none;
}

export function
encode_packet (h: outgoing, body: Uint8Array): Uint8Array
{
  // A message sent over a CM connection consists of a header followed
  // by the actual message body. In the case of the protobuf messages
  // we are sending, the header is itself a protobuf message.
  //
  // There is a fair amount of information in this header that has
  // nothing to do with the particular operation described by the body.
  // For example, we may issue several entirely unrelated requests
  // using the same Steam session and have to associate their responses
  // with the respective callers.
  //
  // Keep this information in the header so that the body can remain
  // in whatever representation is appropriate for the message itself.
  //
  // Note that we only include the target job name for named service
  // calls. For most other messages the EMsg is sufficient for Steam
  // to establish what we intend it to do with the message.
  //
  const p = codec.encode ("CMsgProtoBufHeader", {
    steamid:          h.steam_id,
    client_sessionid: h.session_id,
    jobid_source:     h.job_source,
    jobid_target:     h.job_target,
    ...(h.job_name === "" ? {} : {target_job_name: h.job_name, realm: 1}),
  });

  // Since the encoded protobuf header can vary in size depending on
  // which fields happen to be present in it, we need some means of
  // telling the recipient where the header ends and the body begins.
  //
  // Steam does this by preceding the header with eight bytes, giving
  // us the following layout:
  //
  //   4 bytes   EMsg with the protobuf bit set
  //   4 bytes   Size of the encoded protobuf header
  //   n bytes   Encoded protobuf header
  //   m bytes   Message body
  //
  // Note that there is no size for the body here. By the time someone
  // comes to interpret this packet, they should already know how many
  // bytes belong to it (from the WebSocket message boundary or the
  // framing within a multi-message, for example).
  //
  const r = Buffer.alloc (8 + p.length + body.length);

  // The somewhat awkward bit manipulation here has to do with the way
  // JavaScript represents the operands and results of bitwise
  // operations.
  //
  // Setting the high bit would normally leave us with what JavaScript
  // interprets as a negative 32-bit integer. Convert it back to the
  // corresponding unsigned value before passing it to writeUInt32LE().
  //
  r.writeUInt32LE ((h.emsg | proto_mask) >>> 0, 0);
  r.writeUInt32LE (p.length, 4);
  r.set (p, 8);
  r.set (body, 8 + p.length);
  return r;
}

function
truncated (): steam_error
{
  return new steam_error ("truncated message");
}

export function
decode_packet (b: Uint8Array): packet
{
  // We may have received this packet directly from the connection or
  // it may be one of several packets contained in a multi-message.
  //
  // In the latter case in particular, b is likely to be a view into
  // a considerably larger buffer containing other packets immediately
  // before and after the one we are interested in.
  //
  // Make sure our reads (including the checks for how much data is
  // available) are relative to this particular packet.
  //
  const v = Buffer.from (b.buffer, b.byteOffset, b.byteLength);

  // Regardless of which header representation Steam is using, the
  // first four bytes should give us the message ID.
  //
  // We need to examine this value before we can say much about the
  // layout of the rest of the packet.
  //
  if (v.length < 4)
    throw truncated ();

  const raw = v.readUInt32LE (0);

  // The high bit tells us something about the representation of the
  // message and is not part of the EMsg itself as far as the rest of
  // the client is concerned.
  //
  // Retain the original value for determining how to read the header
  // and give the caller the message ID with this bit removed.
  //
  const e   = (raw & ~proto_mask) >>> 0;

  if ((raw & proto_mask) !== 0)
  {
    // For a protobuf message we have another four bytes immediately
    // following the message ID which tell us how much of the remaining
    // data belongs to the protobuf header.
    //
    // Note that the header size can legitimately be zero since a
    // protobuf message with no explicitly encoded fields occupies
    // no bytes.
    //
    if (v.length < 8)
      throw truncated ();

    const n = v.readUInt32LE (4);

    // Make sure we actually have the entire header before attempting
    // to decode it.
    //
    // Without this check subarray() could give us whatever portion of
    // the header happened to be present in the packet. Depending on
    // where the data was cut off, the protobuf decoder may have no
    // reason to consider such a message incomplete.
    //
    if (v.length < 8 + n)
      throw truncated ();

    const h = codec.decode ("CMsgProtoBufHeader", v.subarray (8, 8 + n));

    // There are a number of details about the Steam protobuf header
    // representation that the code dispatching the message has no
    // particular reason to concern itself with.
    //
    // For example, we want the SteamID and job IDs in a representation
    // that we can reliably compare and retain without losing any of
    // their bits. The decimal string representation is sufficient
    // for what we do with them.
    //
    // We leave the body untouched at this point. In particular, we
    // don't necessarily know which protobuf message is contained in
    // it merely from looking at its EMsg (service method responses
    // are a good example of this).
    //
    // Whoever is interested in the packet is in a much better position
    // to determine how its body should be interpreted.
    //
    return {
      header: {
        emsg:       e,
        steam_id:   long (h, "steamid"),
        session_id: number (h, "client_sessionid"),
        job_source: long (h, "jobid_source"),
        job_target: long (h, "jobid_target"),
        job_name:   text (h, "target_job_name"),
        eresult:    number (h, "eresult"),
        message:    text (h, "error_message"),
      },
      body: v.subarray (8 + n),
    };
  }

  // Steam has an older representation of the client message header
  // which we may still encounter despite sending only protobuf headers
  // ourselves.
  //
  // There is a little less work to do when interpreting this kind of
  // header since the fields we are interested in occupy fixed positions
  // in its 36-byte representation.
  //
  // The layout we expect here is as follows:
  //
  //    0   4 bytes   EMsg
  //    4   1 byte    Header size
  //    5   2 bytes   Header version
  //    7   8 bytes   Target job ID
  //   15   8 bytes   Source job ID
  //   23   1 byte    Header canary
  //   24   8 bytes   SteamID
  //   32   4 bytes   Session ID
  //
  // @@ We currently assume any message without the protobuf bit set
  //    has this particular representation. Steam has other legacy
  //    header layouts, so perhaps we should at least examine the
  //    header size, version, and canary before interpreting the rest.
  //
  if (v.length < 36)
    throw truncated ();

  // Give the caller much the same representation of the header as
  // we do for a protobuf message.
  //
  // Some of the information available in the protobuf header has no
  // counterpart in this representation. In particular, there is no
  // result code associated with the header itself. If the message
  // carries such information, we will presumably have to obtain it
  // from the body.
  //
  // For now supply success as the default result, since there is
  // nothing in the header indicating a failure.
  //
  return {
    header: {
      emsg:       e,
      steam_id:   v.readBigUInt64LE (24).toString (),
      session_id: v.readInt32LE (32),
      job_source: v.readBigUInt64LE (15).toString (),
      job_target: v.readBigUInt64LE (7).toString (),
      job_name:   "",
      eresult:    1,
      message:    "",
    },
    body: v.subarray (36),
  };
}

const gunzip_async = promisify (gunzip);

export async function
split_multi (body: Uint8Array): Promise<Uint8Array[]>
{
  // Steam may combine several messages into what it calls a
  // multi-message. From the point of view of the connection, this
  // is an ordinary Steam message whose body happens to contain
  // several other Steam messages.
  //
  // Among other things, this gives Steam the opportunity to compress
  // the messages together before sending them to us.
  //
  // We first have to decode the enclosing protobuf message to get at
  // the representation of these embedded messages.
  //
  const m = codec.decode ("CMsgMulti", body);
  const z = bytes (m, "message_body");

  // Steam indicates whether it has compressed the embedded messages
  // by supplying their original size in size_unzipped. If this value
  // is zero, the message body is already in the form we need.
  //
  // Note that decompressing a multi-message is part of receiving
  // Steam messages and could happen at much the same time as we are
  // making use of the client for other operations.
  //
  // Use the asynchronous zlib interface since we may find ourselves
  // having to decompress a fair amount of data before we can get at
  // the messages contained in it.
  //
  // @@ We are currently only using size_unzipped to determine whether
  //    decompression is necessary. Since Steam gives us the expected
  //    size, we could make use of it to verify the result and limit
  //    the amount of memory we are prepared to allocate decompressing
  //    a multi-message.
  //
  const p = number (m, "size_unzipped") > 0 ? await gunzip_async (z) : z;
  const v = Buffer.from (p.buffer, p.byteOffset, p.byteLength);

  const r: Uint8Array[] = [];

  // Once we have the data in its uncompressed form, the layout is
  // quite straightforward. Each embedded packet is preceded by a
  // four-byte value giving us the number of bytes it occupies.
  //
  // Note that this size includes the entire embedded packet, starting
  // with its EMsg. So the result of splitting the multi-message can
  // be passed to the same code that deals with packets obtained
  // directly from the connection.
  //
  for (let i = 0; i < v.length;)
  {
    // We may have some data left without necessarily having enough
    // of it to read the size of another packet.
    //
    if (i + 4 > v.length)
      throw truncated ();

    const n = v.readUInt32LE (i);

    // Having read the size, make sure there is actually that much
    // data after it. A discrepancy here means that we don't know
    // where the next packet begins, assuming there is another one
    // at all.
    //
    if (i + 4 + n > v.length)
      throw truncated ();

    // There is little reason to copy the individual packets since
    // the underlying buffer is going to remain available for as
    // long as any of these views are in use.
    //
    // The packet itself starts immediately after its size field.
    // Once we have taken a view of it, advance past both the size
    // field and the packet to the beginning of the next one.
    //
    r.push (v.subarray (i + 4, i + 4 + n));
    i += 4 + n;
  }

  return r;
}

export function
decode_body (m: message, p: packet): fields
{
  // The message framing has already been dealt with by decode_packet().
  // What remains is the encoded body whose type is known to the caller
  // from the context in which the packet was received.
  //
  return codec.decode (m, p.body);
}

export function
entries (o: fields, k: string): fields[]
{
  // A number of the messages we deal with contain repeated fields
  // consisting of other protobuf messages. For example, the license
  // list contains a number of individual license descriptions.
  //
  // We would like to treat these as a sequence of objects whose fields
  // we can examine in much the same way as those of the enclosing
  // message.
  //
  // Establish that we actually have such a sequence here and check
  // each of its entries before giving it to the caller.
  //
  // Note that the absence of the field is different from having an
  // empty sequence as far as this function is concerned. We expect
  // the codec to have supplied an empty array for an empty repeated
  // field.
  //
  const v = o[k];

  if (!Array.isArray (v))
    throw new steam_error (`malformed field '${k}'`);

  return v.map (entry);
}
