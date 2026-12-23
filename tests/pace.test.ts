import { expect, test } from 'claude-code/testing'

import { FULL_PACE, STRIDES, nextPace, strideOf } from '../hooks/pace'
import type { Pace } from '../hooks/pace'

const feed = (pace: Pace, ratio: number, times: number): Pace => {
  let p = pace
  for (let i = 0; i < times; i++) p = nextPace(p, 330 * ratio, 330)

  return p
}

test('on time it stays at the full rate', () => {
  expect(strideOf(feed(FULL_PACE, 1, 100))).toBe(STRIDES[0])
})

test('one hiccup changes nothing, two late checks in a row slow it down', () => {
  expect(feed(FULL_PACE, 3, 1).level).toBe(0)
  expect(feed(feed(feed(FULL_PACE, 3, 1), 1, 1), 3, 1).level).toBe(0)
  expect(feed(FULL_PACE, 3, 2).level).toBe(1)
})

test('it never drops below the slowest rate', () => {
  expect(strideOf(feed(FULL_PACE, 5, 50))).toBe(STRIDES[STRIDES.length - 1])
})

test('it speeds up only after a long calm stretch', () => {
  const slow = feed(FULL_PACE, 5, 4)
  expect(slow.level).toBe(2)
  expect(feed(slow, 1, 14).level).toBe(2)
  expect(feed(slow, 1, 15).level).toBe(1)
  expect(feed(slow, 1, 30).level).toBe(0)
  // borderline lateness is neither calm nor late
  expect(feed(slow, 1.35, 100).level).toBe(2)
})

test('nonsense timings are ignored', () => {
  expect(nextPace(FULL_PACE, Number.NaN, 330)).toEqual(FULL_PACE)
  expect(nextPace(FULL_PACE, 330, 0)).toEqual(FULL_PACE)
})
