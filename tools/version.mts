// Return true if the specified version is syntactically a SemVer 2
// version (the version scheme used by vpk).
//
export function
semantic_version (v: string): boolean
{
  // This is essentially the regular expression from semver.org, which
  // we construct from the individual parts of the version so that it is
  // a little easier to see which rules apply to which part.
  //
  // A numeric identifier can be zero but, if it consists of more than
  // one digit, then the first digit must be non-zero. This is what we
  // use for each of the three components of the version proper (and
  // for the numeric identifiers in the pre-release part, see below).
  //
  const n = "(?:0|[1-9]\\d*)";

  // Things are a little less straightforward for a pre-release
  // identifier. If it consists entirely of digits, then the same
  // restriction on leading zeros applies. If there is at least one
  // letter or hyphen in the identifier, then leading zeros are fine
  // (for example, 01 is invalid but 01a is valid).
  //
  // So for the second case we match any digits that may precede the
  // first non-digit character, require such a character to be present,
  // and then permit any number of the characters that can appear in
  // an identifier.
  //
  const id = `(?:${n}|\\d*[a-zA-Z-][0-9a-zA-Z-]*)`;

  // For an identifier in the build metadata part there is no such
  // distinction. In particular, something like +001 is perfectly
  // valid (the build metadata does not participate in determining
  // the precedence of a version).
  //
  const b = "[0-9a-zA-Z-]+";

  // Assemble the complete expression. Note that both the pre-release
  // and the build metadata parts are optional but, if the corresponding
  // separator is present, there must be at least one identifier following
  // it. The same applies to each dot within either of these parts.
  //
  // Note that all we are establishing here is that the string conforms
  // to the SemVer grammar. Whether vpk can actually make a release with
  // this version is something we leave to vpk itself.
  //
  return new RegExp (`^${n}\\.${n}\\.${n}` +
                     `(?:-${id}(?:\\.${id})*)?` +
                     `(?:\\+${b}(?:\\.${b})*)?$`).test (v);
}
