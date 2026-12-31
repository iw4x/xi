import {
  execFile,
} from "node:child_process";

export interface flatpak_result
{
  readonly status: number;
  readonly stdout: string;
}

export interface flatpak_io
{
  readonly run: (args: readonly string[]) => Promise<flatpak_result>;
}

export type flatpak_change = "changed" | "unchanged" | "failed";

export interface flatpak_access
{
  grant (dirs: readonly string[]): Promise<flatpak_change>;
  revoke (dirs: readonly string[]): Promise<flatpak_change>;
}

const steam = "com.valvesoftware.Steam";

const timeout_ms = 30_000;

export function
parse_filesystems (overrides: string): string[]
{
  // The override is printed in much the same form as a Flatpak metadata
  // file. The part we are interested in is the filesystems key in the
  // Context section, which contains a semicolon-separated list of filesystem
  // specifications.
  //
  // For our purposes there is little point in parsing the rest of the
  // file. Keep track of which section we are in and stop as soon as we
  // have found the corresponding key.
  //
  let context = false;

  for (const l of overrides.split (/\r?\n/))
  {
    const t = l.trim ();

    // Note that we may encounter another section before finding the
    // filesystems key (the user may have overridden some other aspect of
    // the application without having granted it any filesystem access).
    //
    if (t.startsWith ("["))
    {
      context = t === "[Context]";
      continue;
    }

    if (!context || !t.startsWith ("filesystems="))
      continue;

    // There are a couple of peculiarities in the way Flatpak represents
    // these entries. The list can have a trailing semicolon and an entry
    // prefixed with '!' represents an explicit denial of access. Neither
    // is of interest to us here.
    //
    // A filesystem specification may have an access mode appended to it
    // (for example, /path/to/directory:ro). Strip it for the purposes of
    // matching the directory against the ones supplied by our caller.
    //
    // @@ Is treating an existing read-only grant as sufficient going to
    //    be a problem if Steam ends up needing to write to the directory?
    //    For now we leave the mode selected by the user alone.
    //
    return t.slice ("filesystems=".length)
      .split (";")
      .filter ((v) => v !== "" && !v.startsWith ("!"))
      .map ((v) => v.replace (/:(?:ro|rw|create)$/, ""));
  }

  // It is quite normal for there to be no filesystems key (or, for that
  // matter, no Context section at all). As far as the caller is concerned,
  // this is equivalent to an empty list.
  //
  return [];
}

export function
make_flatpak_access (io: flatpak_io = node_flatpak_io): flatpak_access
{
  // Obtain the filesystem grants currently recorded in the user's override
  // for Steam. We do this afresh for each operation since the user could
  // have changed the override since we last looked at it (using Flatseal,
  // for example).
  //
  // Note that this gives us the contents of this particular override. Steam
  // may have access to other directories by virtue of its application
  // permissions or an override specified elsewhere. We don't attempt to
  // work out the effective permissions of the sandbox here.
  //
  const granted = async (): Promise<string[] | null> =>
  {
    const r = await io.run (["override", "--user", "--show", steam]);

    // We need to distinguish the case where there are no filesystem grants
    // from the case where we were unable to find out what they are. In the
    // latter case we have no basis on which to decide what to change and
    // so let the caller bail out.
    //
    return r.status === 0 ? parse_filesystems (r.stdout) : null;
  };

  const change = async (option: string,
                        dirs: readonly string[]): Promise<flatpak_change> =>
  {
    // By the time we get here the caller has worked out which directories
    // need changing. If there are none left, there is no reason to invoke
    // Flatpak (in particular, we don't want to report that we have changed
    // something in this case).
    //
    if (dirs.length === 0)
      return "unchanged";

    // Flatpak accepts multiple filesystem options in the same invocation,
    // so we can make the entire requested change with a single command.
    // Leave any other entries in the override to Flatpak to deal with.
    //
    // We use the per-user override since this concerns the Steam instance
    // run by the user installing the game. There should be no need to
    // involve the system administrator here or to change the permissions
    // of Steam for other users on the machine.
    //
    const r = await io.run (["override",
                             "--user",
                             ...dirs.map ((d) => `${option}=${d}`),
                             steam]);

    // For now we take a successful exit from Flatpak to mean that the
    // requested change has been made. Note that the change is to the
    // persistent override and any Steam instance that is already running
    // may have to be restarted for it to see the new permissions.
    //
    return r.status === 0 ? "changed" : "failed";
  };

  return {
    grant: async (dirs): Promise<flatpak_change> =>
    {
      const g = await granted ();

      // The user may have granted Steam access to one or more of these
      // directories themselves. Leave such entries alone and only ask
      // Flatpak to add the ones for which we found no existing grant.
      //
      // Note that the comparison here is between filesystem specifications
      // as returned by Flatpak. For example, if Steam has been granted
      // access to a parent directory, we may still end up granting access
      // to one of its subdirectories. This is probably harmless for our
      // purposes and saves us from having to interpret all the special
      // filesystem specifications understood by Flatpak.
      //
      return g === null
        ? "failed"
        : await change ("--filesystem", dirs.filter ((d) => !g.includes (d)));
    },

    revoke: async (dirs): Promise<flatpak_change> =>
    {
      const g = await granted ();

      // Only revoke access to directories for which there is a corresponding
      // grant in the user's override. In particular, there is no reason to
      // introduce a denial for a directory that we find no mention of.
      //
      // Note that --nofilesystem records an explicit denial of access in
      // Flatpak's override. This can have an effect on permissions obtained
      // from elsewhere (for example, access granted to Steam by its own
      // application metadata).
      //
      // @@ We have no way of telling which of the existing grants were
      //    originally added by us. Presumably the caller keeps track of
      //    this and only asks us to revoke those that it is responsible for.
      //
      return g === null
        ? "failed"
        : await change ("--nofilesystem", dirs.filter ((d) => g.includes (d)));
    },
  };
}

export const node_flatpak_io: flatpak_io = {
  run: (args) => new Promise ((resolve) =>
  {
    // Run Flatpak directly, passing each argument separately. Some of the
    // arguments contain paths supplied by the user and may contain spaces
    // or characters that would have special meaning to a shell.
    //
    // There is normally very little work involved in reading or changing
    // an override. Put a fairly generous upper bound on how long we are
    // prepared to wait for Flatpak so that a problem with the installation
    // does not leave the caller waiting indefinitely.
    //
    execFile ("flatpak",
              args,
              {timeout: timeout_ms, encoding: "utf8"},
              (e, stdout) =>
              {
                if (e === null)
                {
                  resolve ({status: 0, stdout});
                  return;
                }

                // If Flatpak ran and exited unsuccessfully, Node will
                // normally give us its exit status as a number. There are
                // other ways in which we can get here, though. For example,
                // Flatpak may not be installed or the process may have
                // been terminated before it could return an exit status.
                //
                // Represent those cases with -1. The distinction is of
                // little interest to our current callers (any non-zero
                // status means we couldn't carry out the operation), but
                // we might find the actual exit status useful later.
                //
                resolve ({status: typeof e.code === "number" ? e.code : -1,
                          stdout});
              });
  }),
};
