import { findEpisodes, markCompression, statusAt, type Episode } from '../episodes'
import { buildBasal, insulinDays, insulinGaps, knownBasal, overlapMs, type Span, type BasalSegment, type InsulinDay } from '../insulin'
import { findMeals, type Meal } from '../meals'
import {
  coverageOf,
  periodLength,
  coveredMs,
  samplesBetween,
  toSamples,
  type Sample,
} from '../metrics'
import { createTargetLookup, isActiveOn, lowTreatmentLimit, type TargetLookup } from '../targets'
import { createClock, daysIn, isInPeriod, lastDays, type LocalClock } from '../time'
import {
  DAY,
  MINUTE,
  type AnalysisInput,
  type Bolus,
  type Confidence,
  type DataType,
  type DayNumber,
  type Evidence,
  type HealthContext,
  type Insight,
  type InsightCategory,
  type PartOfDay,
  type Period,
  type ProfileSegment,
  type RuleId,
  type RuleOutcome,
} from '../types'
import type { RuleConfig } from './config'

type Pregnancy = Extract<HealthContext, { kind: 'pregnancy' }>

/** Everything the rules need, worked out once. */
export interface RuleContext {
  readonly input: AnalysisInput
  readonly config: RuleConfig
  readonly clock: LocalClock
  readonly targetsOn: TargetLookup
  readonly samples: readonly Sample[]
  /** The last 14 days, or since a birth if that is more recent. */
  readonly window: Period
  /** The days of the window that insights are based on. */
  readonly days: readonly DayNumber[]
  readonly windowSamples: readonly Sample[]
  readonly coverage: number
  readonly lows: readonly Episode[]
  readonly highs: readonly Episode[]
  readonly meals: readonly Meal[]
  readonly basal: readonly BasalSegment[]
  readonly insulin: readonly InsulinDay[]
  /** Times without insulin records. Use `isInsulinMissing`. */
  readonly insulinGaps: readonly Span[]
  readonly available: ReadonlySet<DataType>
  readonly pregnancy: Pregnancy | null
  /** First day after a birth. Older data says little about current needs. */
  readonly earliestDay: DayNumber | null
  readonly lastProfileChange: ProfileChange | null
  /** The change before the last one, on another day. */
  readonly earlierChangeDay: DayNumber | null
  /** What can affect glucose in the window. Rules look here at every step, so older records are left out. */
  readonly nearby: Pick<AnalysisInput, 'boluses' | 'carbs' | 'tempTargets'>
  /** Lows in the window that the user has left out. */
  readonly ignoredLows: number
}

export interface ProfileChange {
  readonly time: number
  readonly day: DayNumber
  readonly name: string
}

function availableData(input: AnalysisInput): ReadonlySet<DataType> {
  const checks: readonly (readonly [DataType, boolean])[] = [
    ['glucose', input.glucose.length > 0],
    ['insulin', input.boluses.length > 0 || input.tempBasals.length > 0],
    ['carbs', input.carbs.length > 0],
    ['profiles', input.profiles.some((p) => p.basal.length > 0)],
    ['loop', input.loopStatus.length > 0 || input.loopModes.length > 0],
  ]
  return new Set(checks.filter(([, present]) => present).map(([type]) => type))
}

function sameSettings(a: ProfileSegment, b: ProfileSegment): boolean {
  const key = (p: ProfileSegment): string => JSON.stringify([p.basal, p.isf, p.carbRatio])
  return key(a) === key(b)
}

/** Lasting changes of basal, ISF or carb ratio. Temporary switches are ignored. */
export function profileChanges(
  profiles: readonly ProfileSegment[],
  clock: LocalClock,
): readonly ProfileChange[] {
  const lasting = profiles.filter((p) => !p.isTemporary)
  return lasting
    .filter((p, i) => i > 0 && !sameSettings(p, lasting[i - 1]!))
    .map((p) => ({ time: p.start, day: clock.dayOf(p.start), name: p.name }))
}

function startAfterBirth(input: AnalysisInput, day: DayNumber): DayNumber | null {
  const starts = input.context
    .filter((c) => c.kind === 'afterBirth' && c.startDay <= day)
    .map((c) => c.startDay)
  return starts.length === 0 ? null : Math.max(...starts)
}

function isIgnored(input: AnalysisInput, episode: Episode): boolean {
  return input.tags.some(
    (t) => t.kind === 'ignoreLow' && t.time >= episode.start && t.time <= episode.end,
  )
}

function recordsNear(input: AnalysisInput, from: number, to: number): RuleContext['nearby'] {
  const isNear = ({ time }: { readonly time: number }): boolean => time >= from && time < to
  return {
    boluses: input.boluses.filter((b) => b.type === 'manual' && isNear(b)),
    carbs: input.carbs.filter(isNear),
    tempTargets: input.tempTargets.filter(isNear),
  }
}

export function buildContext(input: AnalysisInput, config: RuleConfig): RuleContext {
  const clock = createClock(input.offsets)
  const targetsOn = createTargetLookup(input.targets, input.context)
  const samples = toSamples(input.glucose, clock, input.asOf)
  const endDay = input.period.endDay
  const earliestDay = startAfterBirth(input, endDay)
  const fullWindow = lastDays(endDay, config.windowDays)
  const window = { ...fullWindow, startDay: Math.max(fullWindow.startDay, earliestDay ?? -Infinity) }
  const from = clock.dayStart(window.startDay)
  const to = clock.dayStart(window.endDay + 1)
  const windowSamples = samplesBetween(samples, from, to)
  const length = clock.dayStart(fullWindow.endDay + 1) - clock.dayStart(fullWindow.startDay)
  const expected = Math.max(periodLength(fullWindow, clock, input.asOf), length / 2)
  const firstRecord = Math.min(
    input.tempBasals[0]?.time ?? Infinity,
    input.boluses[0]?.time ?? Infinity,
    input.profiles[0]?.start ?? Infinity,
  )
  const basalFrom = Math.max(firstRecord, input.asOf - 400 * DAY)
  const basalTo = Math.min(input.asOf, to)
  const gaps = insulinGaps(input)
  const basal = Number.isFinite(firstRecord)
    ? knownBasal(gaps, buildBasal(input, clock, basalFrom, basalTo))
    : []
  const evidence = { samples, status: input.loopStatus, carbs: input.carbs, basal }
  const allLows = findEpisodes(samples, 'low', targetsOn)
    .filter((e) => isInPeriod(e.day, window))
    .map((e) => markCompression(e, evidence))
  const insulinFrom = Number.isFinite(firstRecord) ? clock.dayOf(basalFrom) : endDay + 1
  const changes = profileChanges(input.profiles, clock).filter((c) => c.day <= endDay)
  const lastChange = changes[changes.length - 1] ?? null
  return {
    input,
    config,
    clock,
    targetsOn,
    samples,
    window,
    days: daysIn(window),
    windowSamples,
    coverage: expected === 0 ? 0 : Math.min(1, coveredMs(windowSamples) / expected),
    lows: allLows.filter((e) => !isIgnored(input, e)),
    nearby: recordsNear(input, from - 2 * DAY, to),
    ignoredLows: allLows.filter((e) => isIgnored(input, e)).length,
    highs: findEpisodes(windowSamples, 'high', targetsOn),
    meals: findMeals(input, samples, clock, (day) => lowTreatmentLimit(targetsOn(day))).filter((m) =>
      isInPeriod(m.day, window),
    ),
    basal,
    insulin: insulinDays(input, clock, basal, { startDay: insulinFrom, endDay }),
    insulinGaps: gaps,
    available: availableData(input),
    pregnancy:
      input.context.find((c): c is Pregnancy => c.kind === 'pregnancy' && isActiveOn(c, endDay)) ??
      null,
    earliestDay,
    lastProfileChange: lastChange,
    earlierChangeDay: changes.findLast((c) => lastChange !== null && c.day < lastChange.day)?.day ?? null,
  }
}

/** The same data seen from today, for what matters now whatever period is on screen. */
export function contextForToday(ctx: RuleContext): RuleContext {
  const today = ctx.clock.dayOf(ctx.input.asOf)
  if (ctx.window.endDay >= today) return ctx
  return buildContext({ ...ctx.input, period: { startDay: today, endDay: today } }, ctx.config)
}

/**
 * Whether records stopped for a while, so that nothing recorded does not mean that nothing happened.
 * Never true for someone who has no insulin data at all.
 */
export function isInsulinMissing(ctx: RuleContext, start: number, end: number): boolean {
  return ctx.available.has('insulin') && ctx.insulinGaps.some((gap) => overlapMs(gap, { start, end }) > 0)
}

export function windowDays(ctx: RuleContext): readonly DayNumber[] {
  return ctx.days
}

export function missingData(
  ctx: RuleContext,
  needed: readonly DataType[],
): RuleOutcome | null {
  const missing = needed.find((type) => !ctx.available.has(type))
  if (missing !== undefined) return { kind: 'notEnoughData', reason: missing }
  if (ctx.coverage < ctx.config.minCoverage) return { kind: 'notEnoughData', reason: 'coverage' }
  return null
}

const RECENT_DAYS = 7

/** Needs change fast in pregnancy, so a pattern has to be present in the last week as well. */
export function isCurrent(ctx: RuleContext, days: readonly DayNumber[]): boolean {
  return ctx.pregnancy === null || days.some((d) => d > ctx.window.endDay - RECENT_DAYS)
}

export function gradeConfidence(ctx: RuleContext, days: readonly DayNumber[]): Confidence {
  const middle = ctx.window.endDay - Math.floor(ctx.config.windowDays / 2)
  const inBothHalves = days.some((d) => d <= middle) && days.some((d) => d > middle)
  return inBothHalves && ctx.coverage >= ctx.config.highConfidenceCoverage ? 'high' : 'medium'
}

type Draft = Pick<Insight, 'ruleId' | 'category' | 'params' | 'evidence' | 'topics'> &
  Partial<Insight>

export function createInsight(ctx: RuleContext, draft: Draft): Insight {
  const days = draft.evidence.map((e) => e.day)
  return {
    key: draft.ruleId,
    ruleVersion: 2,
    confidence: gradeConfidence(ctx, days),
    blockStartMin: null,
    blockEndMin: null,
    impactMinutes: draft.evidence.reduce((sum, e) => sum + (e.end - e.start) / MINUTE, 0),
    coverage: ctx.coverage,
    factors: [],
    caveats: [],
    safetyNotes: [],
    lowest: null,
    ...draft,
  }
}

/** Says which parts of the day could not be judged when nothing was found in the others. */
export function found(insights: readonly Insight[], unseen: readonly PartOfDay[] = []): RuleOutcome {
  if (insights.length > 0) return { kind: 'found', insights }
  return unseen.length === 0 ? { kind: 'noPattern' } : { kind: 'noPattern', unseen }
}

export function toEvidence(episode: Episode): Evidence {
  return { day: episode.day, start: episode.start, end: episode.end }
}

export interface Rule {
  readonly id: RuleId
  readonly category: InsightCategory
  readonly evaluate: (ctx: RuleContext) => RuleOutcome
}

export type TimeBlock = PartOfDay

export const BLOCK_MIN = 180
export const BLOCKS: readonly TimeBlock[] = Array.from({ length: 8 }, (_, i) => ({
  from: i * BLOCK_MIN,
  to: (i + 1) * BLOCK_MIN,
}))

/** Joins neighbouring blocks, so that one pattern is not reported several times. */
export function mergeBlocks<T>(
  matches: readonly { readonly block: TimeBlock; readonly items: readonly T[] }[],
): readonly { readonly block: TimeBlock; readonly items: readonly T[] }[] {
  const merged: { block: TimeBlock; items: readonly T[] }[] = []
  for (const match of matches) {
    const last = merged[merged.length - 1]
    if (last !== undefined && last.block.to === match.block.from) {
      merged[merged.length - 1] = {
        block: { from: last.block.from, to: match.block.to },
        items: [...last.items, ...match.items],
      }
    } else merged.push(match)
  }
  return merged
}

export function blockTimes(
  ctx: RuleContext,
  day: DayNumber,
  block: TimeBlock,
): { readonly start: number; readonly end: number } {
  const to = block.to > block.from ? block.to : block.to + 1440
  return { start: ctx.clock.timeAt(day, block.from), end: ctx.clock.timeAt(day, to) }
}

/** Days with enough glucose data in a part of the day that has already ended. */
export function seenDays(ctx: RuleContext, block: TimeBlock): readonly DayNumber[] {
  return windowDays(ctx).filter((day) => {
    const { start, end } = blockTimes(ctx, day, block)
    return end <= ctx.input.asOf && blockCovered(ctx, start, end)
  })
}

export function joinParts(parts: readonly PartOfDay[]): readonly PartOfDay[] {
  return mergeBlocks(parts.map((block) => ({ block, items: [] }))).map((m) => m.block)
}

export function blockCovered(ctx: RuleContext, start: number, end: number): boolean {
  return coverageOf(ctx.samples, start, end) >= ctx.config.minBlockCoverage
}

/** Manual boluses with no meal near them. */
export function corrections(ctx: RuleContext): readonly Bolus[] {
  return ctx.input.boluses.filter(
    (b) =>
      b.type === 'manual' &&
      !b.isBasal &&
      !ctx.meals.some((m) => Math.abs(m.time - b.time) <= 45 * MINUTE),
  )
}

/** Without a carb entry in the day before, it is not known whether food was simply not recorded. */
export function recordsCarbs(ctx: RuleContext, end: number): boolean {
  return ctx.input.carbs.some((c) => c.time >= end - DAY && c.time < end)
}

/** Minutes in which food, manual boluses or temporary targets could not explain glucose changes. */
export function isFasting(ctx: RuleContext, time: number): boolean {
  const eating = ctx.meals.some((m) => time >= m.time - 30 * MINUTE && time < m.time + m.windowMs)
  if (eating) return false
  // Food that the loop still counts as active may outlast the assumed absorption time.
  if ((statusAt(ctx.input.loopStatus, time)?.cob ?? 0) > 0) return false
  const recent = 4 * 60 * MINUTE
  if (ctx.nearby.carbs.some((c) => time >= c.time && time < c.time + c.durationMs + recent / 2)) {
    return false
  }
  if (
    ctx.nearby.boluses.some(
      (b) => time >= b.time && time < b.time + (b.durationMs ?? 0) + recent,
    )
  ) {
    return false
  }
  return !ctx.nearby.tempTargets.some((t) => time >= t.time && time < t.time + t.durationMs)
}
