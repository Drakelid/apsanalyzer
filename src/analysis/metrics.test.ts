import * as fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { computeAgp, smoothCurve } from './agp'
import { computeMetrics, goalStatus, metricsForPeriod, toSamples, type Metrics } from './metrics'
import {
  bootstrapDifference,
  bootstrapMean,
  excludesZero,
  mean,
  median,
  roundTo100,
  weightedPercentile,
} from './stats'
import { createTargetLookup, splitByTargets, TARGETS } from './targets'
import { at, FIRST_DAY, glucose } from './testing/builder'
import { createClock, dayFromIso, dayToIso, previousPeriod, sliceByTime } from './time'
import { DAY, HOUR, MINUTE, type GlucoseReading } from './types'

const UTC = createClock([])

function metricsOf(values: readonly number[], targets = TARGETS.general): Metrics {
  const readings = values.map((mgdl, i) => ({ time: at(0, 0, i * 5), mgdl }))
  return computeMetrics(toSamples(readings, UTC, Infinity), targets, values.length * 5 * MINUTE)!
}

describe('sensors with different intervals', () => {
  const mixed = (switchDay: number) => [
    ...glucose(switchDay, () => 120),
    ...glucose(10, () => 120, 15, switchDay),
  ]

  test('gives full coverage when one sensor reports every 15 minutes and the other every 5', () => {
    const covered = (switchDay: number, day: number): number =>
      toSamples(mixed(switchDay), UTC, at(10, 0))
        .filter((s) => s.day === FIRST_DAY + day)
        .reduce((sum, s) => sum + s.weightMs, 0) / DAY
    for (const switchDay of [2, 8]) {
      expect(covered(switchDay, 1)).toBeCloseTo(1, 2)
      expect(covered(switchDay, 8)).toBeCloseTo(1, 2)
    }
  })

  test('still counts two lost readings as a gap', () => {
    const readings = glucose(1, (_, m) => (m === 600 || m === 605 ? null : 120))
    const samples = toSamples(readings, UTC, at(1, 0))
    expect(samples.find((s) => s.minute === 595)!.weightMs).toBe(10 * MINUTE)
  })
})

describe('local time', () => {
  test('uses the offset that applied when the record was made', () => {
    const clock = createClock([
      { from: 0, offsetMin: 60 },
      { from: at(10, 1), offsetMin: 120 },
    ])
    expect(clock.minuteOf(at(5, 22, 30))).toBe(23 * 60 + 30)
    expect(clock.dayOf(at(5, 23, 30))).toBe(FIRST_DAY + 6)
    expect(clock.minuteOf(at(11, 21))).toBe(23 * 60)
  })

  test('gives a 23-hour day when clocks go forward', () => {
    const clock = createClock([
      { from: 0, offsetMin: 60 },
      { from: at(10, 1), offsetMin: 120 },
    ])
    const day = FIRST_DAY + 10
    expect(clock.dayStart(day + 1) - clock.dayStart(day)).toBe(23 * HOUR)
  })

  test('knows weekdays and converts dates', () => {
    expect(dayToIso(FIRST_DAY)).toBe('2026-03-02')
    expect(dayFromIso('2026-03-02')).toBe(FIRST_DAY)
    expect(UTC.weekday(FIRST_DAY)).toBe(0)
    expect(previousPeriod({ startDay: 10, endDay: 16 })).toEqual({ startDay: 3, endDay: 9 })
  })

  test('slices sorted lists by half-open range', () => {
    expect(sliceByTime([1, 2, 3, 4], 2, 4, (n) => n)).toEqual([2, 3])
  })
})

describe('metrics', () => {
  test('matches a calculation by hand', () => {
    // Ten readings: one very low, one low, five in range, two high, one very high.
    const m = metricsOf([50, 60, 70, 100, 120, 140, 180, 200, 250, 300])
    expect(m.bands.map((b) => [b.id, Math.round(b.percent)])).toEqual([
      ['veryLow', 10],
      ['low', 10],
      ['inRange', 50],
      ['high', 20],
      ['veryHigh', 10],
    ])
    expect(m.mean).toBeCloseTo(147)
    expect(m.below).toBeCloseTo(20)
    expect(m.above).toBeCloseTo(30)
    expect(m.tight).toBeCloseTo(40)
    expect(m.gmi).toBeCloseTo(3.31 + 0.02392 * 147)
    expect(m.gri).toBeCloseTo(3 * 10 + 2.4 * 10 + 1.6 * 10 + 0.8 * 20)
    expect(m.cv).toBeCloseTo((m.sd / 147) * 100)
  })

  test('weights by time, so sensors with different intervals can be mixed', () => {
    const everyMinute = Array.from({ length: 60 }, (_, i) => ({ time: at(0, 0, i), mgdl: 100 }))
    const everyFive = Array.from({ length: 12 }, (_, i) => ({ time: at(0, 1, i * 5), mgdl: 200 }))
    const samples = toSamples([...everyMinute, ...everyFive], UTC, Infinity)
    const m = computeMetrics(samples, TARGETS.general, 2 * HOUR)!
    expect(m.inRange).toBeGreaterThan(48)
    expect(m.inRange).toBeLessThan(53)
  })

  test('counts long gaps as missing time', () => {
    const samples = toSamples(glucose(1, (_, min) => (min < 720 ? 100 : null)), UTC, Infinity)
    expect(computeMetrics(samples, TARGETS.general, DAY)!.coverage).toBeCloseTo(0.5, 2)
  })

  test('accepts sensors that store a value every 15 minutes', () => {
    const samples = toSamples(glucose(1, () => 100, 15), UTC, Infinity)
    expect(computeMetrics(samples, TARGETS.general, DAY)!.coverage).toBeCloseTo(1, 2)
  })

  test('drops impossible values, duplicates and readings from the future', () => {
    const readings: GlucoseReading[] = [
      { time: at(0, 0), mgdl: 100 },
      { time: at(0, 0), mgdl: 100 },
      { time: at(0, 0, 5), mgdl: 5 },
      { time: at(0, 0, 10), mgdl: 900 },
      { time: at(5, 0), mgdl: 100 },
    ]
    expect(toSamples(readings, UTC, at(1, 0))).toHaveLength(1)
  })

  test('uses four bands and hides GMI and GRI in pregnancy', () => {
    const m = metricsOf([50, 60, 100, 150, 300], TARGETS.pregnancyType1)
    expect(m.bands.map((b) => b.id)).toEqual(['veryLow', 'low', 'inRange', 'high'])
    expect(m.gmi).toBeNull()
    expect(m.gri).toBeNull()
    expect(m.above).toBeCloseTo(40)
  })

  test('compares with goals, and has none where no consensus exists', () => {
    const good = metricsOf(Array.from({ length: 50 }, () => 110))
    expect(goalStatus(good, 'inRange')).toBe('met')
    expect(goalStatus(good, 'below')).toBe('met')
    expect(goalStatus(metricsOf([50, 110]), 'below')).toBe('notMet')
    expect(goalStatus(metricsOf([110], TARGETS.pregnancyOther), 'inRange')).toBe('none')
  })

  test('returns null without data', () => {
    expect(computeMetrics([], TARGETS.general, DAY)).toBeNull()
  })

  test('never mixes two target ranges in one figure', () => {
    const lookup = createTargetLookup(
      [],
      [
        {
          id: 'p',
          kind: 'pregnancy',
          diabetesType: 'type1',
          dueDay: null,
          startDay: FIRST_DAY + 3,
          endDay: FIRST_DAY + 5,
        },
      ],
    )
    const period = { startDay: FIRST_DAY, endDay: FIRST_DAY + 9 }
    expect(splitByTargets(period, lookup).map((p) => p.targets.kind)).toEqual([
      'general',
      'pregnancyType1',
      'general',
    ])
    const samples = toSamples(glucose(10, () => 160), UTC, Infinity)
    const parts = metricsForPeriod(samples, period, UTC, lookup, at(10, 0))
    expect(parts.map((p) => Math.round(p.metrics!.inRange))).toEqual([100, 0, 100])
  })

  test('uses the newest of two overlapping target segments', () => {
    const lookup = createTargetLookup(
      [
        { startDay: 0, endDay: null, targets: TARGETS.general },
        { startDay: 10, endDay: null, targets: TARGETS.highRisk },
      ],
      [],
    )
    expect(lookup(9).kind).toBe('general')
    expect(lookup(10).kind).toBe('highRisk')
  })

  test('always has bands that add up to 100', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 20, max: 600 }), { minLength: 1, maxLength: 80 }), (values) => {
        const m = metricsOf(values)
        const sum = m.bands.reduce((s, b) => s + b.percent, 0)
        expect(sum).toBeCloseTo(100, 6)
        expect(roundTo100(m.bands.map((b) => b.percent)).reduce((s, v) => s + v, 0)).toBe(100)
      }),
    )
  })
})

describe('statistics', () => {
  test('finds the median and percentiles', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([1, 2, 3, 4])).toBe(2.5)
    expect(median([])).toBeNaN()
    expect(mean([])).toBeNaN()
    const items = [10, 20, 30, 40].map((value) => ({ value, weight: 1 }))
    expect(weightedPercentile(items, 50)).toBe(25)
    expect(weightedPercentile(items, 0)).toBe(10)
    expect(weightedPercentile(items, 100)).toBe(40)
    expect(weightedPercentile([], 50)).toBeNaN()
  })

  test('gives the same bootstrap result every time', () => {
    const a = [10, 12, 11, 13, 9, 10]
    const b = [20, 22, 21, 23, 19, 20]
    expect(bootstrapDifference(a, b)).toEqual(bootstrapDifference(a, b))
    expect(excludesZero(bootstrapDifference(a, b))).toBe(true)
    expect(excludesZero(bootstrapDifference(a, [...a]))).toBe(false)
    expect(bootstrapMean(b).low).toBeGreaterThan(18)
  })
})

describe('ambulatory glucose profile', () => {
  const samplesFor = (days: number, value: (d: number, m: number) => number | null, step = 5) =>
    toSamples(glucose(days, value, step), UTC, Infinity)

  test('matches percentiles worked out by hand', () => {
    // Fourteen days with constant values 100, 110, ... 230. The median lies between 160 and 170.
    const agp = computeAgp(samplesFor(14, (d) => 100 + d * 10))
    expect(agp.status).toBe('full')
    expect(agp.slots).toHaveLength(96)
    const slot = agp.slots[40]!
    expect(slot.p50).toBeCloseTo(165)
    expect(slot.p25).toBeCloseTo(130)
    expect(slot.p75).toBeCloseTo(200)
  })

  test('gives every day the same weight', () => {
    const oneMinute = glucose(1, () => 100, 1)
    const fiveMinute = glucose(3, () => 200, 5, 1)
    const slot = computeAgp(toSamples([...oneMinute, ...fiveMinute], UTC, Infinity)).slots[10]!
    expect(slot.p50).toBe(200)
  })

  test('is preliminary below 14 days and replaced below 5', () => {
    expect(computeAgp(samplesFor(13, () => 100)).status).toBe('preliminary')
    expect(computeAgp(samplesFor(4, () => 100)).status).toBe('tooLittle')
  })

  test('leaves sparse slots empty and hides the outer band', () => {
    const agp = computeAgp(samplesFor(9, (_, m) => (m >= 600 && m < 660 ? null : 100)))
    expect(agp.slots[41]!.p50).toBeNull()
    expect(agp.slots[0]!.p50).toBe(100)
    expect(agp.slots[0]!.p5).toBeNull()
    const line = smoothCurve(agp.slots, 'p50')
    expect(line[41]).toBeNull()
    expect(line[39]).toBe(100)
  })
})
