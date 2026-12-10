// Escape a desktop entry key's string value, as the Desktop Entry
// Specification has it. A leading space needs its escape too, since the
// parser trims it otherwise.
//
export function
escape_value (s: string): string
{
  return s
    .replace (/\\/g, "\\\\")
    .replace (/\n/g, "\\n")
    .replace (/\t/g, "\\t")
    .replace (/\r/g, "\\r")
    .replace (/^ /, "\\s");
}

// Quote an argument for the Exec key. Inside the quotes, ", `, $ and \
// take a backslash, and a literal % is doubled. Note that the key's value
// is then escaped as a whole (see escape_value()), which doubles that
// backslash.
//
export function
quote_argument (s: string): string
{
  return `"${s.replace (/["`$\\]/g, "\\$&").replace (/%/g, "%%")}"`;
}
