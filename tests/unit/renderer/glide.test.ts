import {
  expect,
  test,
} from "vitest";

import {
  start_glide,
  step_glide,
} from "../../../xi/renderer/glide";

import type {
  glide,
} from "../../../xi/renderer/glide";

const frame = 16;

function
play (start: number,
      target_at: (ms: number) => number,
      until_ms: number,
      frame_ms = frame): glide[]
{
  const gs: glide[] = [];
  let g = start_glide (start);

  for (let t = frame_ms; t <= until_ms; t += frame_ms)
  {
    g = step_glide (g, target_at (t), frame_ms);
    gs.push (g);
  }

  return gs;
}

function
bursts (ms: number): number
{
  const b = Math.floor (ms / 600) * 8 + Math.min (8, ms % 600 / 10);

  return Math.min (100, b);
}

test ("a fill starts at rest where its progress is", () =>
{
  expect (start_glide (42)).toEqual ({value: 42, velocity: 0});
});

test ("a fill settles on its target, exactly", () =>
{
  const gs = play (0, () => 60, 3000);

  expect (gs.at (-1)).toEqual ({value: 60, velocity: 0});
});

test ("a fill never goes back, nor past the reports", () =>
{
  const gs = play (0, bursts, 9000);

  expect (gs.every ((g, i) =>
    g.value >= (gs[i - 1]?.value ?? 0) && g.value <= bursts ((i + 1) * frame)))
    .toBe (true);
});

test ("a fill's speed changes gradually through bursts", () =>
{
  const gs = play (0, bursts, 6000);
  const dv = gs.map ((g, i) =>
    Math.abs (g.velocity - (gs[i - 1]?.velocity ?? 0)));

  expect (Math.max (...dv)).toBeLessThan (6);
});

test ("a fill waits for a target behind it", () =>
{
  expect (step_glide ({value: 50, velocity: 10}, 40, frame))
    .toEqual ({value: 50, velocity: 0});
});

test ("a long frame doesn't carry a fill past its target", () =>
{
  const g = step_glide ({value: 10, velocity: 400}, 20, 5000);

  expect (g).toEqual ({value: 20, velocity: 0});
});
