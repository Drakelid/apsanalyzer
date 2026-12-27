import { describe, expect, test } from 'vitest'
import { runInsights } from './engine'
import { at, bump, carbs, FIRST_DAY, glucose, input, loopStatus, manual, PROFILE, range, temp } from './testing/builder'
import { insight, lowAt, mealDays, outcome, pregnancy, slow } from './testing/rules'
import { HOUR, MINUTE, type AnalysisInput, type HealthContext, type RuleId, type RuleOutcome, type UserTag } from './types'

/** Each rule just below its limit, with too little data, and with something else that explains the pattern. */
const check = (data: AnalysisInput, id: RuleId): RuleOutcome => outcome(runInsights(data), id)

const TOO_FEW = { kind: 'notEnoughData', reason: 'events' }
const TOO_FEW_DAYS = { kind: 'notEnoughData', reason: 'days' }
const NOTHING = { kind: 'noPattern' }
const changed = { ...PROFILE, start: at(14, 0), name: 'New', basal: [{ startMin: 0, value: 1.2 }] }

describe('lows', () => {
  test('L2 needs three lows, and three meals to look at', () => {
    const afterMeal = (days: readonly number[]) => (m: number, d: number): number =>
      days.includes(d) && m >= 180 && m < 220 ? -50 : 0
    expect(check(mealDays(14, afterMeal([2, 9])), 'L2')).toEqual(NOTHING)
    expect(check({ ...mealDays(14, () => 0), carbs: [carbs(at(3, 12)), carbs(at(9, 12))] }, 'L2')).toEqual(TOO_FEW)
  })

  const highAfter = (days: readonly number[], delay: number) => (d: number, m: number): number => {
    if (d % 3 !== 0) return 120
    if (m >= 600 && m < 630) return 55
    return days.includes(d) && m >= 630 + delay && m < 760 + delay ? 210 : 120
  }

  test('L3 needs three highs, and they must come soon after the low', () => {
    expect(insight(input(14, { glucose: glucose(14, highAfter([0, 3, 6], 0)) }), 'L3')).toBeDefined()
    expect(check(input(14, { glucose: glucose(14, highAfter([0, 3], 0)) }), 'L3')).toEqual(NOTHING)
    expect(check(input(14, { glucose: glucose(14, highAfter([0, 3, 6, 9], 150)) }), 'L3')).toEqual(NOTHING)
  })

  test('E1 counts a session that is both uploaded and marked once', () => {
    const days = [1, 4, 7]
    const events = days.map((d) => ({ time: at(d, 17), type: 'exercise' as const, durationMs: HOUR, notes: '' }))
    const tags = days.map((d) => ({ id: `e${d}`, kind: 'exercise' as const, time: at(d, 17, 20) }))
    const data = input(14, { glucose: glucose(14, lowAt(21, days)), events, tags })
    expect(insight(data, 'E1')!.params).toEqual(insight({ ...data, tags: [] }, 'E1')!.params)
  })

  test('E1 needs three lows', () => {
    const events = [1, 4, 7, 10].map((d) => ({ time: at(d, 17), type: 'exercise' as const, durationMs: HOUR, notes: '' }))
    expect(check(input(14, { glucose: glucose(14, lowAt(21, [1, 4])), events }), 'E1')).toEqual(NOTHING)
  })
})

describe('highs', () => {
  test('H1 needs half of the days, and seven days to look at', () => {
    const high = (days: number, isMissing: (d: number) => boolean = () => false) =>
      glucose(14, (d, m) => {
        const isInBlock = m >= 540 && m < 720
        if (isInBlock && isMissing(d)) return null
        return isInBlock && d < days ? 220 : 120
      })
    expect(insight(input(14, { glucose: high(7) }), 'H1')).toBeDefined()
    expect(check(input(14, { glucose: high(6) }), 'H1')).toEqual(NOTHING)
    expect(insight(input(14, { glucose: high(6, (d) => d >= 6) }), 'H1')).toBeUndefined()
  })
})

describe('meals', () => {
  test('H2 needs seven meals', () => {
    const data = mealDays(14, (m) => bump(m, 0, 60, 200, 110))
    expect(insight({ ...data, carbs: data.carbs.slice(0, 7) }, 'H2')).toBeDefined()
    expect(check({ ...data, carbs: data.carbs.slice(0, 6) }, 'H2')).toEqual(TOO_FEW)
  })

  const timing = (early: number, later: number, mealsPerDay: number): AnalysisInput => {
    const hours = [12, 19].slice(0, mealsPerDay)
    return input(14, {
      glucose: glucose(14, (d, m) =>
        110 + hours.reduce((sum, h) => sum + bump(m, h * 60, h * 60 + 60, h * 60 + 200, d % 2 === 0 ? early : later), 0)),
      carbs: range(14).flatMap((d) => hours.map((h) => carbs(at(d, h)))),
      boluses: range(14).flatMap((d) => hours.map((h) => manual(at(d, h) - (d % 2 === 0 ? 15 : 0) * MINUTE))),
    })
  }

  test('H3 needs a clear difference, and eight meals of each kind', () => {
    expect(insight(timing(30, 70, 2), 'H3')).toBeDefined()
    expect(check(timing(60, 70, 2), 'H3')).toEqual(NOTHING)
    expect(check(timing(30, 70, 1), 'H3')).toEqual(TOO_FEW)
  })

  test('H3 leaves out slow meals, and gives way when too few others remain', () => {
    const data = timing(30, 70, 2)
    const slowMeal = (time: number): UserTag => ({ id: `slowMeal-${time}`, kind: 'slowMeal', time })
    const one = insight({ ...data, tags: [slowMeal(data.carbs[0]!.time)] }, 'H3')
    expect(one!.params).toMatchObject({ early: 13, later: 14 })
    expect(check({ ...data, tags: data.carbs.slice(0, 16).map((c) => slowMeal(c.time)) }, 'H3')).toEqual({
      kind: 'suppressed', reason: 'slowAbsorption',
    })
    const few = timing(30, 70, 1)
    expect(check({ ...few, tags: [slowMeal(few.carbs[0]!.time)] }, 'H3')).toEqual(TOO_FEW)
  })

  test('H4 needs five rises, and enough glucose data', () => {
    const rises = (count: number) => (d: number, m: number): number | null =>
      110 + (d < count ? bump(m, 1260, 1300, 1420, 90) : 0)
    expect(insight(input(14, { glucose: glucose(14, rises(5)) }), 'H4')).toBeDefined()
    expect(check(input(14, { glucose: glucose(14, rises(4)) }), 'H4')).toEqual(NOTHING)
    const sparse = glucose(14, (d, m) => (m < 720 ? null : rises(5)(d, m)))
    expect(check(input(14, { glucose: sparse }), 'H4')).toEqual({ kind: 'notEnoughData', reason: 'coverage' })
  })
})

describe('slow absorption', () => {
  const swing = (days: readonly number[]) => (m: number, d: number): number => {
    if (!days.includes(d)) return 0
    if (m >= 40 && m < 75) return -55
    return m >= 200 && m < 300 ? 100 : 0
  }
  const often = [0, 3, 6, 9]

  test('M2 needs three meals', () => {
    expect(insight(mealDays(14, swing(often)), 'M2')).toBeDefined()
    expect(check(mealDays(14, swing([3, 9])), 'M2')).toEqual(NOTHING)
    const unknown = { ...mealDays(14, swing(often)), boluses: [manual(at(0, 12))] }
    expect(check(unknown, 'M2')).toEqual({ kind: 'notEnoughData', reason: 'events' })
  })

  test('M2 does not blame a meal for a high that follows the next one', () => {
    const data = mealDays(14, swing(often))
    const snacks = range(14).map((d) => carbs(at(d, 14, 45), 30))
    expect(check({ ...data, carbs: [...data.carbs, ...snacks] }, 'M2')).toEqual(NOTHING)
  })

  test('M2 leaves out meals followed by nausea', () => {
    const data = mealDays(14, swing(often))
    const tags = often.map((d) => ({ id: String(d), kind: 'nausea' as const, time: at(d, 13) }))
    expect(check({ ...data, tags }, 'M2')).toEqual(NOTHING)
  })

  test('says when the loop stopped counting carbs while glucose was still rising', () => {
    const data = mealDays(14, (m) => bump(m, 60, 200, 330, 90))
    const withCob = (until: number) => loopStatus(14).map((s) => {
      const after = (s.time - at(0, 12)) / MINUTE % 1440
      return { ...s, cob: after >= 0 && after < until ? 30 : 0 }
    })
    const early = insight({ ...data, loopStatus: withCob(100) }, 'M1')!
    expect(early.factors).toEqual([{ id: 'carbsGone', count: 14, total: 14 }])
    expect(insight({ ...data, loopStatus: withCob(240) }, 'M1')!.factors).toEqual([])
    expect(insight(data, 'M1')!.factors).toEqual([])
  })
})

describe('settings', () => {
  const nights = (drift: number, overrides: Partial<AnalysisInput> = {}): AnalysisInput =>
    input(14, {
      glucose: glucose(14, (_, m) => (m < 360 ? 150 + (m / 360) * drift : 150)),
      carbs: range(14).map((d) => carbs(at(d, 12))),
      boluses: range(14).map((d) => manual(at(d, 12))),
      ...overrides,
    })

  test('B2 finds a fall as well, but not a small drift', () => {
    expect(insight(nights(-50), 'B2')!.params).toMatchObject({ direction: 'down' })
    expect(check(nights(20), 'B2')).toEqual(NOTHING)
  })

  test('B2 leaves out nights when food may still be absorbed', () => {
    const late = (days: number) => [...range(14).map((d) => carbs(at(d, 12))), ...range(days).map((d) => carbs(at(d, 23)))]
    expect(check(nights(50, { carbs: late(8) }), 'B2')).toEqual(TOO_FEW)
    const dinner = range(14).map((d) => carbs(at(d, 19, 30)))
    expect(insight(nights(50, { carbs: dinner }), 'B2')).toBeDefined()
    expect(check(nights(50, { carbs: dinner, context: [slow] }), 'B2')).toEqual(TOO_FEW)
  })

  const doses = (days: number, rate: (day: number) => number) =>
    range(days * 24).map((i) => temp(at(0, i), rate(Math.floor(i / 24)), 60))

  test('T1 ignores a change below 20%', () => {
    expect(insight(input(42, { tempBasals: doses(42, (d) => (d >= 35 ? 1.25 : 1)) }), 'T1')).toBeDefined()
    expect(check(input(42, { tempBasals: doses(42, (d) => (d >= 35 ? 1.15 : 1)) }), 'T1')).toEqual(NOTHING)
  })

  test('S1 needs five sites', () => {
    const events = range(4).map((i) => ({ time: at(i * 4, 0), type: 'siteChange' as const, durationMs: 0, notes: '' }))
    const data = input(16, { events, glucose: glucose(16, (d) => (d % 4 >= 2 ? 165 : 125) + (d % 3)) })
    expect(check(data, 'S1')).toEqual(TOO_FEW)
  })

  test('C1 needs seven days on each side, and says when nothing is clear', () => {
    const profiles = [PROFILE, changed]
    expect(check(input(20, { profiles }), 'C1')).toEqual(TOO_FEW_DAYS)
    const level = glucose(28, (d, m) => (m < 300 + (d % 4) * 40 ? 200 : 120))
    expect(insight(input(28, { profiles, glucose: level }), 'C1')!.params)
      .toMatchObject({ inRangeClear: false, belowClear: false, meanClear: false })
  })

  test('P1 needs ten days in each period', () => {
    const better = glucose(23, (d, m) => (m < (d < 9 ? 480 : 240) ? 200 : 120))
    expect(check(input(23, { glucose: better }), 'P1')).toEqual(TOO_FEW_DAYS)
  })
})

describe('pregnancy and after', () => {
  const expecting = [pregnancy(-100)]

  test('C1 accepts five days on each side, but is never certain', () => {
    const data = input(20, { profiles: [PROFILE, changed] })
    expect(insight({ ...data, context: expecting }, 'C1')).toMatchObject({ confidence: 'medium' })
    expect(insight({ ...data, context: expecting }, 'C1')!.caveats).toContain('pregnancyChange')
    const long = input(28, { profiles: [PROFILE, changed], context: expecting })
    expect(insight(long, 'C1')!.confidence).toBe('medium')
  })

  test('B1 and B2 only use days with the current profile', () => {
    const recent = { ...changed, start: at(10, 0), basal: PROFILE.basal, isf: [{ startMin: 0, value: 40 }] }
    const data = input(14, {
      profiles: [PROFILE, recent],
      tempBasals: range(14 * 8).map((i) => temp(at(0, i * 3), 1.3)),
      glucose: glucose(14, (_, m) => (m < 360 ? 80 + m / 6 : 120)),
      carbs: range(14).map((d) => carbs(at(d, 12))),
      boluses: range(14).map((d) => manual(at(d, 12))),
    })
    expect(insight(data, 'B1')).toBeDefined()
    expect(insight(data, 'B2')).toBeDefined()
    expect(check({ ...data, context: expecting }, 'B1')).toEqual(TOO_FEW)
    expect(check({ ...data, context: expecting }, 'B2')).toEqual(TOO_FEW)
  })

  test('T1 and C1 start again after a birth', () => {
    const birth = (day: number): HealthContext => ({ id: 'b', kind: 'afterBirth', startDay: FIRST_DAY + day, endDay: null })
    const rates = range(42 * 24).map((i) => temp(at(0, i), i >= 35 * 24 ? 0.5 : 1, 60))
    const shifted = input(42, { tempBasals: rates })
    expect(insight(shifted, 'T1')).toBeDefined()
    expect(check({ ...shifted, context: [birth(30)] }, 'T1')).toEqual(TOO_FEW_DAYS)
    const profiles = [PROFILE, changed]
    expect(insight(input(28, { profiles }), 'C1')).toBeDefined()
    expect(insight(input(28, { profiles, context: [birth(13)] }), 'C1')).toBeUndefined()
  })
})
