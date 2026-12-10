import {
  expect,
  test,
} from "vitest";

import {
  make_fetch_history,
} from "../../../../xi/main/operations/fetch-history";

import {
  stable_history,
} from "../core/fixtures";

import type {
  history,
} from "../../../../xi/shared/content";

import type {
  failure,
} from "../../../../xi/shared/view";

import type {
  cdn_result,
} from "../../../../xi/main/core/contract";

// Fetch the history from a CDN that answers r, giving the history, the
// failure, and "cancelled", with the component and channel asked for.
//
async function
fetch (r: cdn_result<history>)
  : Promise<[history | failure | "cancelled", string]>
{
  let asked = "";

  const f = make_fetch_history ({
    cdn: {
      index:    () => Promise.reject (new Error ("no index")),
      manifest: () => Promise.reject (new Error ("no manifest")),
      object:   () => Promise.reject (new Error ("no object")),
      history:  (c, ch) =>
      {
        asked = `${c} ${ch}`;
        return Promise.resolve (r);
      },
    },
  });

  const o = await f ("nightly", new AbortController ().signal, () => {});

  switch (o.kind)
  {
    case "done":      return [o.value, asked];
    case "cancelled": return ["cancelled", asked];
    case "failed":    return ["kind" in o.failure
      ? {code: "XI-0002", class: "other"}
      : o.failure, asked];
  }
}

test ("the client's history of the channel is fetched", async () =>
{
  expect (await fetch ({kind: "done", value: stable_history})).toEqual (
    [stable_history, "client nightly"]);
});

test ("a CDN failure is classified", async () =>
{
  expect ((await fetch ({kind: "failed", error: {kind: "corrupt"}}))[0])
    .toEqual ({code: "XI-4002", class: "other"});
});

test ("an abort is a cancellation", async () =>
{
  expect ((await fetch ({kind: "failed", error: {kind: "aborted"}}))[0])
    .toBe ("cancelled");
});
