import {
  expect,
  test,
} from "vitest";

import {
  select_depots,
} from "../../../../xi/main/operations/depots";

import type {
  steam_ownership,
} from "../../../../xi/main/core/contract";

function
owning (apps: readonly number[],
        depots: readonly number[]): steam_ownership
{
  return {
    owns_app:   (id) => apps.includes (id),
    owns_depot: (id) => depots.includes (id),
  };
}

const game = [
  {depot: 10182, manifest: "4763212243329962648", size: 4342862075},
  {depot: 10183, manifest: "7912706349157053103", size: 7752583665},
  {depot: 10184, manifest: "5097141936470808264", size: 6378247},
];

test ("the game is its three pinned depots", () =>
{
  expect (select_depots (owning ([10190], [10182, 10183, 10184]))).toEqual ({
    depots: game,
    size:   4342862075 + 7752583665 + 6378247,
  });
});

test ("a DLC depot comes with its depot", () =>
{
  expect (select_depots (owning ([10190], [10182, 10183, 10184, 10195]))
    ?.depots.map ((d) => d.depot)).toEqual ([10182, 10183, 10184, 10195]);
});

test ("a DLC depot comes with its DLC's app", () =>
{
  expect (select_depots (owning ([10190, 10196], [10182, 10183, 10184]))
    ?.depots.at (-1)).toEqual (
    {depot: 10196, manifest: "2285673490395439658", size: 373547218});
});

test ("Steam's other depots aren't installed, whatever is owned", () =>
{
  const all = owning ([10190, 10195, 10196],
                      [10181, 10182, 10183, 10184, 10185, 10186, 10193]);

  expect (select_depots (all)?.depots.map ((d) => d.depot))
    .toEqual ([10182, 10183, 10184, 10195, 10196]);
});

test.each ([10182, 10183, 10184]) ("without depot %i, no game", (d) =>
{
  const rest = [10182, 10183, 10184].filter ((x) => x !== d);

  expect (select_depots (owning ([10190], rest))).toBe (null);
});
