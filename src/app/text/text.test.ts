import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { runInsights } from '../../analysis/engine'
import { FIRST_DAY, glucose, input } from '../../analysis/testing/builder'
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
  toMgdl,
} from './format'
import { CAVEATS, factorText, insightText, missingTypes, outcomeText, revealsContext, RULE_NAMES, TOPICS } from './insights'

const mmol = createFormatter('mmol')
const mgdl = createFormatter('mgdl')

describe('numbers', () => {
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
  }
}

const EXAMPLES: Readonly<Record<RuleId, readonly Insight['params'][]>> = {
  L1: [
    { days: 5, windowDays: 14, averageMinutes: 35, lowest: 50, limit: 70 },
    { days: 5, windowDays: 14, averageMinutes: 35, lowest: 50, limit: 70, alsoHighDays: 7 },
  ],
  L2: [{ count: 4, meals: 12, averageHours: 3.1 }],
  L3: [{ count: 4, lows: 9, typicalPeak: 220 }],
  H1: [{ days: 9, windowDays: 14, typical: 210, limit: 180 }],
  H2: [
    { period: 'breakfast', slow: false, meals: 9, rise: 95, peakAfterMin: 75, lateRise: 0 },
    { period: 'dinner', slow: true, meals: 9, rise: 95, peakAfterMin: 175, lateRise: 40 },
  ],
  H3: [{ early: 9, later: 10, difference: 30, minutes: 10 }],
  H4: [{ count: 6, days: 5 }],
  M1: [{ count: 6, meals: 9, peakAfterMin: 170, alreadyLonger: false }],
  M2: [{ count: 3, lowAfterMin: 60, highAfterMin: 260 }],
  N1: [{ percent: 18, contactToday: true }, { percent: 18, contactToday: false }],
  B1: [
    { direction: 'more', days: 9, percent: 30, isFlat: true },
    { direction: 'less', days: 9, percent: 30, isFlat: false },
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
    { changeDay: FIRST_DAY, daysBefore: 9, daysAfter: 9, inRange: 6, inRangeClear: true, below: -1, belowClear: true, mean: -9, meanClear: true },
    { changeDay: FIRST_DAY, daysBefore: 9, daysAfter: 9, inRange: 1, inRangeClear: false, below: 0, belowClear: false, mean: -1, meanClear: false },
  ],
  O1: [{ percent: 80, gaps: 9, longestHours: 5 }, { percent: 80, gaps: 0, longestHours: 0 }],
  E1: [{ count: 3, sessions: 5, averageHours: 6 }],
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
    for (const text of [...Object.values(TOPICS), ...Object.values(CAVEATS)]) expect(text).not.toMatch(ADVICE)
    expect(factorText({ id: 'correction', count: 4, total: 5 })).toBe(
      'In 4 of 5 cases, a manual correction was given in the four hours before.',
    )
  })

  test('knows every insight that mentions pregnancy or slow absorption', () => {
    for (const [ruleId, examples] of Object.entries(EXAMPLES)) {
      for (const params of examples) {
        const shown = insight(ruleId as RuleId, params)
        const { title, finding } = insightText(shown, mmol)
        expect(revealsContext(shown), ruleId).toBe(/pregnan|slow/i.test(`${title} ${finding}`))
      }
    }
    expect(revealsContext({ ...insight('C1', {}), caveats: ['pregnancyChange'] })).toBe(true)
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

  test('has words for every outcome', () => {
    expect(outcomeText({ kind: 'found', insights: [] })).toBe('Found')
    expect(outcomeText({ kind: 'suppressed', reason: 'pregnancy' })).toContain('pregnancy')
    expect(outcomeText({ kind: 'suppressed', reason: 'slowAbsorption' })).toContain('slowly')
    for (const reason of ['coverage', 'events', 'days'] as const) {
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
