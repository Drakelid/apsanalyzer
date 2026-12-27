import { describe, expect, test } from 'vitest'
import { partsOfDay, runInsights } from './engine'
import { analyze } from './reports'
import { at, bump, carbs, FIRST_DAY, glucose, input, loopStatus, manual, PROFILE, range, smb, steadyBasal, temp } from './testing/builder'
import { insight, lowAt, mealDays, outcome } from './testing/rules'
import { HOUR, MINUTE, type AnalysisInput, type HealthContext, type LoopModeSegment } from './types'

/** Situations where a wrong or missing insight could harm someone. One test for each that was found. */

/** Before the first of these, it is not known whether food is recorded, so the first night does not count. */
const noon = range(14).map((d) => carbs(at(d, 12)))

describe('possible false lows', () => {
  const night = (curve: (minute: number) => number): AnalysisInput =>
    input(14, { glucose: glucose(14, (d, m) => (d === 5 ? curve(m) : 120)), tempBasals: steadyBasal(14) })
  const isMarked = (data: AnalysisInput): boolean | undefined => analyze(data).lows[0]?.possibleCompression
  const sharp = night((m) => (m >= 180 && m < 210 ? 55 : 120))

  test('marks a short, sharp low with little insulin active', () => {
    expect(isMarked(sharp)).toBe(true)
  })

  test('does not mark a slow fall, however deep it ends', () => {
    // One mg/dL per minute down to 50, and just as slowly up again.
    expect(isMarked(night((m) => Math.min(120, 50 + Math.abs(m - 200))))).toBe(false)
  })

  test('does not mark a low that was treated or that the loop had seen coming', () => {
    expect(isMarked({ ...sharp, carbs: [carbs(at(5, 3, 15), 15)] })).toBe(false)
    const reduced = steadyBasal(14).map((t) => (t.time === at(5, 2) ? { ...t, rate: 0 } : t))
    expect(isMarked({ ...sharp, tempBasals: reduced })).toBe(false)
  })

  test('does not mark a low when active insulin is high or unknown', () => {
    expect(isMarked({ ...sharp, loopStatus: loopStatus(14).map((s) => ({ ...s, iob: 2 })) })).toBe(false)
    expect(isMarked({ ...sharp, loopStatus: [] })).toBe(false)
  })

  test('does not mark a low when insulin records are missing', () => {
    expect(isMarked({ ...sharp, tempBasals: [] })).toBe(false)
    expect(isMarked({ ...sharp, tempBasals: sharp.tempBasals.filter((t) => t.time < at(3, 0)) })).toBe(false)
  })

  test('counts the lows that the user has left out', () => {
    const tags = [{ id: 'a', kind: 'ignoreLow' as const, time: at(5, 3, 5) }]
    expect(analyze(sharp).ignoredLows).toBe(0)
    expect(analyze({ ...sharp, tags }).ignoredLows).toBe(1)
  })
})

describe('when the upload of insulin and loop data has stopped', () => {
  const until = <T extends { readonly time: number }>(items: readonly T[]): readonly T[] =>
    items.filter((i) => i.time < at(8, 0))
  const stoppedData = (overrides: Partial<AnalysisInput> = {}): AnalysisInput =>
    input(14, { tempBasals: until(steadyBasal(14)), carbs: until(noon), loopStatus: until(loopStatus(14)), ...overrides })

  test('the loop is not reported as not running', () => {
    expect(outcome(runInsights(stoppedData()), 'O1').kind).toBe('noPattern')
    // For less than a day, it can just as well be the loop that has stopped.
    const recent = stoppedData({ glucose: glucose(9, () => 120), asOf: at(9, 0) })
    expect(analyze(recent).loopShare).toBeLessThan(0.9)
  })

  test('rises in that time are not called meals without carbs', () => {
    const rises = glucose(14, (d, m) => 110 + (d >= 8 ? bump(m, 1260, 1300, 1420, 90) : 0))
    expect(insight(stoppedData({ glucose: rises }), 'H4')).toBeUndefined()
    expect(insight(stoppedData({ glucose: rises, tempBasals: steadyBasal(14) }), 'H4')).toBeDefined()
  })

  test('nights in that time say nothing about basal', () => {
    const rising = glucose(14, (_, m) => (m < 360 ? 100 + m / 6 : 120))
    expect(insight(stoppedData({ glucose: rising, carbs: noon }), 'B2')!.params.eligible).toBe(7)
  })

  test('lows in that time do not count as lows without a correction', () => {
    const boluses = [2, 4, 6].map((d) => manual(at(d, 1), 2))
    const data = stoppedData({ glucose: glucose(14, lowAt(3, [2, 4, 6, 9, 10, 11, 12, 13])), boluses })
    expect(insight(data, 'L1')!.factors).toContainEqual({ id: 'correction', count: 3, total: 3 })
  })
})

describe('recurring lows', () => {
  test('state how deep they were, and ask for contact when very low ones repeat', () => {
    const lowTo = (values: Readonly<Record<number, number>>) =>
      insight(input(14, { glucose: glucose(14, (d, m) => (m >= 200 && m < 240 ? (values[d] ?? 120) : 120)) }), 'L1')!
    const deep = lowTo({ 2: 65, 5: 44, 9: 50 })
    expect(deep.params).toMatchObject({ lowest: 44, veryLowDays: 2 })
    expect(deep).toMatchObject({ lowest: 44, safetyNotes: ['veryLow'] })
    expect(lowTo({ 2: 65, 5: 50, 9: 66 }).safetyNotes).toEqual([])
  })

  const lowsAt = (minutes: Readonly<Record<number, number>>): AnalysisInput =>
    input(14, {
      glucose: glucose(14, (d, m) => {
        const start = minutes[d]
        return start !== undefined && m >= start && m < start + 30 ? 58 : 120
      }),
    })

  test('are found on both sides of a block edge', () => {
    const found = insight(lowsAt({ 1: 150, 4: 160, 8: 190, 11: 200 }), 'L1')!
    expect(found.params).toMatchObject({ days: 4 })
    expect(found.blockStartMin).toBeLessThanOrEqual(150)
    expect(found.blockEndMin).toBeGreaterThan(200)
  })

  test('are found around midnight, where one night is not counted as two', () => {
    const found = insight(lowsAt({ 1: 1400, 4: 10, 8: 1405, 11: 20 }), 'L1')!
    expect(found.params).toMatchObject({ days: 4 })
    expect(partsOfDay(found)).toHaveLength(2)
    // Late on day 1 and early on day 2 are the same night.
    expect(insight(lowsAt({ 1: 1400, 2: 10, 8: 1405, 9: 20 }), 'L1')).toBeUndefined()
  })

  test('are not said to be absent at hours without data', () => {
    const data = input(14, { glucose: glucose(14, (d, m) => (m < 360 && d < 10 ? null : 120)) })
    expect(outcome(runInsights(data), 'L1')).toEqual({ kind: 'noPattern', unseen: [{ from: 0, to: 360 }] })
    expect(outcome(runInsights(data), 'H1')).toEqual({ kind: 'noPattern', unseen: [{ from: 0, to: 360 }] })
  })
})

describe('lows after meals', () => {
  const early = (d: number, m: number): number => (d % 3 === 0 && m >= 780 && m < 815 ? 58 : 120)

  test('are found in the first two hours as well', () => {
    const data = input(14, { glucose: glucose(14, early), carbs: noon, boluses: noon.map((c) => manual(c.time)) })
    expect(insight(data, 'L2')!.params).toMatchObject({ count: 5, meals: 14 })
  })

  test('are not hidden by a large snack against the low', () => {
    const snacks = range(5).map((i) => carbs(at(i * 3, 13, 10), 35))
    const data = input(14, { glucose: glucose(14, early), carbs: [...noon, ...snacks] })
    expect(insight(data, 'L2')!.params).toMatchObject({ count: 5, meals: 14 })
  })
})

describe('one low, one meal', () => {
  const meals = (hours: readonly number[], grams = 50) => range(14).flatMap((d) => hours.map((h) => carbs(at(d, 0, h * 60), grams)))
  const low = (from: number, every: number) => (d: number, m: number): number => (d % every === 0 && m >= from && m < from + 30 ? 58 : 120)

  test('L2 counts a low only for the latest meal before it', () => {
    const data = input(14, { glucose: glucose(14, low(1010, 2)), carbs: meals([12, 16.2]) })
    expect(insight(data, 'L2')!.params).toMatchObject({ count: 7, meals: 28 })
    expect(insight(data, 'L2')!.params.averageHours).toBeLessThan(1)
  })

  test('a real meal after a snack against a low still ends the first one', () => {
    const snacks = [0, 5, 10].map((d) => carbs(at(d, 13, 10), 35))
    const data = input(14, { glucose: glucose(14, low(780, 5)), carbs: [...meals([12, 14]), ...snacks] })
    const first = analyze(data).mealList.filter((m) => m.minute === 720)
    expect(first).toHaveLength(14)
    expect(first.some((m) => m.clean)).toBe(false)
  })
})

describe('high glucose', () => {
  test('on different days in neighbouring blocks is not one long pattern', () => {
    const data = input(14, {
      glucose: glucose(14, (d, m) => {
        const isHigh = d % 2 === 1 ? m >= 360 && m < 540 : m >= 540 && m < 720
        return isHigh ? 220 : 120
      }),
    })
    const highs = runInsights(data).insights.filter((i) => i.ruleId === 'H1')
    expect(highs.map((i) => [i.blockStartMin, i.blockEndMin])).toEqual([[360, 540], [540, 720]])
    expect(highs.map((i) => i.params.days)).toEqual([7, 7])
  })

  test('is not taken to last through a gap in the data', () => {
    const data = input(14, {
      glucose: glucose(14, (d, m) => {
        if (d === 3 && m >= 610 && m < 800) return null
        if (d === 3 && ((m >= 600 && m < 610) || (m >= 800 && m < 810))) return 280
        return m >= 540 && m < 900 ? 220 : 120
      }),
    })
    expect(insight(data, 'H1')!.safetyNotes).toEqual([])
  })

  const highTo = (value: number) =>
    insight(input(14, { glucose: glucose(14, (_, m) => (m >= 540 && m < 900 ? value : 120)) }), 'H1')!

  test('that is very high for hours comes with advice on ketones and the infusion site', () => {
    expect(highTo(280).safetyNotes).toEqual(['ketones'])
    expect(highTo(280).topics).toContain('insulinDelivery')
    expect(highTo(220).safetyNotes).toEqual([])
  })

  test('counts each day once over joined blocks, and only days with data', () => {
    const data = input(14, {
      glucose: glucose(14, (d, m) => (m < 540 || m >= 900 ? 120 : d < 3 ? null : 220)),
    })
    expect(insight(data, 'H1')).toMatchObject({ blockStartMin: 540, blockEndMin: 900 })
    expect(insight(data, 'H1')!.params).toMatchObject({ days: 11, windowDays: 11 })
  })

  test('keeps its advice when it is shown together with lows', () => {
    const data = input(14, {
      glucose: glucose(14, (d, m) => (m >= 180 && m < 360 ? (d % 3 === 0 && m < 220 ? 58 : 290) : 120)),
    })
    expect(insight(data, 'L1')!.safetyNotes).toContain('ketones')
  })

  test('after a meal is not blamed on the low before it', () => {
    const curve = (d: number, m: number): number =>
      d % 3 !== 0 ? 120 : m >= 600 && m < 630 ? 58 : m >= 660 && m < 780 ? 210 : 120
    const data = input(14, { glucose: glucose(14, curve) })
    expect(insight(data, 'L3')).toBeDefined()
    const meals = range(5).map((i) => carbs(at(i * 3, 10, 45), 60))
    expect(insight({ ...data, carbs: meals }, 'L3')).toBeUndefined()
  })
})

describe('time without insulin', () => {
  const stopped = (hours: number): readonly LoopModeSegment[] => [
    { start: at(0, 0), end: null, mode: 'closed' },
    { start: at(6, 2), end: at(6, 2 + hours), mode: 'noInsulin' },
  ]

  test('is reported when it lasts for hours, even if the loop ran well otherwise', () => {
    const found = insight(input(14, { loopModes: stopped(3) }), 'O1')!
    expect(found).toMatchObject({ safetyNotes: ['ketones'], caveats: [] })
    expect(found.params).toMatchObject({ stoppedHours: 3 })
    expect(insight(input(14, { loopModes: stopped(1) }), 'O1')).toBeUndefined()
  })

  test('is reported without loop status, and when it was renewed every hour', () => {
    const found = insight(input(14, { loopModes: stopped(5), loopStatus: [] }), 'O1')!
    expect(found).toMatchObject({ safetyNotes: ['ketones'], params: { percent: null, stoppedHours: 5, isStopped: true } })
    const renewed = [2, 3, 4].map((h) => ({ start: at(6, h), end: at(6, h + 1), mode: 'noInsulin' as const }))
    expect(insight(input(14, { loopModes: renewed }), 'O1')!.params).toMatchObject({ stoppedHours: 3 })
  })

  test('is seen in a gap that began before the window', () => {
    const status = loopStatus(28).filter((s) => s.time < at(13, 20) || s.time > at(14, 8))
    const data = input(28, { loopStatus: status, glucose: glucose(28, (d, m) => (d === 14 && m < 480 ? 300 : 120)) })
    expect(insight(data, 'O1')).toMatchObject({ safetyNotes: ['ketones'] })
    expect(insight(data, 'O1')!.params.longestHours).toBeCloseTo(8, 0)
  })

  test('is suspected when a long gap in the records comes with very high glucose', () => {
    const status = loopStatus(14).filter((s) => s.time < at(6, 2) || s.time > at(6, 6))
    const calm = input(14, { loopStatus: status })
    const high = { ...calm, glucose: glucose(14, (d, m) => (d === 6 && m > 200 && m < 420 ? 300 : 120)) }
    expect(insight(calm, 'O1')).toBeUndefined()
    expect(insight(high, 'O1')!.safetyNotes).toEqual(['ketones'])
  })

  test('is not described as the loop reducing basal', () => {
    const days = [2, 5, 8, 11]
    const data = input(14, {
      glucose: glucose(14, lowAt(3, days)),
      tempBasals: days.map((d) => temp(at(d, 1), 0)),
    })
    const loopModes = days.map((d) => ({ start: at(d, 1), end: at(d, 4), mode: 'noInsulin' as const }))
    const factors = (input: AnalysisInput) => insight(input, 'L1')!.factors.map((f) => f.id)
    expect(factors(data)).toContain('basalReduced')
    expect(factors({ ...data, loopModes })).not.toContain('basalReduced')
  })
})

describe('settings', () => {
  const more = range(14 * 8).map((i) => temp(at(0, i * 3), 1.3))

  test('B1 needs recorded carbs, because food that was not entered looks the same', () => {
    expect(outcome(runInsights(input(14, { tempBasals: more })), 'B1')).toEqual({ kind: 'notEnoughData', reason: 'carbs' })
    const few = input(14, { tempBasals: more, carbs: noon.slice(0, 4) })
    expect(outcome(runInsights(few), 'B1')).toEqual({ kind: 'notEnoughData', reason: 'events' })
  })

  test('B1 says when the loop was correcting highs', () => {
    const data = input(14, { tempBasals: more, carbs: noon })
    expect(insight(data, 'B1')!.caveats).not.toContain('loopCorrecting')
    expect(insight(data, 'B1')!.params).toMatchObject({ typical: 120, days: 13, eligible: 13 })
    const high = insight({ ...data, glucose: glucose(14, () => 210) }, 'B1')!
    expect(high.caveats).toContain('loopCorrecting')
  })

  test('says when the loop mode is only assumed', () => {
    const data = input(14, { tempBasals: more, carbs: noon })
    const loopModes = [{ start: at(-90, 0), end: null, mode: 'closed' as const }]
    expect(insight(data, 'B1')!.caveats).toContain('unknownMode')
    expect(insight({ ...data, loopModes }, 'B1')!.caveats).not.toContain('unknownMode')
  })

  test('B2 does not take the correction of a high for basal drift', () => {
    const falling = (from: number) =>
      input(14, {
        glucose: glucose(14, (_, m) => (m < 360 ? from - m / 6 : from - 60)),
        carbs: noon,
        boluses: noon.map((c) => manual(c.time)),
      })
    expect(insight(falling(170), 'B2')!.params).toMatchObject({ direction: 'down' })
    expect(outcome(runInsights(falling(240)), 'B2').kind).toBe('notEnoughData')
  })

  test('B2 ends at six in the morning also when the clocks change', () => {
    // Summer time begins at 01:00 UTC on day 27, so that night is an hour shorter.
    const offsets = [{ from: 0, offsetMin: 60 }, { from: at(27, 1), offsetMin: 120 }]
    const data = input(28, { offsets, carbs: range(28).map((d) => carbs(at(d, 12))), boluses: range(28).map((d) => manual(at(d, 12))),
      glucose: glucose(28, (_, m) => 100 + Math.min(360, (m + 60) % 1440) / 6) })
    const nights = insight({ ...data, period: { startDay: FIRST_DAY + 14, endDay: FIRST_DAY + 27 } }, 'B2')!.evidence
    expect((nights.at(-1)!.end - nights.at(-1)!.start) / HOUR).toBe(5)
  })

  test('C1 only compares with days since the change before', () => {
    const profile = (day: number, value: number) => ({ ...PROFILE, start: at(day, 0), basal: [{ startMin: 0, value }] })
    const data = input(28, { profiles: [PROFILE, profile(6, 1.1), profile(16, 1.2)] })
    expect(insight(data, 'C1')!.params).toMatchObject({ daysBefore: 9 })
    const close = input(28, { profiles: [PROFILE, profile(12, 1.1), profile(16, 1.2)] })
    expect(outcome(runInsights(close), 'C1')).toEqual({ kind: 'notEnoughData', reason: 'days' })
  })
})

describe('good news', () => {
  const level = (d: number, m: number): number => (m < (d < 14 ? 480 : 240) + (d % 5) * 15 ? 200 : 120)
  const improved = (low: (d: number, m: number) => number | null) =>
    insight(input(28, { glucose: glucose(28, (d, m) => low(d, m) ?? level(d, m)) }), 'P1')

  test('is not given when lows became deeper or more frequent, though not longer', () => {
    const lowFor = (d: number, m: number, minutes: number, value: number): number | null =>
      m >= 1200 && m < 1200 + minutes && d % 2 === 0 ? value : null
    expect(improved((d, m) => lowFor(d, m, d < 14 ? 40 : 20, 65))).toBeDefined()
    expect(improved((d, m) => lowFor(d, m, d < 14 ? 40 : 20, d < 14 ? 65 : 45))).toBeUndefined()
    const often = (d: number, m: number): number | null =>
      d < 14 ? lowFor(d, m, 60, 65) : m >= 1200 && m < 1220 ? 65 : null
    expect(improved(often)).toBeUndefined()
  })

  test('is not given while there are more lows than the goal allows', () => {
    const many = (d: number, m: number): number | null => (m >= 1200 && m < (d < 14 ? 1320 : 1290) ? 65 : null)
    expect(improved(many)).toBeUndefined()
  })
})

describe('bolus timing', () => {
  test('is not praised when early boluses were followed by more lows', () => {
    const hours = [12, 19]
    const data = (lowDays: readonly number[]) =>
      input(14, {
        glucose: glucose(14, (d, m) => {
          if (lowDays.includes(d) && m >= 13 * 60 && m < 13 * 60 + 30) return 58
          return 110 + hours.reduce((sum, h) => sum + bump(m, h * 60, h * 60 + 60, h * 60 + 200, d % 2 === 0 ? 30 : 70), 0)
        }),
        carbs: range(14).flatMap((d) => hours.map((h) => carbs(at(d, h)))),
        boluses: range(14).flatMap((d) => hours.map((h) => manual(at(d, h) - (d % 2 === 0 ? 15 : 0) * MINUTE))),
      })
    expect(insight(data([]), 'H3')!.params).toMatchObject({ earlyLows: 0, laterLows: 0 })
    expect(outcome(runInsights(data([2, 6])), 'H3')).toEqual({ kind: 'suppressed', reason: 'moreLows' })
    expect(insight(data([3, 7]), 'H3')!.params).toMatchObject({ earlyLows: 0, laterLows: 2 })
  })
})

describe('counting', () => {
  test('E1 counts a low once when two sessions came before it', () => {
    const days = [1, 4]
    const events = days.flatMap((d) =>
      [14, 17].map((hour) => ({ time: at(d, hour), type: 'exercise' as const, durationMs: HOUR, notes: '' })),
    )
    // Four hits if each low counted for both sessions, which would be enough for a pattern.
    const data = input(14, { glucose: glucose(14, lowAt(21, days)), events })
    expect(outcome(runInsights(data), 'E1')).toEqual({ kind: 'noPattern' })
  })

  test('M2 measures from the bolus, also when it came before the meal', () => {
    const curve = (m: number, d: number): number => {
      if (d % 3 !== 0) return 0
      if (m >= -15 && m < 20) return -55
      return m >= 200 && m < 300 ? 100 : 0
    }
    const data = { ...mealDays(14, curve), boluses: range(14).map((d) => manual(at(d, 11, 20))) }
    expect(insight(data, 'M2')!.params).toMatchObject({ count: 5, meals: 14, lowAfterMin: 25 })
  })

  test('warns about time spent very low in the latest days, whatever period is shown', () => {
    const data = input(90, {
      period: { startDay: FIRST_DAY, endDay: FIRST_DAY + 89 },
      glucose: glucose(90, (d, m) => (d >= 80 && m < 45 ? 48 : 120)),
    })
    const { veryLow } = analyze(data)
    expect(veryLow?.isLatest).toBe(true)
    expect(veryLow?.percent).toBeGreaterThan(2)
  })

  test('says when many of the lows came with a new sensor, or in data with gaps', () => {
    const events = [{ time: at(4, 1), type: 'sensorChange' as const, durationMs: 0, notes: '' }]
    const lows = glucose(14, lowAt(3, [1, 4, 9]))
    expect(insight(input(14, { glucose: lows, events }), 'L1')!.caveats).toContain('newSensor')
    expect(insight(input(14, { glucose: lows }), 'L1')!.caveats).not.toContain('newSensor')
    const gaps = input(14, { glucose: lows.filter((r) => (r.time / HOUR) % 24 < 19) })
    expect(insight(gaps, 'L1')!.caveats).toContain('coverage')
  })

  test('gives illness as the reason when it leaves too few days', () => {
    const context: readonly HealthContext[] = [{ id: 'i', kind: 'illness', startDay: FIRST_DAY + 2, endDay: null }]
    expect(outcome(runInsights(input(14, { context })), 'L1')).toEqual({ kind: 'notEnoughData', reason: 'illness' })
    const sparse = input(14, { context, glucose: glucose(14, (_, m) => (m < 600 ? 120 : null)) })
    expect(outcome(runInsights(sparse), 'L1')).toEqual({ kind: 'notEnoughData', reason: 'coverage' })
  })

  test('B1 still counts automatic boluses in its difference', () => {
    const data = input(14, { carbs: noon, boluses: range(14).flatMap((d) => [smb(at(d, 3, 30), 0.5), smb(at(d, 4), 0.5)]) })
    expect(insight(data, 'B1')!.params).toMatchObject({ direction: 'more', eligible: 13 })
  })
})
