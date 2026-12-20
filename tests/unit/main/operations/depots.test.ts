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
    licenses:   () => [],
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

test.each ([
  {language: "Russian",  depot: 10189, manifest: "928497548174604501",
   size:     7830654740},
  {language: "German",   depot: 10193, manifest: "8794395590069375614",
   size:     7779916422},
  {language: "Japanese", depot: 10192, manifest: "2226474644407549761",
   size:     7708259413},
]) ("without English, the game is in $language", (l) =>
{
  const r = select_depots (owning ([10190], [10182, l.depot, 10184]));

  expect (r).toEqual ({
    depots: [
      game[0],
      {depot: l.depot, manifest: l.manifest, size: l.size},
      game[2],
    ],
    size:   4342862075 + l.size + 6378247,
  });
});

test ("English comes first, then Russian, German, and Japanese", () =>
{
  const pick = (depots: readonly number[]): number | undefined =>
    select_depots (owning ([10190], [10182, 10184, ...depots]))
      ?.depots[1]?.depot;

  expect (pick ([10192, 10193, 10189, 10183])).toBe (10183);
  expect (pick ([10192, 10193, 10189])).toBe (10189);
  expect (pick ([10192, 10193])).toBe (10193);
  expect (pick ([10192])).toBe (10192);
});

test ("without a language we install, no game", () =>
{
  expect (select_depots (owning ([10190], [10182, 10184, 10185, 10187])))
    .toBe (null);
});
