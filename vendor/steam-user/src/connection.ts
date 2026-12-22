import {
  abort_reason,
  steam_error,
} from "steam-session";

import {
  decode_packet,
  emsg,
  encode_packet,
  split_multi,
} from "./message";

import type {
  outgoing,
  packet,
} from "./message";

export interface socket_events
{
  readonly open:    () => void;
  readonly message: (data: Uint8Array) => void;
  readonly close:   () => void;
}

export interface socket
{
  send (data: Uint8Array): void;
  close (): void;
}

export type socket_factory = (url: string, on: socket_events) => socket;

export function
web_socket (url: string, on: socket_events): socket
{
  const w = new WebSocket (url);

  // We are going to interpret everything coming from Steam as a sequence
  // of bytes. By default, the WebSocket implementation may give us binary
  // messages in the form of Blobs which we would then have to read before
  // we could get at the actual message.
  //
  // Ask for ArrayBuffers so that we can start examining the contents of
  // a message as soon as it is delivered to us.
  //
  w.binaryType = "arraybuffer";

  w.addEventListener ("open", () => {on.open ();});
  w.addEventListener ("close", () => {on.close ();});

  // Note that there is no provision in the Steam protocol we deal with
  // for exchanging WebSocket text messages. If we happen to receive one,
  // there is currently nothing we could reasonably do with it.
  //
  // @@ Perhaps receiving anything other than a binary message should be
  //    treated as a protocol error.
  //
  w.addEventListener ("message", (e) =>
  {
    if (e.data instanceof ArrayBuffer)
      on.message (new Uint8Array (e.data));
  });

  // Keep the particulars of the WebSocket implementation out of the
  // connection code. As far as the latter is concerned, there is something
  // to which it can give an encoded packet and from which it will
  // eventually receive more packets.
  //
  // Note that the array passed to send() may be backed by an ArrayBuffer
  // of a type that the WebSocket interface does not accept. Construct
  // an ordinary Uint8Array containing just the bytes we intend to send.
  //
  // @@ We appear to be making a copy of every outgoing packet here.
  //    Check if we can get away without the copy in the common case.
  //
  return {
    send:  (d): void => {w.send (Uint8Array.from (d));},
    close: (): void => {w.close ();},
  };
}

export interface connection_events
{
  readonly packet: (p: packet) => void;
  readonly close:  (e: steam_error) => void;
}

export function
closed_error (): steam_error
{
  return new steam_error ("connection to Steam closed", 3);
}

export class connection
{
  readonly #socket: socket;
  readonly #on:     connection_events;
  #chain:           Promise<void> = Promise.resolve ();
  #open                           = true;

  constructor (s: socket, on: connection_events)
  {
    this.#socket = s;
    this.#on     = on;
  }

  static open (f: socket_factory,
               url: string,
               on: connection_events,
               sig: AbortSignal): Promise<connection>
  {
    // There is a period of time between constructing the underlying
    // socket and having a connection over which we can actually exchange
    // messages with Steam.
    //
    // We only construct the connection object once the socket tells us
    // that it has been opened. Until then, all we have is an attempt at
    // establishing a connection which may fail independently of anything
    // having to do with the Steam protocol.
    //
    sig.throwIfAborted ();

    return new Promise ((resolve, reject) =>
    {
      let c: connection | null = null;

      // The caller may lose interest in establishing the connection
      // before the socket has managed to open (for example, if we are
      // attempting to connect to a CM that isn't responding).
      //
      // In this case there is no connection object to dispose of yet,
      // so close the underlying socket ourselves.
      //
      const abort = (): void =>
      {
        s.close ();
        reject (abort_reason (sig));
      };

      // Note that the event handlers refer to the socket returned by
      // the factory. We expect the factory to have returned by the time
      // any of these handlers are called, as is the case with WebSocket.
      //
      // This is something to keep in mind if we ever use a different
      // implementation of the socket interface (in particular, one used
      // for testing).
      //
      const s = f (url, {
        open: (): void =>
        {
          // From this point on the socket belongs to the connection we
          // are about to return to the caller.
          //
          // The signal passed to open() was only concerned with getting
          // the connection established. Its subsequent lifetime is going
          // to be governed by whatever use the caller makes of it.
          //
          // So remove the abort handler before handing the connection
          // over to the caller.
          //
          sig.removeEventListener ("abort", abort);
          c      = new connection (s, on);
          resolve (c);
        },
        message: (d): void =>
        {
          // Normally we shouldn't get anything from the socket before
          // the open notification, at which point we will already have
          // constructed the connection.
          //
          // In particular, we don't have anywhere to deliver a packet
          // until there is a connection object to take care of it.
          //
          if (c !== null)
            c.#receive (d);
        },
        close: (): void =>
        {
          sig.removeEventListener ("abort", abort);

          // There are two somewhat different things that a close
          // notification from the socket can mean here.
          //
          // If we haven't constructed the connection yet, it means that
          // the attempt to establish it has failed. In this case there
          // is still someone waiting for the result of open() to whom
          // we can communicate the failure.
          //
          // Otherwise we have already given the connection to the
          // caller. The failure now pertains to that connection and has
          // to be reported through its event handler.
          //
          if (c === null)
            reject (closed_error ());
          else
            c.#end (closed_error ());
        },
      });

      // Note that with the WebSocket implementation above, closing the
      // socket in the abort handler will eventually result in a close
      // notification. By the time we receive it, we will have already
      // rejected the promise with the reason for the abort.
      //
      // @@ A socket implementation that calls the close handler directly
      //    from close() could cause us to report a closed connection
      //    instead of the actual abort reason.
      //
      sig.addEventListener ("abort", abort, {once: true});
    });
  }

  get open (): boolean
  {
    return this.#open;
  }

  send (h: outgoing, body: Uint8Array): void
  {
    // The caller may still have some work scheduled from the time when
    // the connection was usable (sending a heartbeat, for example).
    // There is little sense in attempting to send such a message once
    // we know the connection has been closed.
    //
    if (this.#open)
      this.#socket.send (encode_packet (h, body));
  }

  close (): void
  {
    // We can get here from several places, some of which may themselves
    // have been reached as a consequence of the underlying socket being
    // closed.
    //
    // In particular, closing the socket can result in another notification
    // that it has been closed. Mark the connection as closed before doing
    // anything that could cause us to come back here.
    //
    if (!this.#open)
      return;

    this.#open = false;
    this.#socket.close ();
  }

  #receive (d: Uint8Array): void
  {
    // There is a somewhat subtle issue with delivering the packets in
    // the order in which we receive them from the socket.
    //
    // The socket itself gives us messages in order. Delivering a message
    // to the caller may, though, involve unpacking several embedded Steam
    // packets and, in some cases, asynchronously decompressing them first.
    //
    // Suppose we receive a multi-message followed by an ordinary message.
    // If we were to start processing the second message as soon as the
    // socket gives it to us, we could end up delivering it to the caller
    // before we have even finished decompressing the contents of the
    // first one.
    //
    // This would be somewhat unfortunate since some of these messages
    // establish state which the interpretation of subsequent messages
    // depends on.
    //
    // So what we do here is append the processing of each incoming
    // message to the operation processing the previous one. This way we
    // can yield during decompression without giving a subsequent message
    // a chance to overtake us.
    //
    this.#chain = this.#chain.then (async () =>
    {
      // Note that we may have accumulated a few messages by the time
      // the connection is closed. Someone may even be in the process
      // of decomposing a multi-message further up the chain.
      //
      // Check the state of the connection when we actually get around
      // to processing this particular message.
      //
      if (this.#open)
        await this.#deliver (d);
    }).catch ((e: unknown) =>
    {
      // We could fail either in interpreting the packet itself or in
      // the process of unpacking its contents.
      //
      // In either case we are potentially missing some of the messages
      // Steam intended us to process before the ones that follow. We
      // would have a hard time establishing whether the session state
      // remained usable if we simply skipped the offending message and
      // carried on.
      //
      // For now treat this as the end of the connection.
      //
      // @@ Note that an exception from the caller's packet handler will
      //    end up here as well. Perhaps we should distinguish failures
      //    parsing the wire representation from failures processing an
      //    otherwise valid packet.
      //
      this.#end (e instanceof steam_error
        ? e
        : new steam_error ("malformed message from Steam"));
    });
  }

  async #deliver (d: Uint8Array): Promise<void>
  {
    // Steam makes a distinction between an ordinary message and what it
    // calls a multi-message. The latter is essentially a container for
    // several encoded Steam packets, potentially compressed together.
    //
    // As far as the recipient of these packets is concerned, there is
    // little significance to the fact that Steam happened to put them
    // into the same container. We would like the recipient to see much
    // the same sequence of packets as if Steam had sent each of them
    // individually.
    //
    const p = decode_packet (d);

    if (p.header.emsg !== emsg.multi)
    {
      this.#on.packet (p);
      return;
    }

    // Unpack the embedded messages and process them individually.
    //
    // Note that what we get out of split_multi() are themselves complete
    // encoded Steam packets. In particular, we could find another
    // multi-message among them, so go through the same interpretation
    // recursively.
    //
    // We have to finish delivering everything contained in one such
    // packet before proceeding to the next one, for the same reason we
    // serialize delivery of the outer messages in #receive().
    //
    for (const s of await split_multi (p.body))
    {
      // There are a couple of places where the connection could have
      // been closed by the time we get here. For example, the caller
      // could have closed it during the decompression, or one of the
      // preceding packets could have caused Steam to be logged off.
      //
      // In either case whatever is left in the multi-message belongs to
      // a connection that we have no further use for.
      //
      if (!this.#open)
        return;

      await this.#deliver (s);
    }
  }

  #end (e: steam_error): void
  {
    // There is a distinction between the caller deciding to close the
    // connection and the connection deciding that it can no longer be
    // used.
    //
    // In the former case the caller already knows about the closure and
    // will presumably have made whatever arrangements were necessary for
    // the work outstanding on the connection.
    //
    // Here we are dealing with the latter. We have to close the connection
    // ourselves and tell the caller what happened so it can deal with
    // whatever it was doing at the time.
    //
    // Note that if the connection has already been closed, we have either
    // already reported its failure or the caller closed it deliberately.
    // There is nothing further to report in either case.
    //
    if (!this.#open)
      return;

    this.close ();
    this.#on.close (e);
  }
}
