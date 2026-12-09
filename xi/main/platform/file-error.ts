// Return true if the error is a file system call's saying that the file
// doesn't exist.
//
export function
not_found (e: unknown): boolean
{
  return e instanceof Error && "code" in e && e.code === "ENOENT";
}
