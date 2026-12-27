import { describe, expect, test } from 'vitest'
import { bandOf, computeMetrics, goalStatus, type Metrics } from './metrics'
import { createCustomTargets, lowTreatmentLimit, TARGETS, type CustomEntry } from './targets'
import { FIRST_DAY, glucose, input } from './testing/builder'
import { insight } from './testing/rules'
import type { TargetProfile } from './types'
import { MINUTE } from './types'

const ENTRY: CustomEntry = {
  lower: 80,
  upper: 160,
  veryHigh: 220,
  goals: { inRange: 60, below: 3, veryLow: 0.5, above: 30, veryHigh: 10 },
}

function custom(change: Partial<CustomEntry> = {}): TargetProfile {
  const targets = createCustomTargets({ ...ENTRY, ...change })
  if (typeof targets === 'string') throw new Error(`Not accepted: ${targets}`)
  return targets
}

function metricsOf(values: readonly number[], targets: TargetProfile): Metrics {
  const samples = values.map((mgdl, i) => ({ time: i * 5 * MINUTE, mgdl, weightMs: 5 * MINUTE, day: 0, minute: i * 5 }))
  return computeMetrics(samples, targets, values.length * 5 * MINUTE)!
}

describe('targets the user enters', () => {
  test('keep every limit and goal', () => {
    expect(custom()).toEqual({ kind: 'custom', ...ENTRY })
  })

  test('decide what counts as in range, high and very high', () => {
    const targets = custom()
    expect([79, 80, 160, 161, 220, 221].map((v) => bandOf(v, targets))).toEqual([
      'low', 'inRange', 'inRange', 'high', 'high', 'veryHigh',
    ])
    const metrics = metricsOf([100, 100, 100, 230], targets)
    expect(metrics.inRange).toBeCloseTo(75)
    expect(metrics.veryHigh).toBeCloseTo(25)
    expect(goalStatus(metrics, 'inRange')).toBe('met')
    expect(goalStatus(metrics, 'veryHigh')).toBe('notMet')
  })

  test('do not change the measures that have fixed limits', () => {
    const values = [60, 100, 170, 230, 300]
    const [own, general] = [metricsOf(values, custom()), metricsOf(values, TARGETS.general)]
    expect(own.gri).toBeCloseTo(general.gri!)
    expect(own.tight).toBeCloseTo(general.tight)
  })

  test('can leave out the limit for very high, and its goal goes with it', () => {
    const targets = custom({ veryHigh: null })
    expect(targets.veryHigh).toBeNull()
    expect(targets.goals.veryHigh).toBeNull()
    expect(metricsOf([100, 390], targets).bands.map((b) => b.id)).toEqual(['veryLow', 'low', 'inRange', 'high'])
  })

  test('show no empty band for lows when the range starts at the limit for very low', () => {
    const metrics = metricsOf([50, 54, 100], custom({ lower: 54 }))
    expect(metrics.bands.map((b) => b.id)).toEqual(['veryLow', 'inRange', 'high', 'veryHigh'])
    expect(metrics.below).toBeCloseTo(100 / 3)
  })

  test('accept the outer limits as written in mmol/L', () => {
    // 6.7 and 16.7 mmol/L are slightly more than 120 and 300 mg/dL.
    expect(custom({ lower: 121, upper: 301, veryHigh: 400 })).toMatchObject({ lower: 120, upper: 300 })
  })

  test('never hide glucose that is high enough for advice on ketones', () => {
    const highNights = (mgdl: number, upper: number) =>
      insight(
        input(14, {
          glucose: glucose(14, (_, minute) => (minute < 360 ? mgdl : 120)),
          targets: [{ startDay: FIRST_DAY, endDay: null, targets: custom({ upper, veryHigh: null }) }],
        }),
        'H1',
      )
    expect(highNights(280, 300)).toMatchObject({ safetyNotes: ['ketones'], params: { limit: 250, typical: 280 } })
    expect(highNights(240, 300)).toBeUndefined()
    expect(highNights(240, 200)).toMatchObject({ params: { limit: 200 } })
  })

  test('do not change which carbs are taken for low treatment', () => {
    expect(lowTreatmentLimit(custom({ lower: 54 }))).toBe(70)
    expect(lowTreatmentLimit(custom({ lower: 120, upper: 180 }))).toBe(70)
    expect(lowTreatmentLimit(TARGETS.pregnancyType1)).toBe(63)
  })

  test.each([
    [{ lower: 53 - 1 }, 'lower'],
    [{ lower: NaN }, 'lower'],
    [{ upper: 320 }, 'upper'],
    [{ lower: 120, upper: 110 }, 'upper'],
    [{ veryHigh: 160 }, 'veryHigh'],
    [{ veryHigh: 500 }, 'veryHigh'],
    [{ veryHigh: NaN }, 'veryHigh'],
    [{ goals: { ...ENTRY.goals, below: 101 } }, 'goals'],
    [{ goals: { ...ENTRY.goals, inRange: NaN } }, 'goals'],
  ] as const)('are refused with a reason: %j', (change, problem) => {
    expect(createCustomTargets({ ...ENTRY, ...change })).toBe(problem)
  })
})
