import { coverageOf, samplesBetween, type Sample } from './metrics'
import { isActiveOn } from './targets'
import { isInPartOfDay, type LocalClock } from './time'
import {
  HOUR,
  MINUTE,
  type AnalysisInput,
  type Bolus,
  type CarbEntry,
  type DayNumber,
  type MealStarts,
} from './types'

export type MealPeriod = 'breakfast' | 'lunch' | 'dinner' | 'night'

const MIN_MEAL_GRAMS = 10
/** Smaller entries do not disturb the analysis of another meal. */
const MIN_DISTURBING_GRAMS = 5
const SAME_MEAL_MS = 20 * MINUTE
/** AAPS suggests starting extended carbs one to two hours after the meal. */
const EXTENDED_START_MS = 150 * MINUTE
const AFTER_EXTENDED_MS = 2 * HOUR
const MAX_TREATMENT_GRAMS = 20
const TREATMENT_MARGIN = 10
export const SLOW_WINDOW_HOURS = 6
const MIN_MEAL_COVERAGE = 0.8
const NAUSEA_MS = 4 * HOUR
const BOLUS_BEFORE_MS = 60 * MINUTE
const BOLUS_AFTER_MS = 60 * MINUTE

export interface MealCurve {
  readonly baseline: number
  readonly peak: number
  readonly peakAfterMin: number
  readonly rise: number
  readonly at60: number | null
  readonly at120: number | null
  /** How much glucose climbs again after three hours, having first come down from an earlier peak. */
  readonly lateRise: number
}

export interface Meal {
  readonly time: number
  readonly day: DayNumber
  readonly minute: number
  readonly grams: number
  readonly period: MealPeriod
  readonly slow: boolean
  readonly windowMs: number
  /** No other meal inside the window, unless it was eaten because of a low, and enough glucose data. */
  readonly clean: boolean
  /** First carbs taken for a low inside the window. The curve after this is not only the meal. */
  readonly treatedAt: number | null
  readonly nextMealAt: number | null
  /** Nausea was noted after the meal, so it may not have been absorbed at all. */
  readonly hasNausea: boolean
  /** Largest manual bolus close to the meal. */
  readonly bolusAt: number | null
  readonly curve: MealCurve | null
}

export type MealWithCurve = Meal & { readonly curve: MealCurve }

/** Clean meals whose curve was not changed by treating a low. Only these say something about the meal itself. */
export function readableMeals(meals: readonly Meal[]): readonly MealWithCurve[] {
  return meals.filter((m): m is MealWithCurve => m.clean && m.treatedAt === null && m.curve !== null)
}

interface Group {
  readonly entries: readonly CarbEntry[]
}

function periodOf(minute: number, starts: MealStarts): MealPeriod {
  if (isInPartOfDay(minute, starts.breakfast, starts.lunch)) return 'breakfast'
  if (isInPartOfDay(minute, starts.lunch, starts.dinner)) return 'lunch'
  return isInPartOfDay(minute, starts.dinner, starts.night) ? 'dinner' : 'night'
}

function valueNear(samples: readonly Sample[], time: number): number | null {
  const near = samplesBetween(samples, time - 10 * MINUTE, time + 10 * MINUTE + 1)
  if (near.length === 0) return null
  return near.reduce((best, s) => (Math.abs(s.time - time) < Math.abs(best.time - time) ? s : best)).mgdl
}

function isNearLow(time: number, samples: readonly Sample[], limit: number): boolean {
  return samplesBetween(samples, time - 20 * MINUTE, time + 10 * MINUTE).some((s) => s.mgdl < limit)
}

/** Small amounts eaten while low are treatment, not a meal. */
export function isLowTreatment(
  entry: CarbEntry,
  samples: readonly Sample[],
  lowerLimit: number,
): boolean {
  if (entry.grams > MAX_TREATMENT_GRAMS || entry.durationMs > 0) return false
  return isNearLow(entry.time, samples, lowerLimit + TREATMENT_MARGIN)
}

function groupEntries(entries: readonly CarbEntry[]): readonly Group[] {
  const groups: Group[] = []
  for (const entry of entries) {
    const last = groups[groups.length - 1]
    const start = last?.entries[0]!.time
    const belongs =
      start !== undefined &&
      (entry.time - start <= SAME_MEAL_MS ||
        (entry.durationMs > 0 && entry.time - start <= EXTENDED_START_MS))
    if (last !== undefined && belongs) groups[groups.length - 1] = { entries: [...last.entries, entry] }
    else groups.push({ entries: [entry] })
  }
  return groups
}

export function slowContextHours(input: AnalysisInput, day: DayNumber): number | null {
  for (const item of input.context) {
    if (item.kind === 'slowAbsorption' && isActiveOn(item, day)) return item.windowHours
  }
  return null
}

const MIN_DIP = 10

/** Zero for a single late peak, which has no dip before it. */
function secondRise(early: readonly Sample[], late: readonly Sample[]): number {
  if (early.length === 0 || late.length === 0) return 0
  const first = early.reduce((best, s) => (s.mgdl > best.mgdl ? s : best))
  const dip = Math.min(...early.filter((s) => s.time >= first.time).map((s) => s.mgdl))
  return first.mgdl - dip < MIN_DIP ? 0 : Math.max(0, Math.max(...late.map((s) => s.mgdl)) - dip)
}

function curveOf(samples: readonly Sample[], start: number, end: number): MealCurve | null {
  const before = samplesBetween(samples, start - 30 * MINUTE, start + 1)
  const during = samplesBetween(samples, start, end)
  if (before.length === 0 || during.length === 0) return null
  const baseline = before.reduce((sum, s) => sum + s.mgdl, 0) / before.length
  const peak = during.reduce((best, s) => (s.mgdl > best.mgdl ? s : best))
  const late = during.filter((s) => s.time >= start + 3 * HOUR)
  return {
    baseline,
    peak: peak.mgdl,
    peakAfterMin: Math.round((peak.time - start) / MINUTE),
    rise: peak.mgdl - baseline,
    at60: valueNear(during, start + HOUR),
    at120: valueNear(during, start + 2 * HOUR),
    lateRise: secondRise(during.filter((s) => s.time < start + 3 * HOUR), late),
  }
}

function mainBolus(boluses: readonly Bolus[], mealTime: number): number | null {
  const near = boluses.filter(
    (b) =>
      b.type === 'manual' &&
      !b.isBasal &&
      b.time >= mealTime - BOLUS_BEFORE_MS &&
      b.time <= mealTime + BOLUS_AFTER_MS,
  )
  if (near.length === 0) return null
  return near.reduce((best, b) => (b.units > best.units ? b : best)).time
}

export function findMeals(
  input: AnalysisInput,
  samples: readonly Sample[],
  clock: LocalClock,
  lowerLimitOn: (day: DayNumber) => number,
): readonly Meal[] {
  const entries = input.carbs
    .filter((c) => c.grams > 0 && c.time <= input.asOf)
    .sort((a, b) => a.time - b.time)
  const isTreatment = (c: CarbEntry): boolean =>
    isLowTreatment(c, samples, lowerLimitOn(clock.dayOf(c.time)))
  const treatments = entries.filter(isTreatment)
  const groups = groupEntries(entries.filter((c) => !isTreatment(c) && c.grams >= MIN_DISTURBING_GRAMS))
  const manual = [...input.boluses].filter((b) => b.type === 'manual')

  return groups.flatMap((group, index): readonly Meal[] => {
    const first = group.entries[0]!
    const grams = group.entries.reduce((sum, e) => sum + e.grams, 0)
    if (grams < MIN_MEAL_GRAMS) return []
    const time = first.time
    const day = clock.dayOf(time)
    const minute = clock.minuteOf(time)
    const extended = group.entries.some((e) => e.durationMs > 0)
    const tagged = input.tags.some((t) => t.kind === 'slowMeal' && Math.abs(t.time - time) < MINUTE)
    const slowHours = slowContextHours(input, day)
    const base = Math.max(
      input.absorptionHours,
      slowHours ?? 0,
      tagged ? SLOW_WINDOW_HOURS : 0,
    )
    const lastCarbs = Math.max(...group.entries.map((e) => e.time + e.durationMs))
    const windowMs = Math.max(
      base * HOUR,
      extended ? lastCarbs + AFTER_EXTENDED_MS - time : 0,
    )
    const windowEnd = time + windowMs
    const nextMealAt = groups[index + 1]?.entries[0]!.time ?? null
    const previousStart = groups[index - 1]?.entries[0]!.time ?? -Infinity
    const hasNausea = input.tags.some(
      (t) => t.kind === 'nausea' && t.time >= time && t.time - time <= NAUSEA_MS,
    )
    // A large snack against a low belongs to what followed this meal, so it must not hide that low.
    const inside = groups.slice(index + 1).map((g) => g.entries[0]!.time).filter((t) => t < windowEnd)
    const eatenForLow =
      inside.length > 0 && inside.every((t) => isNearLow(t, samples, lowerLimitOn(clock.dayOf(t))))
    const alone =
      (nextMealAt === null || nextMealAt >= windowEnd || eatenForLow) && time - previousStart >= 2 * HOUR
    const treatedAt = treatments.find((t) => t.time > time && t.time < windowEnd)?.time ?? null
    const covered = coverageOf(samples, time - 30 * MINUTE, windowEnd) >= MIN_MEAL_COVERAGE
    const curveEnd = nextMealAt === null ? windowEnd : Math.min(windowEnd, nextMealAt)
    return [
      {
        time,
        day,
        minute,
        grams,
        period: periodOf(minute, input.mealStarts),
        slow: extended || tagged || slowHours !== null,
        windowMs,
        clean: alone && covered && !hasNausea && windowEnd <= input.asOf,
        treatedAt: eatenForLow ? Math.min(inside[0]!, treatedAt ?? Infinity) : treatedAt,
        nextMealAt,
        hasNausea,
        bolusAt: mainBolus(manual, time),
        curve: hasNausea ? null : curveOf(samples, time, curveEnd),
      },
    ]
  })
}
