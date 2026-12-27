import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { runInsights } from '../../analysis/engine'
import { at, FIRST_DAY, glucose, input, patternless } from '../../analysis/testing/builder'
import { createClock } from '../../analysis/time'
import type { Insight, RuleId } from '../../analysis/types'
import type { Connection } from '../../data/db'
import { statusText } from './connections'
import {
  createFormatter,
  formatAge,
  formatClock,
  formatDuration,
  formatPercent,
  formatPeriod,
  formatShares,
  minuteFromClock,
  plural,
  signed,
  signedPoints,
  toMgdl,
} from './format'
import { CAVEATS, caveatsFor, factorText, ILLNESS_ADVICE, insightText, missingTypes, nothingFoundText, openChecks, outcomeText, revealsContext, RULE_NAMES, safetyText, TOPICS, treatmentsStoppedText } from './insights'

const mmol = createFormatter('mmol')
const mgdl = createFormatter('mgdl')

describe('when insulin and carbs stop arriving', () => {
  const clock = createClock([{ from: 0, offsetMin: 60 }])

  test('says when the last record was, by local time', () => {
    const both = treatmentsStoppedText({ insulin: at(5, 13), carbs: at(5, 10) }, clock, FIRST_DAY + 9)
    expect(both).toMatch(/last insulin record is from .*14:00.*last carbs are from .*11:00/)
    expect(treatmentsStoppedText({ insulin: at(5, 13), carbs: null }, clock, FIRST_DAY + 5)).not.toMatch(/carbs/)
  })

  test('says nothing about earlier periods, or while records arrive', () => {
    expect(treatmentsStoppedText({ insulin: at(5, 13), carbs: null }, clock, FIRST_DAY + 4)).toBeNull()
    expect(treatmentsStoppedText(null, clock, FIRST_DAY + 9)).toBeNull()
  })
})

describe('numbers', () => {
  test('writes a difference of one as one point', () => {
    expect([signedPoints(1.2), signedPoints(-1), signedPoints(4), signedPoints(1.2, 1)]).toEqual([
      '+1 percentage point', '−1 percentage point', '+4 percentage points', '+1.2 percentage points',
    ])
  })

  test('shows glucose in the chosen unit', () => {
    expect(mmol.glucose(180)).toBe('10.0 mmol/L')
    expect(mgdl.glucose(180.4)).toBe('180 mg/dL')
    expect(mmol.change(-18)).toBe('−1.0 mmol/L')
    expect(mmol.change(0.1)).toBe('±0 mmol/L')
    expect(toMgdl(10, 'mmol')).toBeCloseTo(180.18, 1)
  })

  test('never shows a small share as nothing, or an incomplete one as everything', () => {
    expect([0, 0.3, 72.4, 99.7, 100].map(formatPercent)).toEqual(['0%', '<1%', '72%', '>99%', '100%'])
  })

  test('makes the parts of a bar add up to 100', () => {
    expect(formatShares([33.4, 33.3, 33.3])).toEqual(['34%', '33%', '33%'])
    expect(formatShares([0, 100])).toEqual(['0%', '100%'])
    const percents = [0.2, 3.4, 71.6, 20.4, 4.4]
    const shares = formatShares(percents)
    expect(shares[0]).toBe('<1%')
    const whole = shares.slice(1).map((s) => parseInt(s, 10))
    expect(whole.reduce((a, b) => a + b, 0)).toBe(100)
    whole.forEach((w, i) => expect(Math.abs(w - percents[i + 1]!)).toBeLessThan(1))
  })

  test('writes times, durations and ages', () => {
    expect([0, 125, 1440].map(formatClock)).toEqual(['00:00', '02:05', '24:00'])
    expect([35, 60, 95].map(formatDuration)).toEqual(['35 min', '1 h', '1 h 35 min'])
    const minute = 60_000
    expect([5, 60, 180, 4000].map((m) => formatAge(0, m * minute))).toEqual([
      '5 min ago', '1 hour ago', '3 hours ago', '2 days ago',
    ])
    expect(formatPeriod({ startDay: FIRST_DAY, endDay: FIRST_DAY + 1 })).toBe('2 Mar – 3 Mar')
    expect([minuteFromClock('06:30'), minuteFromClock('24:00'), minuteFromClock('x')]).toEqual([390, null, null])
    expect([signed(3), signed(-1.25, 1), plural(1, 'day'), plural(2, 'day')]).toEqual(['+3', '−1.3', '1 day', '2 days'])
  })
})

function insight(ruleId: RuleId, params: Insight['params']): Insight {
  return {
    key: ruleId, ruleId, ruleVersion: 1, category: 'low', confidence: 'high', params, evidence: [],
    blockStartMin: 120, blockEndMin: 300, impactMinutes: 0, coverage: 1, factors: [], topics: [], caveats: [],
    safetyNotes: [], lowest: null,
  }
}

const EXAMPLES: Readonly<Record<RuleId, readonly Insight['params'][]>> = {
  L1: [
    { days: 5, windowDays: 14, averageMinutes: 35, lowest: 50, veryLowDays: 2, limit: 70 },
    { days: 5, windowDays: 14, averageMinutes: 35, lowest: 60, veryLowDays: 0, limit: 70 },
    { days: 5, windowDays: 14, averageMinutes: 35, lowest: 50, veryLowDays: 1, limit: 70, alsoHighDays: 7 },
  ],
  L2: [{ count: 4, meals: 12, averageHours: 3.1, lowest: 60, veryLowDays: 0 }],
  L3: [{ count: 4, lows: 9, typicalPeak: 220 }],
  H1: [{ days: 9, windowDays: 14, typical: 210, limit: 180 }],
  H2: [
    { period: 'breakfast', slow: false, meals: 9, rise: 95, peakAfterMin: 75, lateRise: 0 },
    { period: 'dinner', slow: true, meals: 9, rise: 95, peakAfterMin: 175, lateRise: 40 },
  ],
  H3: [{ early: 9, later: 10, difference: 30, minutes: 10, earlyLows: 1, laterLows: 2, allEarly: 10, allLater: 11 }],
  H4: [{ count: 6, days: 5 }],
  M1: [{ count: 6, meals: 9, peakAfterMin: 170, alreadyLonger: false }],
  M2: [{ count: 3, meals: 9, lowest: 60, veryLowDays: 0, lowAfterMin: 60, highAfterMin: 260 }],
  N1: [{ percent: 18, contactToday: true }, { percent: 18, contactToday: false }],
  B1: [
    { direction: 'more', days: 9, eligible: 12, percent: 30, isFlat: true, typical: 120 },
    { direction: 'less', days: 9, eligible: 12, percent: 30, isFlat: false, typical: 120 },
  ],
  B2: [
    { direction: 'up', nights: 8, eligible: 10, drift: 40 },
    { direction: 'down', nights: 8, eligible: 10, drift: 40 },
  ],
  T1: [
    { direction: 'up', percent: 25, recent: 50, previous: 40 },
    { direction: 'down', percent: 25, recent: 30, previous: 40 },
  ],
  S1: [{ sites: 6, difference: 20 }],
  C1: [
    { changeDay: FIRST_DAY, daysBefore: 9, daysAfter: 9, inRange: 6, inRangeClear: true, below: -1, belowClear: true, belowBefore: 3, belowAfter: 2, mean: -9, meanClear: true },
    { changeDay: FIRST_DAY, daysBefore: 9, daysAfter: 9, inRange: 1, inRangeClear: false, below: 0.8, belowClear: false, belowBefore: 2, belowAfter: 2.8, mean: -1, meanClear: false },
  ],
  O1: [{ percent: null, gaps: 0, longestHours: 0, stoppedHours: 5, isStopped: true }, { percent: 80, gaps: 9, longestHours: 5, stoppedHours: 3 }, { percent: 80, gaps: 0, longestHours: 0, stoppedHours: 0 }],
  E1: [{ count: 3, sessions: 5, averageHours: 6, lowest: 60, veryLowDays: 0 }],
  P1: [{ points: 6, now: 74, days: 14 }],
}

/** Phrases that would tell the reader which way to change something, or how much insulin to take. */
const ADVICE = new RegExp(
  [
    '\\b(increase|decrease|reduce|raise|lower|strengthen|weaken|adjust|change|set|turn)\\b (your|the|this)\\b(?! care)',
    '\\b(you should|you need to|try to|consider|we recommend|we suggest)\\b',
    '\\btake (more|less|\\d)',
    '\\b(more|less) (basal|aggressive|carbs)\\b',
    '\\btoo (high|low|strong|weak|much|little) (a |an )?(basal|isf|ratio|setting)',
  ].join('|'),
  'i',
)

describe('insight wording', () => {
  test.each(Object.entries(EXAMPLES))('%s is complete and gives no advice', (ruleId, examples) => {
    for (const params of examples) {
      for (const formatter of [mmol, mgdl]) {
        const { title, finding } = insightText(insight(ruleId as RuleId, params), formatter)
        expect(title.length).toBeGreaterThan(5)
        expect(`${title} ${finding}`).not.toMatch(/undefined|null|NaN|\[object/)
        expect(`${title} ${finding}`).not.toMatch(ADVICE)
      }
    }
  })

  test('the check itself recognises advice', () => {
    for (const text of ['Lower the basal rate', 'You should bolus earlier', 'Increase your ISF', 'take 2 units']) {
      expect(text).toMatch(ADVICE)
    }
  })

  test('shared phrases give no advice', () => {
    for (const text of [
      ...Object.values(TOPICS), ...Object.values(CAVEATS), ILLNESS_ADVICE, safetyText('ketones', mmol), safetyText('veryLow', mmol),
    ]) expect(text).not.toMatch(ADVICE)
    expect(factorText({ id: 'correction', count: 4, total: 5 })).toBe(
      'In 4 of 5 cases, a manual correction was given in the four hours before.',
    )
  })

  test('knows every insight that mentions pregnancy or slow absorption', () => {
    for (const [ruleId, examples] of Object.entries(EXAMPLES)) {
      for (const params of examples) {
        const shown = insight(ruleId as RuleId, params)
        const { title, finding } = insightText(shown, mmol, true)
        expect(revealsContext(shown), ruleId).toBe(/pregnan|slow/i.test(`${title} ${finding}`))
      }
    }
  })

  test('hides a health condition without hiding the lows behind it', () => {
    const swings = insight('M2', EXAMPLES.M2[0]!)
    expect(insightText(swings, mmol).finding).toContain('Slow absorption')
    expect(insightText(swings, mmol, true).finding).toContain('The lowest value was 3.3 mmol/L.')
    const lows: Insight = { ...insight('L2', EXAMPLES.L2[0]!), caveats: ['slowAbsorption', 'compression'] }
    expect(revealsContext(lows)).toBe(false)
    expect(caveatsFor(lows, true)).toEqual(['compression'])
    expect(caveatsFor(lows, false)).toHaveLength(2)
  })

  test('always states what happened to lows after a profile change', () => {
    const [clear, unclear] = EXAMPLES.C1.map((p) => insightText(insight('C1', p), mmol).finding)
    expect(clear).toContain('Time below range was 3.0% before and 2.0% after.')
    expect(unclear).toContain('Time below range was 2.0% before and 2.8% after, which is not a clear difference.')
  })

  test('does not call a single late peak a second rise', () => {
    const late = { ...EXAMPLES.H2[1]!, peakAfterMin: 210 }
    expect(insightText(insight('H2', late), mmol).finding).not.toContain('rose again')
    expect(insightText(insight('H2', EXAMPLES.H2[1]!), mmol).finding).toContain('rose again')
  })

  test('tells what to do when insulin may be missing', () => {
    expect(safetyText('ketones', mmol)).toMatch(/ketones.*urgent medical help/)
    expect(ILLNESS_ADVICE).toMatch(/ketones.*urgent medical help/)
    expect(safetyText('veryLow', mmol)).toContain('3.0 mmol/L')
  })

  test('says who to contact, and when, if insulin needs fall in pregnancy', () => {
    const [late, early] = EXAMPLES.N1.map((p) => insightText(insight('N1', p), mmol).finding)
    expect(late).toContain('Contact your pregnancy care team today, even if you feel well.')
    expect(early).not.toContain('today')
  })
})

describe('connection status', () => {
  const connection: Connection = {
    id: 'a', connectorId: 'nightscout', name: 'A', url: '', importDays: 90, isPaused: false, isDraft: false,
    savesToken: false, createdAt: 0, lastSuccess: 0, lastFailure: null, skipped: 0,
  }
  const HOUR = 3_600_000

  test('always says when data last arrived', () => {
    expect(statusText(connection, 3 * HOUR)).toBe('Synced 3 hours ago')
    expect(statusText({ ...connection, isPaused: true }, 3 * HOUR)).toBe('Paused, last synced 3 hours ago')
    expect(statusText({ ...connection, lastFailure: 'server' }, 3 * HOUR))
      .toBe('The site reported an error. Last synced 3 hours ago')
    expect(statusText({ ...connection, lastFailure: 'server', lastSuccess: null }, 0))
      .toBe('The site reported an error. Not synced yet')
    expect(statusText({ ...connection, connectorId: 'file' }, 3 * HOUR)).toBe('Imported 3 hours ago')
  })
})

describe('checks without a result', () => {
  test('names the kinds of data that are missing, once each', () => {
    const { results } = runInsights(input(14, { loopStatus: [], carbs: [], profiles: [] }))
    const types = missingTypes(results)
    expect(types).toContain('carbs')
    expect(types).toContain('profiles')
    expect(types).not.toContain('glucose')
    expect(new Set(types).size).toBe(types.length)
  })

  test('separates missing data from no pattern', () => {
    const report = runInsights(input(14, { glucose: glucose(14, () => 110), profiles: [], loopStatus: [] }))
    const text = Object.fromEntries(report.results.map((r) => [r.ruleId, outcomeText(r.outcome)]))
    expect(text.L1).toBe('Checked, no pattern found')
    expect(text.B1).toBe('Could not check: insulin data is missing or incomplete')
    expect(Object.keys(text).sort()).toEqual(Object.keys(RULE_NAMES).sort())
  })

  test('never makes unchecked hours or missing data sound like good news', () => {
    const nights = glucose(14, (d, m) => (m < 360 && d < 10 ? null : 120))
    const partly = runInsights(input(14, { glucose: nights })).results
    expect(openChecks(partly, true)).toContain(
      'Lows at a time of day: No pattern found, but too little data to judge 00:00–06:00',
    )
    const little = runInsights(input(14, { glucose: glucose(14, (_, m) => (m < 400 ? 120 : null)) })).results
    expect(nothingFoundText(little)).toMatch(/^Most checks could not be made/)
    const steady = patternless(14, 1000)
    expect(nothingFoundText(runInsights(steady).results)).toMatch(/^No repeated pattern/)
  })

  test('keeps health context out of the list of checks unless it is wanted', () => {
    const results = [
      { ruleId: 'N1', outcome: { kind: 'notEnoughData', reason: 'insulin' } },
      { ruleId: 'M1', outcome: { kind: 'notEnoughData', reason: 'events' } },
      { ruleId: 'L1', outcome: { kind: 'notEnoughData', reason: 'illness' } },
      { ruleId: 'H3', outcome: { kind: 'suppressed', reason: 'slowAbsorption' } },
    ] as const
    expect(openChecks(results, true)).toEqual(['Lows at a time of day: Could not check: too few days with complete data'])
    expect(openChecks(results, false).join()).toMatch(/Falling insulin needs.*Slow absorption.*illness/)
  })

  test('has words for every outcome', () => {
    expect(outcomeText({ kind: 'found', insights: [] })).toBe('Found')
    expect(outcomeText({ kind: 'suppressed', reason: 'pregnancy' })).toContain('pregnancy')
    expect(outcomeText({ kind: 'suppressed', reason: 'slowAbsorption' })).toContain('slowly')
    expect(outcomeText({ kind: 'suppressed', reason: 'moreLows' })).toContain('lows')
    expect(outcomeText({ kind: 'noPattern', unseen: [{ from: 0, to: 360 }, { from: 720, to: 900 }] }))
      .toBe('No pattern found, but too little data to judge 00:00–06:00 and 12:00–15:00')
    for (const reason of ['coverage', 'events', 'days', 'illness'] as const) {
      expect(outcomeText({ kind: 'notEnoughData', reason })).toMatch(/^Could not check: /)
    }
  })
})

test('no file from outside the app is referenced in the source', () => {
  const root = join(import.meta.dirname, '../..')
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(tsx?|css|html)$/.test(f))
  const external = files
    .filter((f) => !f.includes('.test.') && !f.includes('testing'))
    .flatMap((f) => readFileSync(join(root, f), 'utf8').match(/(?:src|href|url\(|import)\s*[=(]?\s*["'(]https?:[^"')]+/g) ?? [])
  expect(external).toEqual([])
})
