// Return true if a file system call failed on account of a path that
// does not exist.
//
export function
not_found (e: unknown): boolean
{
  // Note that we can get here with pretty much anything that was thrown.
  // What we are looking for is a Node error with the ENOENT code, which
  // is the one case where the caller can proceed on the assumption that
  // the path in question does not exist.
  //
  // An ENOENT error can refer to a missing directory component of the
  // path, not necessarily the file at the end of it. For our purposes
  // the distinction does not matter: either way, there is nothing at
  // the requested path.
  //
  return e instanceof Error && "code" in e && e.code === "ENOENT";
}
