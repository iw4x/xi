import {
  correction,
  generate,
} from "lean-qr";

import {
  toSvgPath,
} from "lean-qr/extras/svg";

import {
  useMemo,
} from "react";

import {
  Spinner,
} from "./icons";

import {
  Alternative,
  Head,
  Page,
} from "./parts";

import type {
  ReactNode,
} from "react";

import type {
  send,
} from "./bridge";

import type {
  view_of,
} from "./onboarding";

import type {
  sign_in_failure,
} from "../shared/view";

interface props<k extends "signing_in_qr" | "qr_failed">
{
  readonly v:    view_of<k>;
  readonly send: send;
}

const lead = "Use the Steam account that has Modern Warfare 2.";

const code_label = "QR code for signing in to Steam";

function
Code ({url, label}: {readonly url:   string;
                     readonly label: string | null}): ReactNode
{
  // Note that we may render this component several times over the lifetime
  // of a single challenge. For example, once when we receive the challenge
  // from Steam and then again when we learn that the user has scanned it.
  // In the latter case the contents of the QR code remain the same.
  //
  // So keep the generated code around for as long as the URL stays the
  // same. If Steam issues another challenge, we will get a different URL
  // and regenerate the code.
  //
  const c = useMemo (() => generate (url, {minCorrectionLevel: correction.M}),
                     [url]);

  // There are two places where we render a QR code. The first is the actual
  // QR challenge received from Steam. The second is on the failure page
  // where we use a QR code as part of the appearance of the retry button.
  //
  // In the second case the code itself has no significance to the user and
  // the enclosing button already has an accessible name. So hide the code
  // from assistive technology by passing a null label.
  //
  // Note the two additional units on each side of the view box. The path
  // occupies the area from (0, 0) to (size, size), so extending the view box
  // in this manner leaves some space around the outside of the code.
  //
  // @@ Check that we get sufficient clear space around the code once it is
  //    placed inside the tile. In particular, this may be affected by how
  //    we end up styling the tile in the scanned and failed states.
  //
  return (
    <svg className="qr-code"
      {...(label === null
        ? {"aria-hidden": true}
        : {"role": "img", "aria-label": label})}
      viewBox={`-2 -2 ${String (c.size + 4)} ${String (c.size + 4)}`}
      shapeRendering="crispEdges">
      <path d={toSvgPath (c)} />
    </svg>
  );
}

function
Disc ({mark}: {readonly mark: "check" | "reload"}): ReactNode
{
  // Both marks are displayed over the QR code and use the same circular
  // background. Keep them in the same coordinate space so that replacing
  // one with the other doesn't require any changes to the surrounding
  // layout.
  //
  // Note that the check mark here means that the code has been scanned.
  // At this point we may still have some time to wait before the user
  // approves the sign-in on their phone.
  //
  // In either case the meaning of the mark is conveyed by something else
  // on the page (the approval instructions or the label of the retry
  // button). There is little sense in exposing the mark itself as another
  // image to assistive technology.
  //
  return (
    <svg className="qr-disc" viewBox="0 0 72 72" aria-hidden="true">
      <circle className="disc" cx="36" cy="36" r="34" />
      {mark === "check" && <path className="mark" d="M22 37l9 9 19-20" />}
      {mark === "reload" &&
        <g transform="translate(0 2)">
          <path className="mark" d="M48.2 31.6A13 13 0 1 1 36 23" />
          <path className="mark head" d="M35 15.5L45 23L35 30.5Z" />
        </g>}
    </svg>
  );
}

function
Password ({send}: {readonly send: send}): ReactNode
{
  // As far as navigation is concerned, getting out of QR authentication
  // and going back to authentication with a password is the same operation
  // as going back from this page.
  //
  // In particular, there may still be a QR authentication session in
  // progress at this point. We leave dealing with that to the onboarding
  // state machine which has to do it for the ordinary back operation
  // anyway.
  //
  return (
    <Alternative icon="person"
      label="Use account name and password"
      press={() => {send ({kind: "go_back"});}} />
  );
}

function
Steps (): ReactNode
{
  // The numbers are rendered separately from the instructions since we
  // want to be able to style them independently. From the point of view
  // of assistive technology this is still an ordered list, so there is no
  // need to include the explicitly rendered numbers in the accessible
  // text of each item.
  //
  return (
    <ol className="qr-steps">
      <li>
        <span aria-hidden="true">1</span>
        Open the Steam app on your phone.
      </li>
      <li>
        <span aria-hidden="true">2</span>
        <span>In Steam Guard, tap <b>Scan a QR code</b>.</span>
      </li>
      <li>
        <span aria-hidden="true">3</span>
        Point your phone at this code.
      </li>
    </ol>
  );
}

function
Approve (): ReactNode
{
  // The user has scanned the challenge and the application on their phone
  // should now be asking them to approve the sign-in. There is nothing
  // left for the user to do on our side at this point.
  //
  // Note that the transition to this state happens in response to a
  // notification from Steam, potentially with the keyboard focus still
  // somewhere else on the page. So make this a status region to allow
  // the change in instructions to be announced without moving the focus.
  //
  return (
    <div className="qr-text" role="status">
      <p className="qr-title">Tap <b>Approve</b> on your phone</p>
      <p>Didn't mean to? Tap <b>Deny</b> and nothing is signed in.</p>
    </div>
  );
}

export function
SignInQr ({v, send}: props<"signing_in_qr">): ReactNode
{
  // There are several points in the sign-in process at which we may end
  // up rendering this page.
  //
  // Initially we have asked the Steam client to start QR authentication
  // but haven't received the challenge yet. Once we get the challenge we
  // can display the QR code and wait for the user to scan it. We may get
  // another challenge in the meantime, in which case the contents of the
  // code will change without much else happening to the page.
  //
  // Having scanned the code, the user still has to approve the sign-in
  // on their phone. We keep this part of the process on the same page
  // since, from the user's perspective, they are continuing the operation
  // they started by scanning the code.
  //
  // Note that all this information comes from the view. In particular,
  // we don't try to determine whether a challenge is still current or
  // maintain a local indication of how far along we are in the sign-in
  // process.
  //
  const c = v.challenge;

  // There is no operation corresponding to pressing Next on this page.
  // Once the user approves the sign-in we should get another view from
  // the onboarding state machine and proceed from there.
  //
  // For now we leave the Next button in its usual place, albeit disabled.
  // This keeps the disposition of the controls on this page consistent
  // with the rest of the onboarding form.
  //
  return (
    <Page send={send}
      layout="form"
      width={560}
      back
      next={{form: "xi-qr", disabled: true}}
      bottom={<Password send={send} />}>
      <Head icon="qr"
        title={v.scanned
          ? "Approve in the Steam app"
          : "Sign in with the Steam app"}
        lead={v.scanned ? "Your phone scanned the code." : lead} />

      <div className="qr-card">
        <div className={v.scanned ? "qr-tile scanned" : "qr-tile"}>

          {/* Keep the same tile in place from the time we initiate the
              authentication until the user approves it. Initially there
              is nothing for us to encode so we occupy the tile with a
              spinner. Once we receive a challenge the QR code takes its
              place.

              Note that we retain the code after it has been scanned and
              indicate the change of state by placing a check mark over it.
              This means we don't have to keep a separate copy of the last
              challenge on the renderer side for this purpose. */}

          {c === null && <Spinner size="normal" />}
          {c !== null && <Code url={c} label={code_label} />}
          {v.scanned && <Disc mark="check" />}
        </div>

        {/* The instructions for scanning the code cease to be relevant as
            soon as we know the user has scanned it. From this point on
            we only need to explain what they should expect to see on
            their phone. */}

        {v.scanned ? <Approve /> : <Steps />}
      </div>
    </Page>
  );
}

function
failure_text (f: sign_in_failure): readonly [string, string]
{
  // The failure reason is primarily a description of what happened to the
  // authentication session as far as the rest of the installer is
  // concerned. Here we have to translate it into something useful to the
  // person sitting in front of the installer.
  //
  // In particular, the distinction between an expired challenge and a
  // declined sign-in is significant. In the former case the user may
  // simply have taken too long to get their phone out. In the latter case
  // someone has explicitly declined the sign-in, which could very well
  // have been intentional.
  //
  // We return the title together with the text since they describe the
  // same failure and it seems preferable to keep their wording together.
  //
  switch (f.reason)
  {
    case "expired":
      return ["Code expired",
              "The code ran out before your phone scanned it. " +
              "Refresh it to try again."];
    case "declined":
      return ["Sign-in denied",
              "The sign-in was denied in the Steam app. " +
              "Try again if that was a mistake."];
    case "network":
      return ["No connection",
              "Xi lost its connection to Steam. " +
              "Check your internet and try again."];
    case "attempts":
      return ["Too many attempts",
              "Steam is limiting sign-ins for now. Try again later."];

    // The failure type is common to both means of signing in. As a result
    // we can get a reason here which doesn't have a particularly useful
    // interpretation in the context of QR authentication (credentials,
    // for example).
    //
    // For such cases fall back to a generic sign-in failure.
    //
    // There is one case worth recovering some more information about,
    // though. We may have failed to classify the particular failure as a
    // network failure at the sign-in level but still know that the
    // underlying Steam failure was network-related. In this case there
    // seems little sense in telling the user that Steam didn't accept
    // their sign-in when we apparently couldn't communicate with Steam
    // in the first place.
    //
    case "credentials":
    case "other":
      return f.reason === "other" && f.failure.class === "network"
        ? ["No connection",
           "Xi lost its connection to Steam. " +
           "Check your internet and try again."]
        : ["Sign-in failed",
           "Steam didn't accept the sign-in. Try again in a moment."];
  }
}

export function
QrFailed ({v, send}: props<"qr_failed">): ReactNode
{
  const f             = v.failure;
  const [title, text] = failure_text (f);

  // From the onboarding state machine's perspective there is only one
  // operation here, namely trying QR authentication again.
  //
  // From the user's perspective, though, if the code has expired then
  // there hasn't necessarily been an unsuccessful attempt at signing in.
  // They may simply want another code to scan. So use the wording that
  // corresponds to what happened to their previous challenge.
  //
  const retry         = f.reason === "expired"
    ? "Refresh the code"
    : "Try again";

  // Keep much the same layout as on the sign-in page. In particular, we
  // would like the retry operation to be available at the location where
  // the user was previously looking at the QR code.
  //
  // Note that we still allow the user to go back to password authentication
  // from here. The reason they ended up on this page may well be that they
  // cannot complete the QR sign-in with their phone.
  //
  return (
    <Page send={send}
      layout="form"
      width={560}
      back
      next={{form: "xi-qr", disabled: true}}
      bottom={<Password send={send} />}>
      <Head icon="qr" title="Sign in with the Steam app" lead={lead} />

      <div className="qr-card">

        {/* There is no longer a current challenge for us to display.
            We still want the tile to resemble the one on the sign-in
            page, so generate a code from a fixed URL and place the retry
            mark over it.

            Note that pressing anywhere on the tile requests another
            authentication attempt. The actual initialization of the
            new session will happen on the other side of the bridge and
            we should get back to SignInQr() with the new view.

            @@ We are generating a machine-readable QR code here solely
               for its appearance. Perhaps we should use something which
               resembles a QR code but cannot be decoded by a scanner? */}

        <button type="button"
          className="qr-tile failed"
          aria-label={retry}
          title={retry}
          onClick={() => {send ({kind: "retry"});}}>
          <Code url="https://s.team/q/0/0" label={null} />
          <Disc mark="reload" />
        </button>

        <div className="qr-text" role="alert">
          <p className="qr-title">{title}</p>
          <p>
            {text}

            {/* For failures we know how to describe, the explanation
                above should be sufficient for the user to work out
                what to do next.

                In the remaining cases it is quite possible that the
                information we have displayed amounts to little more
                than saying that something has failed. So include the
                original error code in case the user ends up having
                to report the failure to us.

                Make the code selectable for this purpose. */}

            {f.reason === "other" &&
              <>
                {" "}
                <span className="code">
                  Error code <b className="selectable">{f.failure.code}</b>
                </span>
              </>}
          </p>
        </div>
      </div>
    </Page>
  );
}
