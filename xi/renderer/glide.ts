// Smooth the movement of a progress bar's fill as new progress reports
// come in.
//
// The problem here is that we don't necessarily get progress reports at
// regular intervals. With Steam, for example, we may get a succession of
// reports for the chunks of one file and then nothing for some time as
// we get ready to download the next file.
//
// One way to deal with this would be to interpolate between the current
// position of the fill and the newly reported progress over some period
// of time. The difficulty with this approach is what to do if we get
// another report partway through the interpolation. If we start another
// interpolation from the current position, the speed at which the fill
// is moving can change quite substantially from one frame to the next.
//
// What we would like to preserve across reports is the speed at which
// the fill was already moving. For example, if Steam reports another
// chunk just as the fill is starting to slow down, we would like it to
// gradually pick up speed again from where it was.
//
// We can get this behavior by treating the fill as a mass attached to a
// critically damped spring whose resting position is the last reported
// progress. All we need to carry over from one frame to the next is
// the position of the fill and its velocity. A new progress report
// changes the resting position of the spring.
//
// For the most part we follow the implementation of SmoothDamp() in
// Unity, which in turn is based on the approach described in Game
// Programming Gems 4. See step_glide() below for the adjustments we
// make for the purposes of displaying progress.
//
//
export interface glide
{
  readonly value:    number; // Percentage points.
  readonly velocity: number; // Percentage points per second.
}

// The time governing the response of the spring. Note that this is not
// the time after which the fill is necessarily at the target. How close
// we get in this time depends, in particular, on how fast the fill was
// already moving.
//
export const smooth_time_s = 0.3;

// Start with the fill at the specified position and at rest. Normally
// this will be zero, but we may already have some progress to display
// by the time the progress bar is created (think of reopening a view
// for a download that is already in progress).
//
export function
start_glide (value: number): glide
{
  return {value, velocity: 0};
}

// Advance the fill towards the specified target by the amount of time
// that has elapsed since the previous frame.
//
export function
step_glide (g: glide, target: number, frame_ms: number): glide
{
  // The velocity and the spring's response time are expressed in
  // seconds, whereas the time we get from the animation frame is in
  // milliseconds.
  //
  const dt = frame_ms / 1000;

  // Bail out if there is no time over which to move the fill or if
  // there is nowhere for it to go.
  //
  // Note that the newly reported progress may actually be less than
  // what we are currently displaying. For example, the download may
  // have revised its estimate of the total amount of work involved.
  //
  // For the purposes of the progress bar we consider the progress
  // already displayed to have been made. So in this case we leave
  // the fill where it is and wait for the reported progress to catch
  // up with it. We discard the velocity since the fill has effectively
  // come to rest.
  //
  if (dt <= 0 || target <= g.value)
    return {value: g.value, velocity: 0};

  // Calculate the angular frequency of the spring from its response
  // time.
  //
  // The solution for a critically damped spring contains a factor of
  // exp(-w * dt). Here we use the rational approximation from the
  // SmoothDamp() implementation.
  //
  // The nice property of evaluating the solution in this fashion is
  // that we can advance the spring over the entire frame in one go.
  // Normally the time involved is only a few milliseconds but there
  // is nothing preventing it from being several seconds (for example,
  // after restoring a window for which the browser had suspended
  // animation frames). With an explicit Euler integration we would
  // have to be rather careful about the size of the time step in this
  // case.
  //
  // @@ Is there any reason for us to retain the approximation here?
  //    Presumably the cost of Math.exp() once per animation frame is
  //    of little significance compared to updating the progress bar
  //    itself.
  //
  const w = 2 / smooth_time_s;
  const x = w * dt;
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);

  // The spring equation describes the displacement from its resting
  // position, so express the current position relative to the target.
  // Note that d will be negative at this point since we have dealt
  // with the case where the fill is at or past the target above.
  //
  const d = g.value - target;

  // Calculate the new velocity and position using the displacement
  // and the velocity left over from the previous frame.
  //
  // Note that if the target has changed since the previous frame,
  // then the displacement we calculate above is relative to the new
  // target but the velocity is still the one at which we were moving
  // towards the old target. This is what allows us to change the
  // target partway through the animation without starting the fill
  // moving from rest again.
  //
  // The position that we get from the spring is still relative to
  // its resting position, so add the target back to it.
  //
  const t = (g.velocity + w * d) * dt;
  const v = (g.velocity - w * t) * e;
  const p = target + (d + t) * e;

  // There are a couple of peculiarities of using a spring to display
  // progress that we need to deal with here.
  //
  // In particular, critical damping does not preclude overshooting
  // the target if the spring has sufficient initial velocity. This
  // could happen if we were moving fairly quickly towards a target
  // that has since been revised to somewhere much closer to the
  // current position.
  //
  // As far as the progress bar is concerned, reaching the target
  // means that we have displayed all the progress that has been
  // reported so far. So if we are about to reach or pass it, put
  // the fill at the target and bring it to rest.
  //
  // Another issue is that a spring approaching its resting position
  // asymptotically can take an arbitrarily long time to get there.
  // This is particularly unfortunate for the last bit of progress
  // in a download where we would like the fill to actually reach
  // 100%. For our purposes being within 0.001 percentage points of
  // the target is close enough to consider it reached.
  //
  // For much the same reason that we special-case a target behind
  // the current position above, we don't let the spring move the
  // fill backwards or leave it with a negative velocity. We have
  // no use for the return motion of the spring in a progress bar.
  //
  return p >= target - 0.001
    ? {value: target, velocity: 0}
    : {value: Math.max (g.value, p), velocity: Math.max (0, v)};
}
