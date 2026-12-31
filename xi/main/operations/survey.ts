import {
  classify_error,
} from "./classify";

import type {
  steam_root,
} from "../platform/steam-root";

import type {
  failure,
} from "../../shared/view";

import type {
  found_drive,
  operation,
  survey_value,
} from "../core/contract";

// Survey the system in preparation for asking the user where to install
// IW4x. The proposed installation directory on each drive is determined
// by the platform implementation, which knows what constitutes a sensible
// location on the system we are running on.
//
export interface survey_deps
{
  readonly list_drives:     () => Promise<readonly found_drive[]>;
  readonly find_steam_root: () => Promise<steam_root | null>;
}

export function
make_survey (deps: survey_deps): operation<null, survey_value, never, failure>
{
  return async () =>
  {
    // There is no need to know where Steam is installed in order to
    // enumerate the drives and vice versa. So we might as well do both
    // concurrently, especially since querying the filesystem may take
    // a little longer on some machines.
    //
    // Note that we treat failures of the two queries differently (see
    // below). This is why we use allSettled() here: we need the result
    // of the drive enumeration regardless of what happens during the
    // Steam search.
    //
    // We ignore the cancellation signal. The survey is expected to be
    // reasonably short and has no side effects that we would need to
    // account for if the user were to leave the view before it completes.
    //
    // @@ On a machine with an unresponsive mounted filesystem the drive
    //    enumeration could conceivably take quite some time. We may need
    //    to revisit this if it turns out to be a problem in practice.
    //
    const [drives, steam] = await Promise.allSettled ([
      deps.list_drives (),
      deps.find_steam_root (),
    ]);

    // Bail out if we couldn't enumerate the drives. At this point we
    // wouldn't have anything useful to offer the user in the location
    // view and proceeding would leave them with no way to continue the
    // installation.
    //
    // Note that an empty list returned successfully is a different
    // situation. In this case the platform implementation has determined
    // that there are no suitable drives on the system and we leave it
    // to the caller to deal with this result.
    //
    if (drives.status === "rejected")
      return {kind: "failed", failure: classify_error (drives.reason)};

    // As far as the Steam installation is concerned, all we need to know
    // here is whether it makes sense to offer the user the option of
    // adding IW4x to their Steam library. If we couldn't locate Steam
    // for whatever reason, we simply don't offer this option. There is
    // no reason to prevent the installation of IW4x on this account.
    //
    // Note that we don't retain the path to the Steam installation.
    // What we establish here is whether the option should be available
    // at the time of the survey. By the time we get around to making
    // the library entries, the situation on the filesystem may well
    // have changed.
    //
    // @@ Perhaps we should log the error if the Steam search failed.
    //    From the user's perspective there is currently no way to tell
    //    why the option is unavailable on a machine where Steam is
    //    known to be installed.
    //
    return {
      kind:  "done",
      value: {
        drives: drives.value,
        steam:  steam.status === "fulfilled" && steam.value !== null
          ? steam.value.kind
          : "none",
      },
    };
  };
}
