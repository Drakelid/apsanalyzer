import { describe, expect, test } from 'vitest'
import { runInsights, type InsightReport } from './engine'
import { at, bump, carbs, FIRST_DAY, glucose, input, loopStatus, manual, PROFILE, range, smb, temp } from './testing/builder'
import { HOUR, MINUTE, type AnalysisInput, type HealthContext, type Insight, type RuleId } from './types'

function outcome(report: InsightReport, id: RuleId) {
  return report.results.find((r) => r.ruleId === id)!.outcome
}

function insight(data: AnalysisInput, id: RuleId): Insight | undefined {
  return runInsights(data).insights.find((i) => i.ruleId === id)
}

const lowAt = (hour: number, days: readonly number[]) => (day: number, minute: number) =>
  days.includes(day) && minute >= hour * 60 && minute < hour * 60 + 40 ? 58 : 120

const pregnancy = (startDay: number, dueDay: number | null = null): HealthContext => ({
  id: 'p',
  kind: 'pregnancy',
  diabetesType: 'type1',
  startDay: FIRST_DAY + startDay,
  endDay: null,
  dueDay: dueDay === null ? null : FIRST_DAY + dueDay,
})

const slow: HealthContext = {
  id: 's',
  kind: 'slowAbsorption',
  windowHours: 6,
  startDay: FIRST_DAY,
  endDay: null,
}

/** One meal a day at noon with a chosen curve after it. */
function mealDays(days: number, curve: (minutesAfter: number, day: number) => number): AnalysisInput {
  return input(days, {
    glucose: glucose(days, (day, minute) => 110 + curve(minute - 720, day)),
    carbs: range(days).map((d) => carbs(at(d, 12))),
    boluses: range(days).map((d) => manual(at(d, 12))),
  })
}

describe('L1 recurring lows', () => {
  test('finds lows at the same time on several days', () => {
    const found = insight(input(14, { glucose: glucose(14, lowAt(3, [1, 4, 9, 11, 13])) }), 'L1')
    expect(found).toMatchObject({ confidence: 'high', blockStartMin: 180, blockEndMin: 360 })
    expect(found!.params).toMatchObject({ days: 5, averageMinutes: 40, lowest: 58 })
    expect(found!.evidence).toHaveLength(5)
  })

  test('needs three days', () => {
    const report = runInsights(input(14, { glucose: glucose(14, lowAt(3, [1, 9])) }))
    expect(outcome(report, 'L1').kind).toBe('noPattern')
  })

  test('says so when there is too little glucose data', () => {
    const sparse = glucose(14, (d, m) => (m < 700 ? lowAt(3, [1, 4, 9])(d, m) : null))
    expect(outcome(runInsights(input(14, { glucose: sparse })), 'L1')).toEqual({
      kind: 'notEnoughData',
      reason: 'coverage',
    })
    expect(outcome(runInsights(input(14, { glucose: [] })), 'L1')).toEqual({
      kind: 'notEnoughData',
      reason: 'glucose',
    })
  })

  test('is less certain when the pattern is only in one half', () => {
    const data = input(14, { glucose: glucose(14, lowAt(3, [10, 11, 12])) })
    expect(insight(data, 'L1')!.confidence).toBe('medium')
  })

  test('describes corrections and reduced basal before the lows', () => {
    const days = [2, 5, 8, 11]
    const data = input(14, {
      glucose: glucose(14, lowAt(3, days)),
      boluses: days.map((d) => manual(at(d, 0, 30), 2)),
      tempBasals: days.map((d) => temp(at(d, 1), 0)),
    })
    const ids = insight(data, 'L1')!.factors.map((f) => f.id)
    expect(ids).toContain('correction')
    expect(ids).toContain('basalReduced')
  })

  test('flags a possible compression low and lets the user ignore it', () => {
    const days = [2, 5, 8]
    const data = input(14, { glucose: glucose(14, lowAt(3, days)) })
    expect(insight(data, 'L1')!.caveats).toContain('compression')
    const tags = days.map((d) => ({ id: String(d), kind: 'ignoreLow' as const, time: at(d, 3, 10) }))
    expect(insight({ ...data, tags }, 'L1')).toBeUndefined()
  })
})

describe('other lows and highs', () => {
  test('L2 finds lows after meals, also when they were treated with carbs', () => {
    const data = mealDays(14, (m, d) => (d % 2 === 0 && m >= 180 && m < 220 ? -50 : bump(m, 0, 60, 170, 40)))
    const treated = range(7).map((i) => carbs(at(i * 2, 15, 15), 10))
    const found = insight({ ...data, carbs: [...data.carbs, ...treated] }, 'L2')
    expect(found!.params).toMatchObject({ count: 7, meals: 14 })
    expect(insight(mealDays(14, () => 0), 'L2')).toBeUndefined()
  })

  test('L3 finds highs after lows', () => {
    const curve = (d: number, m: number): number => {
      if (d % 3 !== 0) return 120
      if (m >= 600 && m < 630) return 55
      return m >= 630 && m < 760 ? 210 : 120
    }
    const found = insight(input(14, { glucose: glucose(14, curve) }), 'L3')
    expect(found!.params).toMatchObject({ count: 5, lows: 5, typicalPeak: 210 })
  })

  test('H1 finds highs at the same time and joins neighbouring blocks', () => {
    const data = input(14, { glucose: glucose(14, (_, m) => (m >= 540 && m < 900 ? 220 : 120)) })
    const highs = runInsights(data).insights.filter((i) => i.ruleId === 'H1')
    expect(highs).toHaveLength(1)
    expect(highs[0]).toMatchObject({ blockStartMin: 540, blockEndMin: 900 })
  })

  test('joins a low and a high pattern at the same time of day', () => {
    const data = input(14, {
      glucose: glucose(14, (d, m) =>
        m >= 180 && m < 360 ? (d % 3 === 0 && m < 220 ? 55 : 220) : 120,
      ),
    })
    const report = runInsights(data)
    expect(report.insights.some((i) => i.ruleId === 'H1')).toBe(false)
    expect(report.insights.find((i) => i.ruleId === 'L1')!.params.alsoHighDays).toBe(14)
  })

  test('keeps a high pattern that lasts longer than the low one', () => {
    const data = input(14, {
      glucose: glucose(14, (d, m) =>
        m >= 180 && m < 540 ? (d % 3 === 0 && m < 220 ? 55 : 220) : 120,
      ),
    })
    const { insights } = runInsights(data)
    expect(insights.find((i) => i.ruleId === 'L1')!.params.alsoHighDays).toBe(14)
    expect(insights.find((i) => i.ruleId === 'H1')).toMatchObject({ blockStartMin: 180, blockEndMin: 540 })
  })

  test('E1 finds lows after exercise', () => {
    const days = [1, 4, 7, 10]
    const events = days.map((d) => ({
      time: at(d, 17),
      type: 'exercise' as const,
      durationMs: HOUR,
      notes: '',
    }))
    const data = input(14, { glucose: glucose(14, lowAt(21, days)), events })
    expect(insight(data, 'E1')!.params).toMatchObject({ count: 4, sessions: 4 })
    expect(outcome(runInsights(input(14)), 'E1').kind).toBe('notEnoughData')
  })
})

describe('meals', () => {
  test('H2 finds a large rise and ignores a small one', () => {
    const found = insight(mealDays(14, (m) => bump(m, 0, 60, 200, 110)), 'H2')
    expect(found!.params).toMatchObject({ period: 'lunch', slow: false, meals: 14 })
    expect(found!.params.rise).toBeGreaterThan(100)
    expect(insight(mealDays(14, (m) => bump(m, 0, 60, 200, 50)), 'H2')).toBeUndefined()
  })

  test('H2 uses a lower threshold in pregnancy', () => {
    const data = mealDays(14, (m) => bump(m, 0, 60, 200, 60))
    expect(insight({ ...data, context: [pregnancy(-30)] }, 'H2')).toBeDefined()
  })

  test('H3 compares early and late boluses', () => {
    const days = range(28).slice(8)
    const data = input(28, {
      glucose: glucose(28, (d, m) => {
        const height = d % 2 === 0 ? 30 : 75
        return 110 + bump(m, 720, 780, 920, height + (d % 5)) + bump(m, 1140, 1200, 1340, height + (d % 3))
      }),
      carbs: days.flatMap((d) => [carbs(at(d, 12)), carbs(at(d, 19))]),
      boluses: days.flatMap((d) => {
        const before = d % 2 === 0 ? 15 : 0
        return [manual(at(d, 12) - before * MINUTE), manual(at(d, 19) - before * MINUTE)]
      }),
    })
    expect(insight(data, 'H3')!.params).toMatchObject({ early: 14, later: 14 })
    expect(outcome(runInsights({ ...data, context: [slow] }), 'H3')).toEqual({
      kind: 'suppressed',
      reason: 'slowAbsorption',
    })
  })

  test('H4 finds rises without carbs, and lowers confidence in meal insights', () => {
    const rises = (d: number, m: number): number =>
      110 + (d % 2 === 0 ? bump(m, 1260, 1300, 1420, 90) : 0) + bump(m, 720, 780, 920, 110)
    const data = input(14, {
      glucose: glucose(14, rises),
      carbs: range(14).map((d) => carbs(at(d, 12))),
      boluses: range(14).map((d) => manual(at(d, 12))),
    })
    expect(insight(data, 'H4')!.params.count).toBe(7)
    expect(insight(data, 'H2')).toMatchObject({ confidence: 'medium' })
    expect(insight(data, 'H2')!.caveats).toContain('missingCarbs')
  })
})

describe('slow absorption', () => {
  const latePeak = (m: number): number => bump(m, 60, 200, 330, 90)

  test('M1 finds late peaks, which are not called unannounced meals', () => {
    const data = mealDays(14, latePeak)
    expect(insight(data, 'M1')!.params).toMatchObject({ count: 14, meals: 14 })
    expect(insight(data, 'H4')).toBeUndefined()
    expect(insight(mealDays(14, (m) => bump(m, 0, 60, 200, 60)), 'M1')).toBeUndefined()
  })

  test('M2 finds an early low with a late high and suppresses H3', () => {
    const curve = (m: number, d: number): number => {
      if (d % 3 !== 0) return 0
      if (m >= 40 && m < 75) return -55
      return m >= 200 && m < 300 ? 100 : 0
    }
    const report = runInsights(mealDays(14, curve))
    expect(report.insights.find((i) => i.ruleId === 'M2')!.params).toMatchObject({ count: 5 })
    expect(outcome(report, 'H3').kind).toBe('suppressed')
  })

  test('does not read a slow dinner as a wrong basal rate', () => {
    const data = input(14, {
      carbs: range(14).map((d) => carbs(at(d, 21), 60)),
      boluses: [
        ...range(14).map((d) => manual(at(d, 21))),
        ...range(14).flatMap((d) => [smb(at(d, 1), 0.6), smb(at(d, 2), 0.6)]),
      ],
    })
    const blocks = (context: readonly HealthContext[]) =>
      runInsights({ ...data, context }).insights.filter((i) => i.ruleId === 'B1' && i.blockStartMin === 0)
    expect(blocks([])).toHaveLength(1)
    expect(blocks([slow])).toHaveLength(0)
  })

  test('keeps extended carbs with their meal', () => {
    const data = mealDays(14, latePeak)
    const extended = range(14).map((d) => carbs(at(d, 13), 20, 3 * HOUR))
    const found = insight({ ...data, carbs: [...data.carbs, ...extended] }, 'M1')
    expect(found!.params).toMatchObject({ meals: 14, alreadyLonger: true })
  })

  test('leaves out meals followed by nausea', () => {
    const data = mealDays(14, latePeak)
    const tags = range(14).map((d) => ({ id: String(d), kind: 'nausea' as const, time: at(d, 13) }))
    expect(outcome(runInsights({ ...data, tags }), 'M1').kind).toBe('notEnoughData')
  })
})

describe('settings', () => {
  test('B1 sees through flat glucose when the loop delivers 30% more than scheduled', () => {
    const data = input(14, { tempBasals: range(14 * 8).map((i) => temp(at(0, i * 3), 1.3)) })
    const found = insight(data, 'B1')
    expect(found!.params).toMatchObject({ direction: 'more', percent: 30, isFlat: true })
  })

  test('B1 counts small automatic boluses as delivered insulin', () => {
    const data = input(14, { boluses: range(14).flatMap((d) => [smb(at(d, 3, 30), 0.5), smb(at(d, 4), 0.5)]) })
    expect(insight(data, 'B1')).toMatchObject({ blockStartMin: 180, blockEndMin: 360 })
  })

  test('B1 leaves out time when the loop still counts carbs as active', () => {
    const data = input(14, {
      tempBasals: range(14 * 8).map((i) => temp(at(0, i * 3), 1.3)),
      loopStatus: loopStatus(14).map((s) => ({ ...s, cob: 12 })),
    })
    expect(outcome(runInsights(data), 'B1')).toEqual({ kind: 'notEnoughData', reason: 'events' })
  })

  test('B1 stays silent when delivery follows the schedule', () => {
    const data = input(14, { boluses: [manual(at(0, 12))] })
    expect(outcome(runInsights(data), 'B1').kind).toBe('noPattern')
  })

  test('B2 finds a steady overnight rise', () => {
    const data = input(14, {
      glucose: glucose(14, (_, m) => (m < 360 ? 100 + m / 6 : 120)),
      carbs: range(14).map((d) => carbs(at(d, 12))),
      boluses: range(14).map((d) => manual(at(d, 12))),
    })
    expect(insight(data, 'B2')!.params).toMatchObject({ direction: 'up', nights: 14 })
  })

  test('T1 reports a shift in total daily dose, but not from missing records', () => {
    const doses = (day: number): number => (day >= 35 ? 1.5 : 1)
    const tempBasals = range(42 * 24).map((i) => temp(at(0, i), doses(Math.floor(i / 24)), 60))
    const data = input(42, { tempBasals })
    expect(insight(data, 'T1')!.params).toMatchObject({ direction: 'up', percent: 50 })
    const lost = input(42, {
      tempBasals: tempBasals.filter((t) => t.time < at(35, 0)),
      loopStatus: loopStatus(35),
    })
    expect(outcome(runInsights(lost), 'T1').kind).toBe('notEnoughData')
    // The loop still reports its status, but its treatments no longer arrive.
    expect(outcome(runInsights({ ...lost, loopStatus: loopStatus(42) }), 'T1').kind).toBe('notEnoughData')
  })

  test('S1 finds glucose rising with site age', () => {
    const events = range(7).map((i) => ({
      time: at(i * 4, 0),
      type: 'siteChange' as const,
      durationMs: 0,
      notes: '',
    }))
    const data = input(28, { events, glucose: glucose(28, (d) => (d % 4 >= 2 ? 165 : 125) + (d % 3)) })
    expect(insight(data, 'S1')!.params).toMatchObject({ sites: 7 })
    expect(insight({ ...data, glucose: glucose(28, (d) => 120 + (d % 3)) }, 'S1')).toBeUndefined()
  })

  const changed = { ...PROFILE, start: at(14, 0), name: 'New', basal: [{ startMin: 0, value: 1.2 }] }

  test('C1 compares the time before and after a profile change', () => {
    const data = input(28, {
      profiles: [PROFILE, changed],
      glucose: glucose(28, (d, m) => (m < (d < 14 ? 500 : 200) + (d % 4) * 20 ? 200 : 120)),
    })
    const found = insight(data, 'C1')
    expect(found!.params).toMatchObject({ profile: 'New', inRangeClear: true, belowClear: false })
    expect(found!.params.inRange).toBeGreaterThan(15)
  })

  test('C1 ignores temporary switches', () => {
    const data = input(28, { profiles: [PROFILE, { ...changed, isTemporary: true }] })
    expect(outcome(runInsights(data), 'C1').kind).toBe('noPattern')
  })

  test('O1 reports time without the loop', () => {
    const gaps = loopStatus(14).filter((s) => new Date(s.time).getUTCHours() >= 4)
    expect(insight(input(14, { loopStatus: gaps }), 'O1')!.params).toMatchObject({ percent: 85, gaps: 13 })
    expect(outcome(runInsights(input(14)), 'O1').kind).toBe('noPattern')
    const off = [{ start: at(3, 0), end: at(6, 0), mode: 'off' as const }]
    expect(insight(input(14, { loopModes: off }), 'O1')!.params.percent).toBe(79)
  })

  test('O1 returns to the last lasting mode when a limited one has run out', () => {
    const loopModes = [
      { start: at(0, 0), end: null, mode: 'open' as const },
      { start: at(7, 0), end: at(7, 1), mode: 'off' as const },
    ]
    expect(insight(input(14, { loopModes }), 'O1')!.params.percent).toBe(0)
  })

  test('O1 does not count time that has not been synced yet', () => {
    const data = input(14, { loopStatus: loopStatus(10), glucose: glucose(10, () => 120) })
    expect(outcome(runInsights(data), 'O1').kind).toBe('noPattern')
  })

  test('P1 reports improvement, but not when lows increased', () => {
    const level = (d: number, m: number): number => (m < (d < 14 ? 480 : 240) + (d % 5) * 15 ? 200 : 120)
    expect(insight(input(28, { glucose: glucose(28, level) }), 'P1')).toBeDefined()
    const withLows = glucose(28, (d, m) => (d >= 14 && m > 1300 && m < 1340 ? 60 : level(d, m)))
    expect(insight(input(28, { glucose: withLows }), 'P1')).toBeUndefined()
  })
})

describe('pregnancy', () => {
  const doses = (rate: (day: number) => number, days = 30) =>
    range(days * 24).map((i) => temp(at(0, i), rate(Math.floor(i / 24)), 60))

  test('N1 reports a fall of 15% and asks for contact the same day', () => {
    const data = input(30, {
      context: [pregnancy(-150, 60)],
      tempBasals: doses((d) => (d >= 27 ? 0.8 : 1)),
    })
    const report = runInsights(data)
    expect(report.insights[0]).toMatchObject({ ruleId: 'N1', category: 'urgent' })
    expect(report.insights[0]!.params).toMatchObject({ percent: 20, contactToday: true })
  })

  test('N1 is worded differently early in pregnancy', () => {
    const data = input(30, {
      context: [pregnancy(-20, 220)],
      tempBasals: doses((d) => (d >= 27 ? 0.8 : 1)),
    })
    expect(insight(data, 'N1')!.params.contactToday).toBe(false)
  })

  test('N1 does not react to a gradual rise', () => {
    const data = input(30, { context: [pregnancy(-150)], tempBasals: doses((d) => 1 + d * 0.03) })
    expect(outcome(runInsights(data), 'N1').kind).toBe('noPattern')
  })

  test('N1 never treats missing uploads as a fall', () => {
    const data = input(30, {
      context: [pregnancy(-150)],
      tempBasals: doses((d) => (d >= 27 ? 0 : 2), 30).filter((t) => t.time < at(27, 0)),
      loopStatus: loopStatus(27),
    })
    expect(outcome(runInsights(data), 'N1')).toEqual({ kind: 'notEnoughData', reason: 'insulin' })
    const withStatus = { ...data, loopStatus: loopStatus(30) }
    expect(outcome(runInsights(withStatus), 'N1')).toEqual({ kind: 'notEnoughData', reason: 'insulin' })
  })

  test('N1 always looks at the latest days, whatever period is shown', () => {
    const data = input(30, {
      period: { startDay: FIRST_DAY, endDay: FIRST_DAY + 13 },
      context: [pregnancy(-150, 60)],
      tempBasals: doses((d) => (d >= 27 ? 0.8 : 1)),
    })
    expect(insight(data, 'N1')!.params).toMatchObject({ percent: 20 })
  })

  test('replaces T1 and requires patterns to be recent', () => {
    const old = glucose(14, lowAt(3, [0, 1, 2, 3]))
    const report = runInsights(input(14, { context: [pregnancy(-100)], glucose: old }))
    expect(outcome(report, 'T1')).toEqual({ kind: 'suppressed', reason: 'pregnancy' })
    expect(outcome(report, 'L1').kind).toBe('noPattern')
  })

  test('ignores data from before a birth', () => {
    const birth: HealthContext = { id: 'b', kind: 'afterBirth', startDay: FIRST_DAY + 8, endDay: null }
    const early = glucose(14, lowAt(3, [1, 3, 5, 7]))
    expect(insight(input(14, { glucose: early }), 'L1')).toBeDefined()
    expect(insight(input(14, { glucose: early, context: [birth] }), 'L1')).toBeUndefined()
  })
})

describe('illness', () => {
  const ill = (from: number, to: number): HealthContext => ({
    id: 'i', kind: 'illness', startDay: FIRST_DAY + from, endDay: FIRST_DAY + to,
  })

  test('leaves days with illness out of patterns', () => {
    const data = input(14, { glucose: glucose(14, lowAt(3, [1, 9, 10, 11])) })
    expect(insight(data, 'L1')!.params).toMatchObject({ days: 4, windowDays: 14 })
    expect(insight({ ...data, context: [ill(9, 11)] }, 'L1')).toBeUndefined()
    expect(insight({ ...data, context: [ill(9, 9)] }, 'L1')!.params).toMatchObject({ days: 3, windowDays: 13 })
  })

  test('does not judge a window that is mostly illness', () => {
    const data = input(14, { context: [ill(0, 11)] })
    expect(outcome(runInsights(data), 'L1')).toEqual({ kind: 'notEnoughData', reason: 'coverage' })
  })
})

describe('whole report', () => {
  test('ranks lows before everything except urgent insights', () => {
    const data = input(14, {
      glucose: glucose(14, (d, m) =>
        m >= 900 && m < 1200 ? 230 : d % 3 === 0 && m >= 200 && m < 230 ? 55 : 120,
      ),
    })
    expect(runInsights(data).insights.map((i) => i.ruleId).slice(0, 2)).toEqual(['L1', 'H1'])
  })
})
