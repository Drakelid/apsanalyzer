import { computeAgp, type Agp } from './agp'
import { findInsights, type InsightReport } from './engine'
import { findEpisodes, markCompression, type Episode } from './episodes'
import { basalByHour, type BasalHour, type InsulinDay } from './insulin'
import { findMeals, readableMeals, type Meal, type MealPeriod } from './meals'
import {
  computeMetrics,
  coveredMs,
  metricsForPeriod,
  MIN_COVERAGE,
  periodLength,
  samplesBetween,
  type Metrics,
  type MetricsPart,
  type Sample,
} from './metrics'
import { DEFAULT_CONFIG, type RuleConfig } from './rules/config'
import { buildContext, profileChanges, type ProfileChange, type RuleContext } from './rules/context'
import { loopUptime } from './rules/settingsRules'
import { bootstrapDifference, excludesZero, mean, median } from './stats'
import { lowTreatmentLimit, splitByTargets, VERY_LOW, type TargetPart } from './targets'
import { daysIn, isInPartOfDay, isInPeriod, previousPeriod } from './time'
import {
  DAY,
  MINUTE,
  type AnalysisInput,
  type BlockStarts,
  type DataType,
  type DayNumber,
  type Period,
  type TargetProfile,
} from './types'

export type DayBlockId = 'night' | 'morning' | 'afternoon' | 'evening'

export interface DayBlock {
  readonly id: DayBlockId
  readonly from: number
  readonly to: number
}

export function dayBlocks(starts: BlockStarts): readonly DayBlock[] {
  return [
    { id: 'night', from: starts.night, to: starts.morning },
    { id: 'morning', from: starts.morning, to: starts.afternoon },
    { id: 'afternoon', from: starts.afternoon, to: starts.evening },
    { id: 'evening', from: starts.evening, to: starts.night },
  ]
}

export interface DayReport {
  readonly day: DayNumber
  readonly metrics: Metrics | null
  /** Mean glucose for each hour of the day, null where there is no data. */
  readonly hours: readonly (number | null)[]
  /** Mean glucose for every 15 minutes, for drawing small graphs. */
  readonly quarters: readonly (number | null)[]
}

export interface WeekReport {
  readonly startDay: DayNumber
  readonly endDay: DayNumber
  /** Null when targets changed within the week or there is too little data. */
  readonly metrics: Metrics | null
  readonly insulin: number | null
}

export interface BlockReport {
  /** A part of the day, or a weekday from 0 (Monday) to 6. */
  readonly id: string
  readonly metrics: Metrics | null
}

export interface MealReport {
  readonly period: MealPeriod
  readonly slow: boolean
  readonly meals: number
  /** Meals the figures are based on. */
  readonly measured: number
  /** True when too few meals stood alone, so all are used, each followed only until the next one. */
  readonly untilNextMeal: boolean
  readonly rise: number
  readonly peakAfterMin: number
  readonly at60: number | null
  readonly at120: number | null
  readonly lateRise: number
  /** Median change from the start of the meal, every 15 minutes. */
  readonly curve: readonly (number | null)[]
}

export interface AgpPart extends TargetPart {
  readonly agp: Agp
}

/** Time below 54 mg/dL, which is the same limit in every target profile. */
export interface VeryLowShare {
  readonly percent: number
  /** True when it concerns the last 14 days, because the whole period would hide how bad they were. */
  readonly isLatest: boolean
}

export interface AnalysisReport {
  readonly period: Period
  readonly available: readonly DataType[]
  readonly latestReading: number | null
  readonly parts: readonly MetricsPart[]
  readonly previous: Metrics | null
  readonly veryLow: VeryLowShare | null
  /** Lows of the last 14 days that the user has left out of the insights. */
  readonly ignoredLows: number
  readonly agp: readonly AgpPart[]
  readonly days: readonly DayReport[]
  readonly weeks: readonly WeekReport[]
  readonly blocks: readonly BlockReport[]
  readonly weekdays: readonly BlockReport[]
  readonly lows: readonly Episode[]
  readonly highs: readonly Episode[]
  readonly insulin: readonly InsulinDay[]
  readonly basalHours: readonly BasalHour[]
  readonly meals: readonly MealReport[]
  readonly mealList: readonly Meal[]
  readonly profileChanges: readonly ProfileChange[]
  readonly loopShare: number | null
  readonly insights: InsightReport
}

function slotMeans(samples: readonly Sample[], slotMin: number): readonly (number | null)[] {
  const slots: number[][] = Array.from({ length: 1440 / slotMin }, () => [])
  for (const sample of samples) slots[Math.floor(sample.minute / slotMin)]!.push(sample.mgdl)
  return slots.map((values) => (values.length === 0 ? null : mean(values)))
}

function daySamples(ctx: RuleContext, day: DayNumber): readonly Sample[] {
  return samplesBetween(ctx.samples, ctx.clock.dayStart(day), ctx.clock.dayStart(day + 1))
}

function dayReports(ctx: RuleContext, period: Period): readonly DayReport[] {
  return daysIn(period).map((day) => {
    const samples = daySamples(ctx, day)
    const length = periodLength({ startDay: day, endDay: day }, ctx.clock, ctx.input.asOf)
    return {
      day,
      metrics: computeMetrics(samples, ctx.targetsOn(day), length),
      hours: slotMeans(samples, 60),
      quarters: slotMeans(samples, 15),
    }
  })
}

/** Metrics for a period with one set of targets. Null when the targets change inside it. */
export function singleMetrics(ctx: RuleContext, period: Period): Metrics | null {
  const parts = metricsForPeriod(ctx.samples, period, ctx.clock, ctx.targetsOn, ctx.input.asOf)
  return parts.length === 1 ? parts[0]!.metrics : null
}

function weekReports(ctx: RuleContext, period: Period): readonly WeekReport[] {
  const weeks: WeekReport[] = []
  // Whole weeks counted back from the end, so the newest week is always complete.
  for (let end = period.endDay; end - 6 >= period.startDay; end -= 7) {
    const week = { startDay: end - 6, endDay: end }
    const metrics = singleMetrics(ctx, week)
    const insulin = ctx.insulin.filter((d) => d.complete && isInPeriod(d.day, week))
    weeks.unshift({
      ...week,
      metrics: metrics !== null && metrics.coverage >= MIN_COVERAGE ? metrics : null,
      insulin: insulin.length >= 4 ? mean(insulin.map((d) => d.total)) : null,
    })
  }
  return weeks
}

function groupReport(
  ctx: RuleContext,
  id: string,
  samples: readonly Sample[],
  part: TargetPart,
  share: number,
): BlockReport {
  const total = periodLength(part, ctx.clock, ctx.input.asOf) * share
  return { id, metrics: computeMetrics(samples, part.targets, total) }
}

const CURVE_STEP = 15 * MINUTE
const MIN_READABLE_MEALS = 3

function mealCurve(ctx: RuleContext, meals: readonly Meal[]): readonly (number | null)[] {
  const longest = Math.max(...meals.map((m) => m.windowMs))
  const steps = Math.floor(longest / CURVE_STEP) + 1
  return Array.from({ length: steps }, (_, i) => {
    const changes = meals.flatMap((meal) => {
      const time = meal.time + i * CURVE_STEP
      const end = Math.min(meal.time + meal.windowMs, meal.nextMealAt ?? Infinity)
      if (time > end || meal.curve === null) return []
      const near = samplesBetween(ctx.samples, time - CURVE_STEP / 2, time + CURVE_STEP / 2)
      return near.length === 0 ? [] : [mean(near.map((s) => s.mgdl)) - meal.curve.baseline]
    })
    return changes.length < Math.min(3, meals.length) ? null : median(changes)
  })
}

function mealReports(ctx: RuleContext, all: readonly Meal[]): readonly MealReport[] {
  const periods: readonly MealPeriod[] = ['breakfast', 'lunch', 'dinner', 'night']
  return periods.flatMap((period) =>
    [false, true].flatMap((slow): readonly MealReport[] => {
      const recorded = all.filter((m) => m.period === period && m.slow === slow && m.curve !== null)
      if (recorded.length === 0) return []
      const readable = readableMeals(recorded)
      const untilNextMeal = readable.length < MIN_READABLE_MEALS
      const meals = untilNextMeal ? recorded : readable
      const curves = meals.map((m) => m.curve!)
      const typical = (values: readonly (number | null)[]): number | null => {
        const known = values.filter((v): v is number => v !== null)
        return known.length === 0 ? null : median(known)
      }
      return [
        {
          period,
          slow,
          meals: recorded.length,
          measured: meals.length,
          untilNextMeal,
          rise: median(curves.map((c) => c.rise)),
          peakAfterMin: median(curves.map((c) => c.peakAfterMin)),
          at60: typical(curves.map((c) => c.at60)),
          at120: typical(curves.map((c) => c.at120)),
          lateRise: median(curves.map((c) => c.lateRise)),
          curve: mealCurve(ctx, meals),
        },
      ]
    }),
  )
}

/** Found in all samples, so that an episode passing midnight is neither cut short nor missed. */
function episodesBetween(
  ctx: RuleContext,
  kind: Episode['kind'],
  from: number,
  to: number,
): readonly Episode[] {
  return findEpisodes(samplesBetween(ctx.samples, from - DAY, to + DAY), kind, ctx.targetsOn)
    .filter((e) => e.start < to && e.end > from)
    .map((e) =>
      markCompression(e, {
        samples: ctx.samples, status: ctx.input.loopStatus, carbs: ctx.input.carbs, basal: ctx.basal,
      }),
    )
}

export function analyze(input: AnalysisInput, config: RuleConfig = DEFAULT_CONFIG): AnalysisReport {
  const ctx = buildContext(input, config)
  const { clock, targetsOn } = ctx
  const { period } = input
  const start = clock.dayStart(period.startDay)
  const end = clock.dayStart(period.endDay + 1)
  const samples = samplesBetween(ctx.samples, start, end)
  const parts = metricsForPeriod(ctx.samples, period, clock, targetsOn, input.asOf)
  const targetParts = splitByTargets(period, targetsOn)
  const lastPart = targetParts[targetParts.length - 1]!
  const lastSamples = samples.filter((s) => s.day >= lastPart.startDay)
  const days = dayReports(ctx, period)
  const insulin = ctx.insulin.filter((d) => isInPeriod(d.day, period))
  const mealList = findMeals(input, ctx.samples, clock, (day) => lowTreatmentLimit(targetsOn(day))).filter((m) =>
    isInPeriod(m.day, period),
  )
  const before = singleMetrics(ctx, previousPeriod(period))
  const comparable = before !== null && sameTargets(before, parts[parts.length - 1]?.metrics ?? null)
  return {
    period,
    available: [...ctx.available],
    latestReading: ctx.samples[ctx.samples.length - 1]?.time ?? null,
    parts,
    previous: comparable && parts.length === 1 && before.coverage >= MIN_COVERAGE ? before : null,
    veryLow: worstVeryLow(samples, ctx.windowSamples),
    ignoredLows: ctx.ignoredLows,
    agp: targetParts.map((part) => ({
      ...part,
      agp: computeAgp(samples.filter((s) => isInPeriod(s.day, part))),
    })),
    days,
    weeks: weekReports(ctx, period),
    blocks: dayBlocks(input.blockStarts).map((block) =>
      groupReport(
        ctx,
        block.id,
        lastSamples.filter((s) => isInPartOfDay(s.minute, block.from, block.to)),
        lastPart,
        ((block.to - block.from + 1440) % 1440) / 1440,
      ),
    ),
    weekdays: Array.from({ length: 7 }, (_, weekday) =>
      groupReport(
        ctx,
        String(weekday),
        lastSamples.filter((s) => clock.weekday(s.day) === weekday),
        lastPart,
        1 / 7,
      ),
    ),
    lows: episodesBetween(ctx, 'low', start, end),
    highs: episodesBetween(ctx, 'high', start, end),
    insulin,
    basalHours: basalByHour(input, clock, ctx.basal, insulin),
    meals: mealReports(ctx, mealList),
    mealList,
    profileChanges: profileChanges(input.profiles, clock).filter((c) => isInPeriod(c.day, period)),
    loopShare: loopUptime(ctx)?.share ?? null,
    insights: findInsights(ctx),
  }
}

function veryLowShare(samples: readonly Sample[]): number | null {
  const total = coveredMs(samples)
  return total === 0 ? null : (coveredMs(samples.filter((s) => s.mgdl < VERY_LOW)) / total) * 100
}

function worstVeryLow(period: readonly Sample[], latest: readonly Sample[]): VeryLowShare | null {
  const [whole, recent] = [veryLowShare(period), veryLowShare(latest)]
  if (whole === null) return recent === null ? null : { percent: recent, isLatest: true }
  const isLatest = recent !== null && recent > whole
  return { percent: isLatest ? recent : whole, isLatest }
}

function sameTargets(a: Metrics, b: Metrics | null): boolean {
  return b !== null && JSON.stringify(a.targets) === JSON.stringify(b.targets)
}

export type ComparedKey = 'inRange' | 'below' | 'above' | 'mean' | 'cv'

export interface ComparedMetric {
  readonly key: ComparedKey
  readonly before: number
  readonly after: number
  readonly difference: number
  /** False when chance alone could explain the difference. */
  readonly isClear: boolean
}

export type Comparison =
  | {
      readonly kind: 'ok'
      readonly before: Metrics
      readonly after: Metrics
      readonly metrics: readonly ComparedMetric[]
      readonly agpBefore: Agp
      readonly agpAfter: Agp
      /** Pregnancy itself changes insulin needs between the periods. */
      readonly pregnancyWarning: boolean
    }
  | { readonly kind: 'differentTargets' }
  | { readonly kind: 'notEnoughData' }

const MIN_COMPARE_DAYS = 3

export function comparePeriods(
  input: AnalysisInput,
  beforePeriod: Period,
  afterPeriod: Period,
  config: RuleConfig = DEFAULT_CONFIG,
): Comparison {
  const ctx = buildContext(input, config)
  const before = singleMetrics(ctx, beforePeriod)
  const after = singleMetrics(ctx, afterPeriod)
  if (before === null || after === null) {
    const mixed = [beforePeriod, afterPeriod].some((p) => splitByTargets(p, ctx.targetsOn).length > 1)
    return { kind: mixed ? 'differentTargets' : 'notEnoughData' }
  }
  if (!sameTargets(before, after)) return { kind: 'differentTargets' }
  const usable = (period: Period): readonly Metrics[] =>
    dayReports(ctx, period).flatMap((d) =>
      d.metrics !== null && d.metrics.coverage >= MIN_COVERAGE ? [d.metrics] : [],
    )
  const daysBefore = usable(beforePeriod)
  const daysAfter = usable(afterPeriod)
  if (daysBefore.length < MIN_COMPARE_DAYS || daysAfter.length < MIN_COMPARE_DAYS) {
    return { kind: 'notEnoughData' }
  }
  const keys: readonly ComparedKey[] = ['inRange', 'below', 'above', 'mean', 'cv']
  const inPeriod = (period: Period): readonly Sample[] =>
    ctx.samples.filter((s) => isInPeriod(s.day, period))
  return {
    kind: 'ok',
    before,
    after,
    metrics: keys.map((key) => {
      const difference = after[key] - before[key]
      const byDay = bootstrapDifference(daysBefore.map((d) => d[key]), daysAfter.map((d) => d[key]))
      // The figures cover the whole period and the test single days, so they must agree on the direction.
      const isSameDirection = Math.sign(byDay.estimate) === Math.sign(difference)
      return {
        key,
        before: before[key],
        after: after[key],
        difference,
        isClear: excludesZero(byDay) && isSameDirection,
      }
    }),
    agpBefore: computeAgp(inPeriod(beforePeriod)),
    agpAfter: computeAgp(inPeriod(afterPeriod)),
    pregnancyWarning: input.context.some(
      (c) =>
        (c.kind === 'pregnancy' || c.kind === 'afterBirth') &&
        c.startDay <= Math.max(beforePeriod.endDay, afterPeriod.endDay) &&
        (c.endDay === null || c.endDay >= Math.min(beforePeriod.startDay, afterPeriod.startDay)),
    ),
  }
}

export interface DayDetail {
  readonly day: DayNumber
  readonly targets: TargetProfile
  readonly start: number
  readonly end: number
  readonly samples: readonly Sample[]
  readonly basal: RuleContext['basal']
  readonly boluses: AnalysisInput['boluses']
  readonly carbs: AnalysisInput['carbs']
  readonly status: AnalysisInput['loopStatus']
  readonly events: AnalysisInput['events']
  readonly tempTargets: AnalysisInput['tempTargets']
  readonly metrics: Metrics | null
  readonly insulin: InsulinDay | null
  readonly lows: readonly Episode[]
  readonly meals: readonly Meal[]
}

/** Everything the day view draws. */
export function dayDetail(input: AnalysisInput, day: DayNumber): DayDetail {
  const ctx = buildContext({ ...input, period: { startDay: day, endDay: day } }, DEFAULT_CONFIG)
  const start = ctx.clock.dayStart(day)
  const end = ctx.clock.dayStart(day + 1)
  const inDay = <T extends { readonly time: number }>(items: readonly T[]): readonly T[] =>
    items.filter((i) => i.time >= start && i.time < end)
  const overlapping = <T extends { readonly time: number; readonly durationMs: number }>(
    items: readonly T[],
  ): readonly T[] => items.filter((i) => i.time < end && i.time + i.durationMs >= start && i.time > start - DAY)
  const samples = inDay(ctx.samples)
  return {
    day,
    targets: ctx.targetsOn(day),
    start,
    end,
    samples,
    basal: ctx.basal
      .filter((b) => b.start < end && b.end > start)
      .map((b) => ({ ...b, start: Math.max(b.start, start), end: Math.min(b.end, end) })),
    boluses: inDay(input.boluses),
    carbs: inDay(input.carbs),
    status: inDay(input.loopStatus),
    events: inDay(input.events),
    tempTargets: overlapping(input.tempTargets),
    metrics: computeMetrics(
      samples,
      ctx.targetsOn(day),
      periodLength({ startDay: day, endDay: day }, ctx.clock, input.asOf),
    ),
    insulin: ctx.insulin.find((d) => d.day === day) ?? null,
    // Not taken from the context, which leaves out the lows that the user has excluded.
    lows: episodesBetween(ctx, 'low', start, end),
    meals: ctx.meals.filter((m) => m.day === day),
  }
}
