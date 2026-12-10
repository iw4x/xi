// Escape a string for use as the value of a desktop entry key.
//
export function
escape_value (s: string): string
{
  // Note that there are two levels of escaping to take into account
  // here (think of the value of the Exec key). What we are dealing with
  // here is the escaping done by the desktop entry file format itself,
  // which the parser will have undone before anything gets to interpret
  // the value of the key.
  //
  // We need to escape the backslashes before doing any of the other
  // replacements since the latter will introduce more backslashes.
  // Consider, for example, a path that happens to contain a backslash
  // followed by the letter n. We need to write \\n to the file so that
  // we get these two characters back when reading it. Had there been
  // an actual newline in the path, we would have written \n.
  //
  // There is a somewhat less obvious case of a value that starts with
  // a space. The parser may skip the spaces following the equals sign
  // before it starts reading the value. It should be sufficient to
  // escape the first space as \s since by the time the parser gets to
  // any of the remaining spaces it is already reading the value.
  //
  // @@ Do we need to do something similar at the other end of the
  //    value? In particular, do any of the desktop entry parsers in
  //    use trim trailing spaces before interpreting escape sequences?
  //
  return s
    .replace (/\\/g, "\\\\")
    .replace (/\n/g, "\\n")
    .replace (/\t/g, "\\t")
    .replace (/\r/g, "\\r")
    .replace (/^ /, "\\s");
}

// Quote a single argument for inclusion in the value of an Exec key.
// The resulting command line still needs to be escaped with
// escape_value() before it is written to the desktop entry file.
//
export function
quote_argument (s: string): string
{
  // The somewhat confusing aspect of the Exec key is that there are
  // two levels of escaping involved here. Once the desktop entry parser
  // has read the value of the key, the implementation has to interpret
  // that value as a command line and recover the individual arguments
  // with which the program is to be started.
  //
  // At this point we are concerned with what the latter step is going
  // to see. We quote every argument, including those that could have
  // been left unquoted. This way we don't need to determine whether a
  // particular argument requires quoting and the empty string naturally
  // becomes an empty argument ("").
  //
  // Within a quoted argument there are still a few characters which
  // have a special meaning to the command line parser. We prefix each
  // such character with a backslash so that it ends up in the argument
  // passed to the program.
  //
  // Note that if the original argument contains a backslash, we end up
  // with two backslashes here and four in the desktop entry file after
  // the caller has applied escape_value(). Each level of parsing will
  // undo its respective level of escaping, leaving the program with
  // the single backslash we started with.
  //
  // There is one other interpretation of the Exec value we need to
  // account for. The desktop environment can substitute information
  // into the command line by means of field codes (such as %f for a
  // file name). A percent sign in a path supplied to us is part of the
  // path, so we spell it as %% to prevent it from being interpreted as
  // the beginning of a field code.
  //
  // @@ The specification leaves the expansion of field codes inside
  //    quoted arguments undefined. It would be good to establish
  //    whether the implementations we care about consistently handle
  //    %% in this context.
  //
  return `"${s.replace (/["`$\\]/g, "\\$&").replace (/%/g, "%%")}"`;
}
