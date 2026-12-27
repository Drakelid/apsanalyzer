import { median } from './stats'
import { isPregnancy, splitByTargets, VERY_LOW, type TargetLookup, type TargetPart } from './targets'
import { sliceByTime, type LocalClock } from './time'
import { MINUTE, type DayNumber, type GlucoseReading, type Period, type TargetProfile } from './types'

export const MIN_COVERAGE = 0.7
export const RELIABLE_DAYS = 14

const LOWEST_VALID = 20
const HIGHEST_VALID = 600
const MAX_READING_MS = 10 * MINUTE
const MAX_SLOW_READING_MS = 16 * MINUTE

/** A reading with the time it stands for, which is what all percentages are based on. */
export interface Sample {
  readonly time: number
  readonly mgdl: number
  readonly weightMs: number
  readonly day: DayNumber
  readonly minute: number
}

export function toSamples(
  readings: readonly GlucoseReading[],
  clock: LocalClock,
  asOf: number,
): readonly Sample[] {
  const valid = readings
    .filter((r) => r.time <= asOf && r.mgdl >= LOWEST_VALID && r.mgdl <= HIGHEST_VALID)
    .sort((a, b) => a.time - b.time)
    .filter((r, i, all) => i === 0 || r.time !== all[i - 1]!.time)
  const steps = valid.slice(1).map((r, i) => r.time - valid[i]!.time)
  const typical = steps.length === 0 ? 5 * MINUTE : median(steps)
  // Some sensors store a value every 15 minutes. A 10-minute limit would make them look incomplete.
  const isSlow = (step: number | undefined): boolean =>
    step !== undefined && step > MAX_READING_MS && step <= MAX_SLOW_READING_MS
  // Two sensors in one period can have different intervals, so slow steps in a row also count.
  const limitAt = (i: number): number =>
    typical > MAX_READING_MS || (isSlow(steps[i]) && (isSlow(steps[i - 1]) || isSlow(steps[i + 1])))
      ? MAX_SLOW_READING_MS
      : MAX_READING_MS
  return valid.map((r, i) => ({
    time: r.time,
    // Whole numbers, as sensors give them. 10.0 mmol/L would otherwise become 180.2 and count as high.
    mgdl: Math.round(r.mgdl),
    weightMs: Math.min(steps[i] ?? typical, limitAt(i)),
    day: clock.dayOf(r.time),
    minute: clock.minuteOf(r.time),
  }))
}

export function samplesBetween(
  samples: readonly Sample[],
  from: number,
  to: number,
): readonly Sample[] {
  return sliceByTime(samples, from, to, (s) => s.time)
}

export function coveredMs(samples: readonly Sample[]): number {
  return samples.reduce((sum, s) => sum + s.weightMs, 0)
}

export function coverageOf(samples: readonly Sample[], from: number, to: number): number {
  if (to <= from) return 0
  return Math.min(1, coveredMs(samplesBetween(samples, from, to)) / (to - from))
}

export type BandId = 'veryLow' | 'low' | 'inRange' | 'high' | 'veryHigh'

export interface Band {
  readonly id: BandId
  readonly percent: number
  readonly from: number | null
  readonly to: number | null
}

export interface Metrics {
  readonly targets: TargetProfile
  readonly bands: readonly Band[]
  readonly inRange: number
  readonly below: number
  readonly veryLow: number
  readonly above: number
  readonly veryHigh: number
  readonly tight: number
  readonly mean: number
  readonly sd: number
  readonly cv: number
  /** Null in pregnancy, where the formula has not been confirmed. */
  readonly gmi: number | null
  /** Null in pregnancy, because its bands are built around 70-180 mg/dL. */
  readonly gri: number | null
  readonly coverage: number
  readonly days: number
  readonly reliable: boolean
}

function percentWhere(samples: readonly Sample[], total: number, test: (mgdl: number) => boolean) {
  return (samples.reduce((sum, s) => (test(s.mgdl) ? sum + s.weightMs : sum), 0) / total) * 100
}

export function bandOf(mgdl: number, targets: TargetProfile): BandId {
  if (mgdl < VERY_LOW) return 'veryLow'
  if (mgdl < targets.lower) return 'low'
  if (mgdl <= targets.upper) return 'inRange'
  return targets.veryHigh !== null && mgdl > targets.veryHigh ? 'veryHigh' : 'high'
}

function computeBands(
  samples: readonly Sample[],
  total: number,
  targets: TargetProfile,
): readonly Band[] {
  const { lower, upper, veryHigh } = targets
  const limits: readonly Omit<Band, 'percent'>[] = [
    { id: 'veryLow', from: null, to: VERY_LOW },
    ...(lower <= VERY_LOW ? [] : [{ id: 'low' as const, from: VERY_LOW, to: lower }]),
    { id: 'inRange', from: lower, to: upper },
    { id: 'high', from: upper, to: veryHigh },
    ...(veryHigh === null ? [] : [{ id: 'veryHigh' as const, from: veryHigh, to: null }]),
  ]
  return limits.map((band) => ({
    ...band,
    percent: percentWhere(samples, total, (v) => bandOf(v, targets) === band.id),
  }))
}

function riskIndex(samples: readonly Sample[], total: number): number {
  const veryLow = percentWhere(samples, total, (v) => v < VERY_LOW)
  const low = percentWhere(samples, total, (v) => v >= VERY_LOW && v < 70)
  const high = percentWhere(samples, total, (v) => v > 180 && v <= 250)
  const veryHigh = percentWhere(samples, total, (v) => v > 250)
  return Math.min(100, 3 * veryLow + 2.4 * low + 1.6 * veryHigh + 0.8 * high)
}

export function gmiFromMean(meanMgdl: number): number {
  return 3.31 + 0.02392 * meanMgdl
}

/** Returns null when there is no glucose data at all. */
export function computeMetrics(
  samples: readonly Sample[],
  targets: TargetProfile,
  totalMs: number,
): Metrics | null {
  const total = coveredMs(samples)
  if (total === 0) return null
  const mean = samples.reduce((sum, s) => sum + s.mgdl * s.weightMs, 0) / total
  const variance = samples.reduce((sum, s) => sum + (s.mgdl - mean) ** 2 * s.weightMs, 0) / total
  const sd = Math.sqrt(variance)
  const bands = computeBands(samples, total, targets)
  const share = (id: BandId): number => bands.find((b) => b.id === id)?.percent ?? 0
  const coverage = totalMs > 0 ? Math.min(1, total / totalMs) : 0
  const days = new Set(samples.map((s) => s.day)).size
  const pregnant = isPregnancy(targets)
  return {
    targets,
    bands,
    inRange: share('inRange'),
    below: share('veryLow') + share('low'),
    veryLow: share('veryLow'),
    above: share('high') + share('veryHigh'),
    veryHigh: percentWhere(samples, total, (v) => v > (targets.veryHigh ?? 250)),
    tight: percentWhere(samples, total, (v) => v >= 70 && v <= 140),
    mean,
    sd,
    cv: (sd / mean) * 100,
    gmi: pregnant ? null : gmiFromMean(mean),
    gri: pregnant ? null : riskIndex(samples, total),
    coverage,
    days,
    reliable: coverage >= MIN_COVERAGE && days >= RELIABLE_DAYS,
  }
}

/** Length of a period up to `asOf`, so that the rest of today does not count as missing data. */
export function periodLength(period: Period, clock: LocalClock, asOf: number): number {
  const end = Math.min(clock.dayStart(period.endDay + 1), asOf)
  return Math.max(0, end - clock.dayStart(period.startDay))
}

export interface MetricsPart extends TargetPart {
  readonly metrics: Metrics | null
}

export function metricsForPeriod(
  samples: readonly Sample[],
  period: Period,
  clock: LocalClock,
  lookup: TargetLookup,
  asOf: number,
): readonly MetricsPart[] {
  return splitByTargets(period, lookup).map((part) => ({
    ...part,
    metrics: computeMetrics(
      samplesBetween(samples, clock.dayStart(part.startDay), clock.dayStart(part.endDay + 1)),
      part.targets,
      periodLength(part, clock, asOf),
    ),
  }))
}

export type GoalStatus = 'met' | 'notMet' | 'none'

export function goalStatus(metrics: Metrics, goal: keyof TargetProfile['goals']): GoalStatus {
  const limit = metrics.targets.goals[goal]
  if (limit === null) return 'none'
  if (goal === 'inRange') return metrics.inRange > limit ? 'met' : 'notMet'
  return metrics[goal] < limit ? 'met' : 'notMet'
}
