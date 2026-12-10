import type {
  steam,
} from "../../../../xi/main/core/contract";

// A Steam that refuses every call, for a test to override the calls its
// operation makes.
//
export const no_steam: steam = {
  sign_in:     () => Promise.reject (new Error ("no sign_in")),
  submit_code: (): void => {throw new Error ("no submit_code");},
  current:     () => {throw new Error ("no current");},
  ownership:   () => Promise.reject (new Error ("no ownership")),
  app_info:    () => Promise.reject (new Error ("no app_info")),
  manifest:    () => Promise.reject (new Error ("no manifest")),
  chunk:       () => Promise.reject (new Error ("no chunk")),
  disconnect:  (): void => {throw new Error ("no disconnect");},
};
