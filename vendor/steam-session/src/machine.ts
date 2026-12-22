import {
  createHash,
} from "node:crypto";

import {
  hostname,
} from "node:os";

function
sha1_hex (s: string): string
{
  // The machine ID representation below uses the hexadecimal form
  // of the hashes as string values within the KeyValues document.
  //
  // In particular, we need the forty characters making up the textual
  // representation of the digest.
  //
  return createHash ("sha1").update (s, "utf8").digest ("hex");
}

function
c_string (s: string): Buffer
{
  // The binary KeyValues representation uses zero-terminated strings
  // for both the names of entries and their string values.
  //
  // Note that encoding a string into a Buffer gives us just the bytes
  // making up the string. We have to supply the terminating zero
  // ourselves.
  //
  return Buffer.concat ([Buffer.from (s, "utf8"), Buffer.of (0)]);
}

export function
machine_id (account: string): Uint8Array
{
  // What Steam expects in the machine ID field is somewhat more involved
  // than an arbitrary sequence of bytes identifying the machine. It is a
  // binary KeyValues document containing three named string values under
  // an object called "MessageObject".
  //
  // We manufacture these values using the account name as their common
  // input. The idea here is to be able to reproduce the same machine ID
  // on subsequent invocations without having to generate some additional
  // piece of per-account information and keep it around indefinitely.
  //
  // Note that this is a synthetic identity. It is not derived from any
  // characteristic of the machine on which we happen to be running.
  // In particular, given the same account name, we would construct
  // the same machine ID on another machine.
  //
  // @@ Perhaps we should incorporate some installation-specific
  //    information into this. We would still want the resulting
  //    identity to remain stable across invocations.
  //
  // @@ The spelling of the account name affects the resulting hashes.
  //    Should we normalize it before deriving the identity?
  //
  const field = (k: string): Buffer =>
    // A KeyValues string entry consists of its type byte followed by
    // its zero-terminated name and value. We use the name of the entry
    // as part of the input to the hash so that the three entries have
    // distinct values despite being derived from the same account.
    //
    Buffer.concat ([Buffer.of (1),
                    c_string (k),
                    c_string (sha1_hex (`SteamUser Hash ${k} ${account}`))]);

  // There are two levels of objects in the representation we are
  // constructing here. There is the outermost, unnamed object and,
  // within it, the object named "MessageObject" containing the three
  // string entries.
  //
  // The first type byte (0) introduces the named object. Having
  // written all of its entries, we have to terminate both this object
  // and the one containing it, hence the two consecutive end markers
  // at the end.
  //
  // Since we only ever need to produce this particular KeyValues
  // document, it is straightforward enough to construct it directly.
  //
  return Buffer.concat ([Buffer.of (0),
                         c_string ("MessageObject"),
                         field ("BB3"),
                         field ("FF2"),
                         field ("3B3"),
                         Buffer.of (8, 8)]);
}

export function
friendly_name (host: string = hostname ()): string
{
  // The name we supply to Steam may end up being presented to the user
  // when they are asked to confirm an authentication attempt.
  //
  // We would like this name to remain the same across invocations on
  // the same host without having to use the actual hostname (which
  // may contain information about the machine that has little relevance
  // to Steam).
  //
  // We can get something suitable for this purpose by hashing the
  // hostname and deriving a desktop-style name from the result.
  //
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const h = createHash ("sha1").update (host).digest ();

  let r = "DESKTOP-";

  // Take the first seven bytes of the digest, mapping each of them
  // onto a letter of the alphabet.
  //
  // Note that we are not particularly interested in either preserving
  // the entire digest or obtaining a uniformly distributed sequence
  // of letters. The name is just a stable, recognizable label for
  // the device as far as the user is concerned.
  //
  // In particular, we do not depend on these names being unique.
  //
  for (const b of h.subarray (0, 7))
    r += letters.charAt (b % letters.length);

  return r;
}
