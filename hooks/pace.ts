// Pure frame pacing: how many animation beats pass per painted frame. Fewer
// frames never slow the motion down, since each frame moves it by its stride.

/** Beats (33 ms each) per frame at each level: about 15, 8 and 4 frames a second. */
export const STRIDES = [2, 4, 8] as const

/** The stride while the pane is hidden: only the once-a-second snapshot matters then. */
export const HIDDEN_STRIDE = 8

/** Frames took this much longer than planned: the machine cannot keep up. */
const LATE = 1.5
/** Frames are this close to plan: there is room again. */
const ON_TIME = 1.2
/** Late checks in a row before slowing down; a single hiccup does not count. */
const LATE_CHECKS = 2
/** On-time checks in a row before speeding up again, so the rate does not flap. */
const CALM_CHECKS = 15

export type Pace = { level: number; late: number; calm: number }

export const FULL_PACE: Pace = { level: 0, late: 0, calm: 0 }

export const strideOf = (pace: Pace): number => STRIDES[pace.level] ?? HIDDEN_STRIDE

/** The pace after a stretch of frames that should have taken `plannedMs` took `tookMs`. */
export const nextPace = (pace: Pace, tookMs: number, plannedMs: number): Pace => {
  if (!(plannedMs > 0) || !Number.isFinite(tookMs)) {
    return pace
  }
  const ratio = tookMs / plannedMs
  if (ratio >= LATE) {
    const late = pace.late + 1

    return late >= LATE_CHECKS
      ? { level: Math.min(STRIDES.length - 1, pace.level + 1), late: 0, calm: 0 }
      : { ...pace, late, calm: 0 }
  }
  if (ratio > ON_TIME) {
    return { ...pace, late: 0, calm: 0 }
  }
  const calm = pace.calm + 1

  return calm >= CALM_CHECKS
    ? { level: Math.max(0, pace.level - 1), late: 0, calm: 0 }
    : { ...pace, late: 0, calm }
}
