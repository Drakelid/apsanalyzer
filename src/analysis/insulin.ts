import { lastIndexAtOrBefore, type LocalClock } from './time'
import {
  HOUR,
  type AnalysisInput,
  type Bolus,
  type DayNumber,
  type Period,
  type ProfileSegment,
  type ScheduleBlock,
  type TempBasal,
} from './types'

export interface BasalSegment {
  readonly start: number
  readonly end: number
  /** Units per hour. */
  readonly delivered: number
  readonly scheduled: number
}

export function scheduleValue(blocks: readonly ScheduleBlock[], minute: number): number | null {
  if (blocks.length === 0) return null
  const index = lastIndexAtOrBefore(blocks, minute, (b) => b.startMin)
  return blocks[Math.max(0, index)]!.value
}

export function profileAt(profiles: readonly ProfileSegment[], time: number): ProfileSegment | null {
  return profiles[lastIndexAtOrBefore(profiles, time, (p) => p.start)] ?? null
}

/** Each temp basal, cut short where the next one starts. One that only cancels another has no length. */
function cutTemps(temps: readonly TempBasal[]): readonly TempBasal[] {
  const sorted = [...temps].sort((a, b) => a.time - b.time)
  return sorted.map((temp, i) => {
    const next = sorted[i + 1]?.time ?? Infinity
    return { ...temp, durationMs: Math.min(temp.durationMs, next - temp.time) }
  })
}

function boundaries(
  input: AnalysisInput,
  temps: readonly TempBasal[],
  clock: LocalClock,
  from: number,
  to: number,
): readonly number[] {
  const points = new Set<number>([from, to])
  const add = (time: number): void => {
    if (time > from && time < to) points.add(time)
  }
  temps.forEach((t) => {
    add(t.time)
    add(t.time + t.durationMs)
  })
  input.profiles.forEach((p) => add(p.start))
  const blockStarts = new Set(input.profiles.flatMap((p) => p.basal.map((b) => b.startMin)))
  // The local time jumps when the clock is changed, and with it the place in the schedule.
  input.offsets.forEach((o) => add(o.from))
  for (let day = clock.dayOf(from); day <= clock.dayOf(to); day++) {
    add(clock.dayStart(day))
    blockStarts.forEach((minute) => add(clock.timeAt(day, minute)))
  }
  return [...points].sort((a, b) => a - b)
}

/** Delivered and scheduled basal side by side. Time without a known profile is left out. */
export function buildBasal(
  input: AnalysisInput,
  clock: LocalClock,
  from: number,
  to: number,
): readonly BasalSegment[] {
  if (to <= from) return []
  const temps = cutTemps(input.tempBasals).filter((temp) => temp.durationMs > 0)
  const points = boundaries(input, temps, clock, from, to)
  const segments: BasalSegment[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]!
    const profile = profileAt(input.profiles, start)
    const scheduled = profile && scheduleValue(profile.basal, clock.minuteOf(start))
    if (scheduled === null) continue
    const temp = temps[lastIndexAtOrBefore(temps, start, (t) => t.time)]
    const isTemp = temp !== undefined && start < temp.time + temp.durationMs
    segments.push({
      start,
      end: points[i + 1]!,
      delivered: isTemp ? temp.rate : scheduled,
      scheduled,
    })
  }
  return segments
}

export interface BasalAmount {
  readonly delivered: number
  readonly scheduled: number
  readonly coveredMs: number
}

export function basalBetween(
  segments: readonly BasalSegment[],
  from: number,
  to: number,
): BasalAmount {
  let delivered = 0
  let scheduled = 0
  let covered = 0
  const first = Math.max(0, lastIndexAtOrBefore(segments, from, (s) => s.start))
  for (let i = first; i < segments.length && segments[i]!.start < to; i++) {
    const segment = segments[i]!
    const length = Math.min(segment.end, to) - Math.max(segment.start, from)
    if (length <= 0) continue
    delivered += (segment.delivered * length) / HOUR
    scheduled += (segment.scheduled * length) / HOUR
    covered += length
  }
  return { delivered, scheduled, coveredMs: covered }
}

export interface InsulinDay {
  readonly day: DayNumber
  /** Null when nothing is known about it. */
  readonly basal: number | null
  readonly manual: number
  readonly smb: number
  readonly total: number
  /** False when records seem to be missing, so that a gap is never read as less insulin. */
  readonly complete: boolean
}

const COMPLETE_HOURS = 20
/** Loop status is only imported for recent days. Older days show fewer signs of activity. */
const COMPLETE_HOURS_NO_STATUS = 12
const FULL_DAY_SHARE = 0.95
/**
 * A loop adjusts insulin many times a day. Longer without any treatment means that records are
 * missing, even when the loop status still arrives.
 */
const MAX_TREATMENT_GAP_MS = 5 * HOUR

/** A gap can pass midnight. This much of it is enough to leave a day out. */
const MAX_GAP_IN_DAY_MS = HOUR
/**
 * Without any treatment for this long, not even the scheduled basal can be taken for given. It is more
 * than a day, because without a loop, a bolus at about the same time every day can be all there is.
 */
const UNKNOWN_AFTER_MS = 30 * HOUR

export interface Span {
  readonly start: number
  readonly end: number
}

function treatmentGaps(input: AnalysisInput, least: number): readonly Span[] {
  const spans = [...cutTemps(input.tempBasals), ...input.boluses]
    .map((t) => ({ start: t.time, end: t.time + (t.durationMs ?? 0) }))
    .sort((a, b) => a.start - b.start)
  const gaps: Span[] = []
  let knownUntil = -Infinity
  for (const span of [...spans, { start: input.asOf, end: input.asOf }]) {
    if (span.start - knownUntil >= least) gaps.push({ start: knownUntil, end: span.start })
    knownUntil = Math.max(knownUntil, span.end)
  }
  return gaps
}

export function overlapMs(a: Span, b: Span): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start))
}

/** Times for which insulin records are missing, so that nothing can be said about insulin. */
export function insulinGaps(input: AnalysisInput): readonly Span[] {
  return treatmentGaps(input, UNKNOWN_AFTER_MS)
}

/** Leaves out the gaps, so that a schedule is not read as a delivery. */
export function knownBasal(gaps: readonly Span[], basal: readonly BasalSegment[]): readonly BasalSegment[] {
  return gaps.reduce<readonly BasalSegment[]>(
    (segments, gap) =>
      segments.flatMap((s) => {
        if (overlapMs(s, gap) === 0) return [s]
        const before = { ...s, end: Math.min(s.end, gap.start) }
        const after = { ...s, start: Math.max(s.start, gap.end) }
        return [before, after].filter((part) => part.end > part.start)
      }),
    basal,
  )
}

const latest = (...lists: readonly (readonly { readonly time: number }[])[]): number =>
  lists.flat().reduce((max, { time }) => Math.max(max, time), -Infinity)

export interface TreatmentsStopped {
  /** Time of the last insulin. */
  readonly insulin: number
  /** Time of the last carbs. Null when they still arrive, or when there never were any. */
  readonly carbs: number | null
}

/**
 * When insulin stopped arriving although glucose continues, for example because the upload was turned
 * off. Null when it has not, or when there never was any. Carbs alone are no sign of this, because
 * many people do not enter them every day.
 */
export function treatmentsStoppedAt(input: AnalysisInput): TreatmentsStopped | null {
  const glucose = latest(input.glucose)
  const hasStopped = (time: number): boolean => Number.isFinite(time) && glucose - time >= UNKNOWN_AFTER_MS
  const insulin = latest(input.boluses, input.tempBasals)
  const carbs = latest(input.carbs)
  return hasStopped(insulin) ? { insulin, carbs: hasStopped(carbs) ? carbs : null } : null
}

/**
 * Up to when the loop can be judged. Time after the newest record may not have been synced yet, and
 * when only glucose still arrives, it is the upload that has stopped, which says nothing about the loop.
 */
export function loopKnownUntil(input: AnalysisInput): number {
  const loop = latest(input.boluses, input.tempBasals, input.loopStatus)
  const newest = Math.max(loop, latest(input.glucose))
  return newest - loop >= UNKNOWN_AFTER_MS ? loop : newest
}

/** The part of a bolus given on one day. An extended bolus can pass midnight. */
function unitsWithin(bolus: Bolus, day: Span): number {
  const duration = bolus.durationMs ?? 0
  if (duration <= 0) return bolus.units
  const share = overlapMs({ start: bolus.time, end: bolus.time + duration }, day) / duration
  return bolus.units * share
}

function bolusesByDay(boluses: readonly Bolus[], clock: LocalClock): ReadonlyMap<DayNumber, Bolus[]> {
  const byDay = new Map<DayNumber, Bolus[]>()
  for (const bolus of boluses) {
    const last = clock.dayOf(bolus.time + Math.max(0, (bolus.durationMs ?? 0) - 1))
    for (let day = clock.dayOf(bolus.time); day <= last; day++) {
      const list = byDay.get(day)
      if (list === undefined) byDay.set(day, [bolus])
      else list.push(bolus)
    }
  }
  return byDay
}

function hoursWithRecords(times: readonly number[], clock: LocalClock) {
  const hours = new Map<DayNumber, Set<number>>()
  for (const time of times) {
    const day = clock.dayOf(time)
    const set = hours.get(day) ?? new Set<number>()
    set.add(Math.floor(clock.minuteOf(time) / 60))
    hours.set(day, set)
  }
  return hours
}

export function insulinDays(
  input: AnalysisInput,
  clock: LocalClock,
  basal: readonly BasalSegment[],
  period: Period,
): readonly InsulinDay[] {
  const statusHours = hoursWithRecords(input.loopStatus.map((s) => s.time), clock)
  const activity = hoursWithRecords(
    [
      ...input.loopStatus.map((s) => s.time),
      ...input.tempBasals.map((t) => t.time),
      ...input.boluses.map((b) => b.time),
    ],
    clock,
  )
  const byDay = bolusesByDay(input.boluses, clock)
  const gaps = treatmentGaps(input, MAX_TREATMENT_GAP_MS)
  const result: InsulinDay[] = []
  for (let day = period.startDay; day <= period.endDay; day++) {
    const start = clock.dayStart(day)
    const end = clock.dayStart(day + 1)
    const amount = basalBetween(basal, start, end)
    const boluses = byDay.get(day) ?? []
    const sum = (test: (b: Bolus) => boolean): number =>
      boluses.filter(test).reduce((total, b) => total + unitsWithin(b, { start, end }), 0)
    const extraBasal = sum((b) => b.isBasal && b.type !== 'priming')
    const smb = sum((b) => !b.isBasal && b.type === 'smb')
    const manual = sum((b) => !b.isBasal && b.type === 'manual')
    const basalUnits = amount.delivered + extraBasal
    const needed = statusHours.has(day) ? COMPLETE_HOURS : COMPLETE_HOURS_NO_STATUS
    result.push({
      day,
      basal: amount.coveredMs === 0 && basalUnits === 0 ? null : basalUnits,
      manual,
      smb,
      total: basalUnits + manual + smb,
      complete:
        input.asOf >= end &&
        amount.coveredMs >= FULL_DAY_SHARE * (end - start) &&
        (activity.get(day)?.size ?? 0) >= needed &&
        !gaps.some((gap) => overlapMs(gap, { start, end }) >= MAX_GAP_IN_DAY_MS),
    })
  }
  return result
}

export interface BasalHour {
  readonly hour: number
  /** Average units per hour of day, over the complete days. */
  readonly delivered: number
  readonly scheduled: number
  readonly smb: number
}

export function basalByHour(
  input: AnalysisInput,
  clock: LocalClock,
  basal: readonly BasalSegment[],
  days: readonly InsulinDay[],
): readonly BasalHour[] {
  const complete = days.filter((d) => d.complete)
  if (complete.length === 0) return []
  const completeDays = new Set(complete.map((d) => d.day))
  const smbByHour = Array.from({ length: 24 }, () => 0)
  for (const bolus of input.boluses) {
    if (bolus.type !== 'smb' || !completeDays.has(clock.dayOf(bolus.time))) continue
    const hour = Math.floor(clock.minuteOf(bolus.time) / 60)
    smbByHour[hour] = smbByHour[hour]! + bolus.units
  }
  return smbByHour.map((smb, hour) => {
    const amounts = complete.map((d) => {
      const start = clock.timeAt(d.day, hour * 60)
      return basalBetween(basal, start, start + HOUR)
    })
    const average = (key: 'delivered' | 'scheduled'): number =>
      amounts.reduce((sum, a) => sum + a[key], 0) / complete.length
    return {
      hour,
      delivered: average('delivered'),
      scheduled: average('scheduled'),
      smb: smb / complete.length,
    }
  })
}
