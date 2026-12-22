import {
  make_codec,
} from "./codec";

import {
  check_eresult,
} from "./error";

import descriptor from "./protobufs.json";

import type {
  fields,
} from "./fields";

import type {
  transport,
} from "./transport";

type method =
  | "GetPasswordRSAPublicKey"
  | "BeginAuthSessionViaCredentials"
  | "BeginAuthSessionViaQR"
  | "UpdateAuthSessionWithSteamGuardCode"
  | "PollAuthSessionStatus"
  | "AccessToken_GenerateForApp";

// Conveniently, the names of the protobuf messages associated with these
// methods follow the same naming convention. So given the method we
// intend to call, we can derive the names of both the request and the
// response messages without having to specify them separately at each
// call site.
//
type message =
  | `CAuthentication_${method}_Request`
  | `CAuthentication_${method}_Response`;

const codec = make_codec<message> (descriptor);

// Somewhat inconveniently, the name by which a method is known to the
// service isn't necessarily the one used in naming its protobuf messages.
//
// For example, the request and response messages for generating an
// access token for an app contain "AccessToken_GenerateForApp" in their
// names, whereas the method itself is called "GenerateAccessTokenForApp".
//
// We use the former as the method identity within this implementation
// since it allows us to derive the protobuf message names as above.
// Account for the discrepancy when constructing the name of the method
// we are actually going to invoke on the Steam side.
//
const names: Readonly<Record<method, string>> = {
  GetPasswordRSAPublicKey:             "GetPasswordRSAPublicKey",
  BeginAuthSessionViaCredentials:      "BeginAuthSessionViaCredentials",
  BeginAuthSessionViaQR:               "BeginAuthSessionViaQR",
  UpdateAuthSessionWithSteamGuardCode: "UpdateAuthSessionWithSteamGuardCode",
  PollAuthSessionStatus:               "PollAuthSessionStatus",
  AccessToken_GenerateForApp:          "GenerateAccessTokenForApp",
};

export async function
call (t: transport,
      m: method,
      v: fields,
      sig: AbortSignal): Promise<fields>
{
  // As far as the transport is concerned, there is a service method we
  // would like it to invoke and a sequence of bytes to supply as the
  // arguments to that method.
  //
  // We know which protobuf message represents these arguments here, so
  // there is no reason for the transport implementation to know anything
  // about the authentication service's protobuf definitions.
  //
  // Note that the name passed to the transport includes the service name
  // and the version of the particular method. All the authentication
  // methods we currently make use of are version 1.
  //
  const body = codec.encode (`CAuthentication_${m}_Request`, v);
  const r    = await t.call ({method: `Authentication.${names[m]}#1`, body},
                             sig);

  // The fact that the transport managed to obtain a response from Steam
  // does not necessarily mean that Steam has actually done what we
  // asked of it.
  //
  // In particular, if the service refused the request, there may be
  // nothing in the response body corresponding to the protobuf message
  // we would normally expect to receive.
  //
  // Establish the outcome of the service call before attempting to
  // interpret its result. This way, if Steam has supplied some indication
  // of why the request failed, we won't obscure it with an error from
  // trying to decode an inappropriate response body.
  //
  check_eresult (r.eresult, r.message);

  // At this point we know which method succeeded and, consequently,
  // which protobuf message to use when interpreting its response.
  //
  return codec.decode (`CAuthentication_${m}_Response`, r.body);
}
