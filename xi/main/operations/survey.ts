import {
  classify_error,
} from "./classify";

import type {
  failure,
} from "../../shared/view";

import type {
  found_drive,
  operation,
  survey_value,
} from "../core/contract";

// Survey the system for the location view: the drives, each with the
// directory we propose there and its free space, and whether Steam is
// installed, for the Steam library entries.
//
// A failure to list the drives fails the survey, since a location view
// without drives leads nowhere. Not finding Steam is an answer, never a
// failure. The signal is ignored: this is short and disposable.
//

export interface survey_deps
{
  readonly list_drives:     () => Promise<readonly found_drive[]>;
  readonly find_steam_root: () => Promise<string | null>;
}

export function
make_survey (deps: survey_deps): operation<null, survey_value, never, failure>
{
  return async () =>
  {
    const [drives, steam] = await Promise.allSettled ([
      deps.list_drives (),
      deps.find_steam_root (),
    ]);

    if (drives.status === "rejected")
      return {kind: "failed", failure: classify_error (drives.reason)};

    return {
      kind:  "done",
      value: {
        drives:          drives.value,
        steam_installed: steam.status === "fulfilled" && steam.value !== null,
      },
    };
  };
}
