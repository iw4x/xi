import {
  secret,
} from "../../shared/secret";

import {
  try_parse_message,
} from "../../shared/message";

import type {
  intent,
} from "../../shared/intent";

import type {
  presentation,
} from "../../shared/message";

import type {
  logger,
} from "../core/contract";

import type {
  event,
  secured_intent,
} from "../core/event";

// The main process's end of the channel to the renderer.
//
// The idea here is to keep the particulars of communicating with the page
// out of the runtime. By the time the runtime gets an event from us, we
// have established that the message conforms to the protocol and have
// wrapped any secrets it may contain.
//
// Note that establishing that the message came from the page we intend
// to communicate with is the responsibility of the composition root.
// We only get involved once that has been established. This way nothing
// here needs to know about Electron or, for that matter, how the page
// came to be hosted.
//
export interface channel_deps
{
  // Pass an event to the runtime. From the channel's point of view, an
  // intent coming from the renderer is another source of events for the
  // machine.
  //
  readonly dispatch: (e: event) => void;

  // Send a presentation to the page. Note that at the time we have
  // something to send, the page may not have installed its listener yet.
  // See ready() below.
  //
  readonly send: (p: presentation) => void;

  readonly log: logger;
}

// Return the intent in the form in which we can pass it to the runtime.
//
// We have to receive secrets as ordinary strings across IPC. Once on this
// side of the channel, there is no reason for the rest of the application
// to handle them as such.
//
export function
secure (i: intent): secured_intent
{
  switch (i.kind)
  {
    // Keep the rest of the intent as it came from the decoder. In
    // particular, we still need the account name when reporting the
    // result of an attempt to sign in.
    //
    case "sign_in":
      return {...i, password: new secret (i.password)};

    // Treat the Steam Guard code much the same way as the password.
    // There will be a point at which we need its actual value (when
    // submitting it to Steam), but there is no reason for the code
    // that gets us there to have access to it as an ordinary string.
    //
    case "submit_code":
      return {...i, code: new secret (i.code)};

    // The remaining intents are already in a form suitable for use
    // by the runtime.
    //
    // Note that if we add another intent carrying a secret, its
    // secured counterpart needs to be reflected in secured_intent
    // so that we have to deal with it here.
    //
    default:
      return i;
  }
}

export class channel
{
  readonly #deps: channel_deps;

  // The most recent presentation produced by the runtime, if any.
  //
  // We need to keep it around since the lifetime of the page need not
  // coincide with that of the runtime. For example, by the time the
  // page is loaded and ready to receive something from us, the machine
  // could have already gone through several states. And if the page
  // gets reloaded, the machine will still be where we left it.
  //
  // Note that we only need the last presentation in either case. A
  // presentation describes what the page is supposed to show at a
  // particular point in time and can be rendered without having seen
  // any of the preceding presentations.
  //
  #last: presentation | null = null;

  constructor (deps: channel_deps)
  {
    this.#deps = deps;
  }

  // Receive a message from the page. The value is as it came across IPC
  // (see the note about the composition root above).
  //
  receive (v: unknown): void
  {
    // Before we can do anything with the message, we need to establish
    // that it is something we could have received from a properly
    // functioning renderer.
    //
    // Note that this only establishes that we have a well-formed
    // message. Whether the intent makes sense in the current state of
    // the machine is something that can only be established when the
    // machine gets around to processing the event.
    //
    const m = try_parse_message (v);

    if (m === null)
    {
      // There is little we can do with such a message. In particular,
      // we may not have enough of the message to associate it with
      // anything going on in the machine. So diagnose it at the debug
      // level and ignore it.
      //
      // Note that we deliberately don't include the offending value
      // in the diagnostics. It could, for example, be a sign-in
      // message with a misspelled field but with the password still
      // very much present.
      //
      // @@ If we find ourselves having to diagnose malformed messages
      //    in practice, perhaps the decoder should tell us which part
      //    of the message it couldn't make sense of. We would need to
      //    be careful about what makes it into that diagnostic.
      //
      this.#deps.log.debug ("invalid message");
      return;
    }

    // We now have an intent we can pass to the runtime, once we've
    // taken care of any secrets it may contain.
    //
    // Note that we pass along the generation supplied by the page.
    // The page could have sent the message in response to a
    // presentation that has since been superseded. The generation
    // allows the machine to establish which presentation the intent
    // pertains to when it processes the event.
    //
    // We could conceivably check the generation against the last
    // presentation here, but the machine may have moved on by the
    // time the event gets processed anyway. So we leave the check
    // to the machine, where the state against which the intent is
    // to be interpreted is available.
    //
    this.#deps.dispatch ({kind:       "intent",
                          generation: m.generation,
                          intent:     secure (m.intent)});
  }

  // The page has installed its listener and is ready to receive a
  // presentation from us.
  //
  ready (): void
  {
    // If the runtime has already produced a presentation, send it
    // again. Consider, for example, what happens if the page gets
    // reloaded after we've entered the ready state of the machine.
    // There may be nothing happening in the machine at this point
    // that would cause it to produce another presentation.
    //
    // Note that we send the presentation as it was originally
    // produced, including its generation. Reloading the page has
    // no bearing on which state the machine is in.
    //
    // If there is no presentation yet, there is nothing for us to
    // do here. The page will get it through publish() once the
    // runtime produces one.
    //
    if (this.#last !== null)
      this.#deps.send (this.#last);
  }

  // Publish a presentation produced by the runtime.
  //
  publish (p: presentation): void
  {
    // Save the presentation before attempting to send it. We want
    // #last to reflect what the runtime has most recently presented
    // regardless of whether the page was in a position to receive it.
    //
    // Note that we don't keep track of whether the page has called
    // ready(). Doing so would require us to account for the page
    // going away and coming back (for example, on reload). Instead,
    // we rely on the page asking for the current presentation once
    // it has installed its listener. See ready() above.
    //
    this.#last = p;

    // There is a possibility that the page will receive this
    // presentation here and then receive it again in response to
    // ready(). This is fine since both presentations describe the
    // same state of the machine and have the same generation.
    //
    // @@ This assumes that applying the same presentation twice has
    //    no undesirable side effects in the renderer. We should keep
    //    this in mind if presenting a view ever involves more than
    //    rendering it.
    //
    this.#deps.send (p);
  }
}
