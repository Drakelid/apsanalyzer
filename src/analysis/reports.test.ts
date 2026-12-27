import { describe, expect, test } from 'vitest'
import { treatmentsStoppedAt } from './insulin'
import { analyze, comparePeriods, dayDetail } from './reports'
import { TARGETS } from './targets'
import { at, bump, carbs, FIRST_DAY, glucose, input, manual, patternless, PROFILE, range, smb, steadyBasal, temp } from './testing/builder'
import { createClock, isInPartOfDay } from './time'
import { DAY, HOUR, MINUTE, type HealthContext } from './types'

const period = (from: number, to: number) => ({ startDay: FIRST_DAY + from, endDay: FIRST_DAY + to })

describe('analyze', () => {
  test('reports days, weeks, parts of the day and weekdays', () => {
    const data = input(28, {
      period: period(14, 27),
      glucose: glucose(28, (_, minute) => (minute < 360 ? 200 : 120)),
    })
    const report = analyze(data)
    expect(report.days).toHaveLength(14)
    expect(report.days[0]?.hours[0]).toBe(200)
    expect(report.days[0]?.hours[12]).toBe(120)
    expect(report.weeks.map((w) => w.startDay - FIRST_DAY)).toEqual([14, 21])
    expect(report.blocks.map((b) => [b.id, Math.round(b.metrics!.inRange)])).toEqual([
      ['night', 0], ['morning', 100], ['afternoon', 100], ['evening', 100],
    ])
    expect(report.blocks.every((b) => b.metrics!.coverage > 0.99)).toBe(true)
    expect(report.weekdays).toHaveLength(7)
    expect(report.previous?.inRange).toBeCloseTo(75, 5)
    expect(report.agp[0]?.agp.status).toBe('full')
    expect(report.highs).toHaveLength(14)
    expect(report.latestReading).toBe(at(27, 23, 55))
  })

  test('follows the parts of the day the user has chosen, also past midnight', () => {
    const report = analyze(
      input(14, {
        glucose: glucose(14, (_, minute) => (minute >= 1380 || minute < 300 ? 200 : 120)),
        blockStarts: { night: 1380, morning: 300, afternoon: 720, evening: 1080 },
      }),
    )
    expect(report.blocks.map((b) => Math.round(b.metrics!.inRange))).toEqual([0, 100, 100, 100])
    expect(report.blocks[0]?.metrics?.coverage).toBeCloseTo(1, 2)
  })

  test('splits everything where the targets change, and gives no mixed comparison', () => {
    const report = analyze(
      input(28, {
        period: period(14, 27),
        glucose: glucose(28, () => 160),
        context: [
          { id: 'p', kind: 'pregnancy', startDay: FIRST_DAY + 21, endDay: null, diabetesType: 'type1', dueDay: null },
        ],
      }),
    )
    expect(report.parts.map((p) => Math.round(p.metrics!.inRange))).toEqual([100, 0])
    expect(report.agp).toHaveLength(2)
    expect(report.previous).toBeNull()
    expect(report.weeks.map((w) => w.metrics === null)).toEqual([false, false])
  })

  test('counts very low glucose over the whole period, also when the targets change', () => {
    const targets = [{ startDay: FIRST_DAY + 13, endDay: null, targets: TARGETS.highRisk }]
    const data = input(14, { targets, glucose: glucose(14, (day) => (day < 7 ? 50 : 120)) })
    expect(analyze(data).veryLow?.percent).toBeCloseTo(50, 5)
  })

  test('describes meals by period and never mixes slow and ordinary ones', () => {
    const data = input(10, {
      period: period(0, 9),
      glucose: glucose(10, (_, minute) => 110 + bump(minute, 480, 540, 700, 60)),
      carbs: range(10).map((d) => carbs(at(d, 8))),
      boluses: range(10).map((d) => manual(at(d, 8))),
      tags: [{ id: 's', kind: 'slowMeal', time: at(3, 8) }],
    })
    const report = analyze(data)
    expect(report.meals.map((m) => [m.period, m.slow, m.meals])).toEqual([
      ['breakfast', false, 9], ['breakfast', true, 1],
    ])
    const [breakfast] = report.meals
    expect(breakfast?.rise).toBeCloseTo(60, 0)
    expect(breakfast?.peakAfterMin).toBe(60)
    expect(breakfast?.at60).toBeCloseTo(170, 0)
    expect(breakfast?.curve[0]).toBeCloseTo(0, 0)
    expect(breakfast?.curve[4]).toBeGreaterThan(50)
  })

  test('bases meal figures on meals that stand alone, when there are enough of them', () => {
    // Every breakfast rises by 60, but the first two are followed by an early lunch and rise by 120.
    const data = (days: number) => input(days, {
      period: period(0, days - 1),
      glucose: glucose(days, (day, minute) => 110 + bump(minute, 480, 540, 700, day < 2 ? 120 : 60)),
      carbs: range(days).flatMap((d) => (d < 2 ? [carbs(at(d, 8)), carbs(at(d, 11))] : [carbs(at(d, 8))])),
    })
    const [enough] = analyze(data(5)).meals
    expect(enough).toMatchObject({ meals: 5, measured: 3, untilNextMeal: false })
    expect(enough?.rise).toBeCloseTo(60, 0)
    const [tooFew] = analyze(data(3)).meals
    expect(tooFew).toMatchObject({ meals: 3, measured: 3, untilNextMeal: true })
  })

  test('uses the meal periods the user has chosen', () => {
    const report = analyze(
      input(3, {
        period: period(0, 2),
        carbs: [carbs(at(0, 11))],
        mealStarts: { breakfast: 300, lunch: 720, dinner: 960, night: 1320 },
      }),
    )
    expect(report.mealList.map((m) => m.period)).toEqual(['breakfast'])
  })

  test('compares delivered with scheduled basal by hour', () => {
    const report = analyze(
      input(14, {
        tempBasals: range(14 * 24).map((h) => temp(at(0, h), h % 24 < 6 ? 2 : 1, 60)),
        boluses: range(14).map((d) => smb(at(d, 3), 0.5)),
      }),
    )
    expect(report.basalHours[3]).toEqual({ hour: 3, delivered: 2, scheduled: 1, smb: 0.5 })
    expect(report.basalHours[12]).toMatchObject({ delivered: 1, scheduled: 1 })
    expect(report.insulin.filter((d) => d.complete).every((d) => Math.abs(d.total - 30.5) < 0.01)).toBe(true)
  })

  test('spreads an extended bolus over the time it is delivered', () => {
    const report = analyze(
      input(14, {
        tempBasals: range(14 * 24).map((h) => temp(at(0, h), 1, 60)),
        boluses: [{ ...manual(at(5, 22), 4), durationMs: 4 * HOUR }],
      }),
    )
    const manualOn = (day: number) => report.insulin.find((d) => d.day === FIRST_DAY + day)?.manual
    expect([manualOn(5), manualOn(6), manualOn(7)]).toEqual([2, 2, 0])
  })

  test('counts 10.0 mmol/L as in range, whatever the rounding of the conversion', () => {
    const report = analyze(input(14, { glucose: glucose(14, () => 10 * 18.0182) }))
    expect(report.parts[0]?.metrics?.inRange).toBe(100)
  })

  test('lists profile changes but not temporary switches', () => {
    const changed = { ...PROFILE, start: at(8, 9), basal: [{ startMin: 0, value: 1.2 }] }
    const temporary = { ...PROFILE, start: at(5, 9), basal: [{ startMin: 0, value: 0.8 }], isTemporary: true }
    const report = analyze(input(14, { profiles: [PROFILE, temporary, { ...PROFILE, start: at(5, 11) }, changed] }))
    expect(report.profileChanges.map((c) => c.day)).toEqual([FIRST_DAY + 8])
  })

  test('copes with no data at all', () => {
    const report = analyze(input(14, { glucose: [], loopStatus: [], profiles: [] }))
    expect(report.parts[0]?.metrics).toBeNull()
    expect(report.latestReading).toBeNull()
    expect(report.available).toEqual([])
    expect(report.insights.insights).toEqual([])
    expect(report.insights.results.filter((r) => r.outcome.kind === 'noPattern').map((r) => r.ruleId))
      // Neither rule depends on missing data here: no pregnancy, and no profile change.
      .toEqual(['N1'])
  })

  test('marks a possible compression low', () => {
    const report = analyze(
      input(14, {
        glucose: glucose(14, (day, minute) => (day === 5 && minute >= 180 && minute < 210 ? 55 : 110)),
        tempBasals: steadyBasal(14),
      }),
    )
    expect(report.lows).toHaveLength(1)
    expect(report.lows[0]?.possibleCompression).toBe(true)
  })
})

describe('comparePeriods', () => {
  const data = input(28, {
    period: period(14, 27),
    glucose: glucose(28, (day, minute) => (minute < (day < 14 ? 480 : 120) + day * 3 ? 220 : 120)),
  })

  test('shows a clear difference', () => {
    const result = comparePeriods(data, period(0, 13), period(14, 27))
    if (result.kind !== 'ok') throw new Error(result.kind)
    const inRange = result.metrics.find((m) => m.key === 'inRange')
    expect(inRange?.difference).toBeGreaterThan(15)
    expect(inRange?.isClear).toBe(true)
    expect(result.pregnancyWarning).toBe(false)
  })

  test('warns that pregnancy itself changes insulin needs', () => {
    const context: readonly HealthContext[] = [
      { id: 'p', kind: 'pregnancy', diabetesType: 'type1', startDay: FIRST_DAY - 100, endDay: null, dueDay: null },
    ]
    const result = comparePeriods({ ...data, context }, period(0, 13), period(14, 27))
    expect(result.kind === 'ok' ? result.pregnancyWarning : result).toEqual(true)
  })

  test('says when chance could explain the difference', () => {
    const same = patternless(28, 5)
    const result = comparePeriods(same, period(0, 13), period(14, 27))
    if (result.kind !== 'ok') throw new Error(result.kind)
    expect(result.metrics.some((m) => !m.isClear)).toBe(true)
  })

  test('refuses periods with different targets or too little data', () => {
    const targets = [{ startDay: FIRST_DAY + 14, endDay: null, targets: TARGETS.pregnancyOther }]
    expect(comparePeriods({ ...data, targets }, period(0, 13), period(14, 27)).kind).toBe('differentTargets')
    expect(comparePeriods({ ...data, targets }, period(0, 20), period(21, 27)).kind).toBe('differentTargets')
    expect(comparePeriods(data, period(-20, -10), period(14, 27)).kind).toBe('notEnoughData')
    expect(comparePeriods(data, period(0, 1), period(14, 27)).kind).toBe('notEnoughData')
  })
})

describe('dayDetail', () => {
  test('holds only what belongs to the day', () => {
    const data = input(5, {
      period: period(0, 4),
      boluses: [manual(at(2, 8)), manual(at(3, 8))],
      carbs: [carbs(at(2, 8))],
      tempBasals: [temp(at(1, 23), 2, 120)],
      tempTargets: [{ time: at(1, 23, 30), durationMs: HOUR, low: 140, high: 140 }],
      events: [{ time: at(2, 9), type: 'siteChange', durationMs: 0, notes: '' }],
    })
    const detail = dayDetail(data, FIRST_DAY + 2)
    expect(detail.samples).toHaveLength(288)
    expect(detail.boluses).toHaveLength(1)
    expect(detail.meals).toHaveLength(1)
    expect(detail.events).toHaveLength(1)
    expect(detail.tempTargets).toHaveLength(1)
    expect(detail.basal[0]).toMatchObject({ start: at(2, 0), end: at(2, 1), delivered: 2, scheduled: 1 })
    expect(detail.basal[detail.basal.length - 1]?.end).toBe(at(3, 0))
    expect(detail.metrics?.inRange).toBe(100)
  })

  test('shows a low that passes midnight on both days', () => {
    const data = input(5, {
      period: period(0, 4),
      glucose: glucose(5, (d, m) => ((d === 1 && m >= 1430) || (d === 2 && m < 30) ? 60 : 120)),
    })
    for (const day of [1, 2]) {
      expect(dayDetail(data, FIRST_DAY + day).lows).toMatchObject([{ start: at(1, 23, 50), end: at(2, 0, 30) }])
    }
    expect(analyze({ ...data, period: period(2, 4) }).lows).toHaveLength(1)
  })
})

describe('when insulin and carbs stop arriving', () => {
  const stopped = at(5, 14)
  const data = input(10, {
    period: period(0, 9),
    tempBasals: range(5 * 24 + 14).map((h) => temp(at(0, h), 1.5, 60)),
    carbs: [carbs(at(5, 12))],
  })

  test('the schedule is not shown as delivered insulin', () => {
    const after = dayDetail(data, FIRST_DAY + 7)
    expect(after.basal).toEqual([])
    expect(after.insulin).toMatchObject({ basal: null, total: 0, complete: false })
    const last = dayDetail(data, FIRST_DAY + 5)
    expect(last.basal.at(-1)?.end).toBe(stopped)
    expect(last.insulin?.basal).toBeCloseTo(14 * 1.5)
    expect(dayDetail(data, FIRST_DAY + 4).insulin).toMatchObject({ basal: 36, complete: true })
  })

  test('the time is known, but only when glucose goes on without them', () => {
    expect(treatmentsStoppedAt(data)).toEqual({ insulin: at(5, 13), carbs: at(5, 12) })
    // Carbs can come from another source, or be entered by hand.
    expect(treatmentsStoppedAt({ ...data, carbs: [carbs(at(9, 12))] })).toEqual({ insulin: at(5, 13), carbs: null })
    expect(treatmentsStoppedAt({ ...data, boluses: [manual(at(9, 12))] })).toBeNull()
    expect(treatmentsStoppedAt({ ...data, glucose: glucose(6, () => 120) })).toBeNull()
    expect(treatmentsStoppedAt(input(10))).toBeNull()
  })

  test('a long temporary basal that was cancelled does not hide the stop', () => {
    const cancelled = [temp(at(0, 0), 1, 9 * 1440), temp(at(5, 13), 0, 0)]
    expect(dayDetail({ ...data, tempBasals: cancelled }, FIRST_DAY + 7).basal).toEqual([])
  })

  test('hours without records around midnight make both days incomplete', () => {
    const missing = (hour: number): boolean => hour >= 2 * 24 + 20 && hour < 3 * 24 + 4
    const temps = steadyBasal(10).filter((_, hour) => !missing(hour))
    const complete = [1, 2, 3, 4].map((d) => dayDetail({ ...data, tempBasals: temps }, FIRST_DAY + d).insulin?.complete)
    expect(complete).toEqual([true, false, false, true])
  })

  test('a day of scheduled basal with only a few boluses is still shown', () => {
    const pump = input(4, { period: period(0, 3), boluses: range(12).map((i) => manual(at(0, 8 + i * 8))) })
    expect(dayDetail(pump, FIRST_DAY + 2).insulin?.basal).toBeCloseTo(24)
  })
})

describe('local time', () => {
  test('keeps patterns at the same local hour through daylight saving time', () => {
    const change = at(7, 1)
    const clock = createClock([{ from: 0, offsetMin: 60 }, { from: change, offsetMin: 120 }])
    expect(clock.dayStart(FIRST_DAY + 7)).toBe(at(6, 23))
    expect(clock.dayStart(FIRST_DAY + 8)).toBe(at(7, 22))
    // The day of the change has 23 hours.
    expect(clock.dayStart(FIRST_DAY + 8) - clock.dayStart(FIRST_DAY + 7)).toBe(23 * HOUR)
    expect(clock.minuteOf(change - MINUTE)).toBe(119)
    expect(clock.minuteOf(change)).toBe(180)
    expect(clock.dayStart(FIRST_DAY + 10) - clock.dayStart(FIRST_DAY + 9)).toBe(DAY)
  })

  test('changes the scheduled basal at the right local time on such a day', () => {
    const data = input(10, {
      offsets: [{ from: 0, offsetMin: 60 }, { from: at(7, 1), offsetMin: 120 }],
      profiles: [{ ...PROFILE, basal: [{ startMin: 0, value: 1 }, { startMin: 360, value: 2 }] }],
      tempBasals: range(10).map((day) => temp(at(day, 0), 1, 30)),
    })
    const higher = dayDetail(data, FIRST_DAY + 7).basal.find((b) => b.scheduled === 2)
    // 06:00 local time is 04:00 UTC once the clock has been moved forward.
    expect(higher?.start).toBe(at(7, 4))
  })

  test('understands parts of the day that pass midnight', () => {
    expect([1430, 10, 600].map((m) => isInPartOfDay(m, 1320, 360))).toEqual([true, true, false])
  })
})
