import { DEFAULT_CONFIG, type RuleConfig } from './rules/config'
import { buildContext, type Rule, type RuleContext } from './rules/context'
import { highsAfterLows, recurringHighs } from './rules/highRules'
import { lowsAfterExercise, lowsAfterMeals, recurringLows } from './rules/lowRules'
import {
  bolusTiming,
  earlyLowLateHigh,
  largeMealRise,
  slowMeals,
  unannouncedMeals,
} from './rules/mealRules'
import {
  fallingInsulin,
  improvement,
  insulinShift,
  loopCompensating,
  loopInterrupted,
  overnightDrift,
  profileChangeEffect,
  siteAge,
} from './rules/settingsRules'
import { contextFor, withoutIllDays } from './rules/illness'
import type {
  AnalysisInput,
  CaveatId,
  Insight,
  InsightCategory,
  PartOfDay,
  RuleId,
  RuleOutcome,
} from './types'

export const RULES: readonly Rule[] = [
  fallingInsulin,
  recurringLows,
  lowsAfterMeals,
  earlyLowLateHigh,
  lowsAfterExercise,
  loopInterrupted,
  highsAfterLows,
  recurringHighs,
  largeMealRise,
  loopCompensating,
  overnightDrift,
  profileChangeEffect,
  slowMeals,
  unannouncedMeals,
  bolusTiming,
  insulinShift,
  siteAge,
  improvement,
]

/** Safety first: lows always come before highs. */
const ORDER: readonly InsightCategory[] = [
  'urgent',
  'low',
  'loop',
  'high',
  'settings',
  'information',
  'improvement',
]

const DEPENDS_ON_CARBS: ReadonlySet<RuleId> = new Set(['L2', 'H2', 'H3', 'M1', 'M2', 'B1', 'B2'])

const NOT_ABOUT_GLUCOSE: ReadonlySet<RuleId> = new Set(['T1', 'N1', 'O1'])

function withCaveat(insight: Insight, caveat: CaveatId): Insight {
  return insight.caveats.includes(caveat)
    ? insight
    : { ...insight, caveats: [...insight.caveats, caveat] }
}

/** Lowers confidence and adds notes for things that affect several rules at once. */
function adjust(insight: Insight, ctx: RuleContext, carbsMissing: boolean): Insight {
  let result = insight
  if (carbsMissing && DEPENDS_ON_CARBS.has(insight.ruleId)) {
    result = withCaveat({ ...result, confidence: 'medium' }, 'missingCarbs')
  }
  const change = ctx.lastProfileChange
  const changedInWindow = change !== null && change.day >= ctx.window.startDay
  if (changedInWindow && !['C1', 'N1', 'O1', 'S1', 'P1'].includes(insight.ruleId)) {
    result = withCaveat(result, 'mixedSettings')
  }
  if (insight.coverage < ctx.config.highConfidenceCoverage && !NOT_ABOUT_GLUCOSE.has(insight.ruleId)) {
    result = withCaveat(result, 'coverage')
  }
  return result
}

/** The time of day an insight concerns, in two parts when it passes midnight. */
export function partsOfDay({ blockStartMin: from, blockEndMin: to }: Insight): readonly PartOfDay[] {
  if (from === null || to === null) return []
  return to > from ? [{ from, to }] : [{ from, to: 1440 }, { from: 0, to }]
}

function overlaps(a: Insight, b: Insight): boolean {
  return partsOfDay(a).some((p) => partsOfDay(b).some((q) => p.from < q.to && q.from < p.to))
}

function covers(outer: Insight, inner: Insight): boolean {
  return partsOfDay(inner).every((p) => partsOfDay(outer).some((q) => q.from <= p.from && q.to >= p.to))
}

/**
 * A low and a high pattern at the same time of day are one insight about large swings. The high
 * pattern is still shown by itself when it lasts longer.
 */
function joinSwings(insights: readonly Insight[]): readonly Insight[] {
  const highs = insights.filter((i) => i.ruleId === 'H1')
  const joined = new Set<string>()
  const result = insights.map((insight) => {
    if (insight.ruleId !== 'L1') return insight
    const high = highs.find((h) => overlaps(insight, h))
    if (high === undefined) return insight
    if (covers(insight, high)) joined.add(high.key)
    return {
      ...insight,
      params: { ...insight.params, alsoHighDays: high.params.days ?? null },
      safetyNotes: [...new Set([...insight.safetyNotes, ...high.safetyNotes])],
      topics: [...new Set([...insight.topics, ...high.topics])],
    }
  })
  return result.filter((i) => !joined.has(i.key))
}

export function rank(insights: readonly Insight[]): readonly Insight[] {
  return [...insights].sort(
    (a, b) =>
      ORDER.indexOf(a.category) - ORDER.indexOf(b.category) ||
      b.impactMinutes - a.impactMinutes ||
      a.key.localeCompare(b.key),
  )
}

export interface RuleResult {
  readonly ruleId: RuleId
  readonly outcome: RuleOutcome
}

export interface InsightReport {
  readonly insights: readonly Insight[]
  /** Every rule with its outcome, so that missing data is never presented as good news. */
  readonly results: readonly RuleResult[]
}

/** Days left out because of illness are not gaps in the data, and the user can do something about them. */
function explain(outcome: RuleOutcome, all: RuleContext, well: RuleContext): RuleOutcome {
  const isMissing = outcome.kind === 'notEnoughData' && outcome.reason === 'coverage'
  const isFromIllness = well.days.length < all.days.length && all.coverage >= all.config.minCoverage
  return isMissing && isFromIllness ? { kind: 'notEnoughData', reason: 'illness' } : outcome
}

export function findInsights(ctx: RuleContext): InsightReport {
  const well = withoutIllDays(ctx)
  const results = RULES.map((rule) => ({
    ruleId: rule.id,
    outcome: explain(rule.evaluate(contextFor(rule.id, ctx, well)), ctx, well),
  }))
  const all = results.flatMap((r) => (r.outcome.kind === 'found' ? r.outcome.insights : []))
  const carbsMissing = all.some((i) => i.ruleId === 'H4')
  return {
    results,
    insights: rank(joinSwings(all.map((i) => adjust(i, ctx, carbsMissing)))),
  }
}

export function runInsights(
  input: AnalysisInput,
  config: RuleConfig = DEFAULT_CONFIG,
): InsightReport {
  return findInsights(buildContext(input, config))
}
