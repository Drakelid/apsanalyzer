import { basalBetween, type InsulinDay } from '../insulin'
import {
  computeMetrics,
  coverageOf,
  MIN_COVERAGE,
  periodLength,
  samplesBetween,
  type Metrics,
} from '../metrics'
import { bootstrapDifference, bootstrapMean, excludesZero, mean, median, type Interval } from '../stats'
import { lastIndexAtOrBefore, lastDays } from '../time'
import {
  DAY,
  HOUR,
  MINUTE,
  type DayNumber,
  type Evidence,
  type LoopMode,
  type RuleOutcome,
} from '../types'
import {
  BLOCKS,
  blockCovered,
  blockTimes,
  contextForToday,
  createInsight,
  found,
  isCurrent,
  isFasting,
  mergeBlocks,
  missingData,
  windowDays,
  type Rule,
  type RuleContext,
} from './context'

const STEP = 5 * MINUTE

/** The loop mode at a time. Null when nothing is recorded. */
export function loopModeAt(ctx: RuleContext, time: number): LoopMode | null {
  const { loopModes } = ctx.input
  const index = lastIndexAtOrBefore(loopModes, time, (m) => m.start)
  const segment = loopModes[index]
  if (segment === undefined) return null
  if (segment.end === null || time < segment.end) return segment.mode
  // When a limited mode, such as a one-hour disconnect, has run out, the last lasting one applies.
  return loopModes.slice(0, index).findLast((m) => m.end === null)?.mode ?? 'closed'
}

function isLoopActive(ctx: RuleContext, time: number): boolean {
  const mode = loopModeAt(ctx, time)
  return mode === null || mode === 'closed'
}

/** In pregnancy, needs move on so quickly that only days with the current profile are used. */
function settingsDays(ctx: RuleContext): readonly DayNumber[] {
  const from = ctx.pregnancy !== null ? (ctx.lastProfileChange?.day ?? -Infinity) : -Infinity
  return windowDays(ctx).filter((day) => day >= from)
}

interface FastingBlock extends Evidence {
  readonly difference: number
  readonly scheduled: number
  readonly delivered: number
  readonly glucoseChange: number
}

function fastingBlock(ctx: RuleContext, day: DayNumber, from: number, to: number): FastingBlock | null {
  const steps: number[] = []
  for (let t = from; t < to; t += STEP) {
    if (isFasting(ctx, t) && isLoopActive(ctx, t)) steps.push(t)
  }
  if (steps.length * STEP < ctx.config.basal.minFastingMin * MINUTE) return null
  const amounts = steps.map((t) => basalBetween(ctx.basal, t, t + STEP))
  const scheduled = amounts.reduce((sum, a) => sum + a.scheduled, 0)
  if (scheduled <= 0) return null
  const inSteps = new Set(steps.map((t) => Math.floor((t - from) / STEP)))
  const smb = ctx.input.boluses
    .filter((b) => b.type === 'smb' && b.time >= from && b.time < to)
    .filter((b) => inSteps.has(Math.floor((b.time - from) / STEP)))
    .reduce((sum, b) => sum + b.units, 0)
  const delivered = amounts.reduce((sum, a) => sum + a.delivered, 0) + smb
  const glucose = samplesBetween(ctx.samples, from, to)
  return {
    day,
    start: from,
    end: to,
    scheduled,
    delivered,
    difference: (delivered - scheduled) / scheduled,
    glucoseChange: glucose[glucose.length - 1]!.mgdl - glucose[0]!.mgdl,
  }
}

export const loopCompensating: Rule = {
  id: 'B1',
  category: 'settings',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose', 'insulin', 'profiles', 'loop'])
    if (missing) return missing
    const { minDifference, minShare, minEligibleDays } = ctx.config.basal
    let hasEligible = false
    const matches = BLOCKS.flatMap((block) => {
      const eligible = settingsDays(ctx).flatMap((day) => {
        const { start, end } = blockTimes(ctx, day, block)
        if (end > ctx.input.asOf || !blockCovered(ctx, start, end)) return []
        const result = fastingBlock(ctx, day, start, end)
        return result === null ? [] : [result]
      })
      if (eligible.length < minEligibleDays) return []
      hasEligible = true
      const more = eligible.filter((b) => b.difference >= minDifference)
      const less = eligible.filter((b) => b.difference <= -minDifference)
      const main = more.length >= less.length ? more : less
      if (main.length / eligible.length < minShare) return []
      return isCurrent(ctx, main.map((b) => b.day))
        ? [{ block, items: main, direction: main === more ? ('more' as const) : ('less' as const) }]
        : []
    })
    if (!hasEligible) return { kind: 'notEnoughData', reason: 'events' }
    return found(
      (['more', 'less'] as const).flatMap((direction) =>
        mergeBlocks(matches.filter((m) => m.direction === direction)).map(({ block, items }) =>
          createInsight(ctx, {
            key: `B1-${block.from}-${direction}`,
            ruleId: 'B1',
            category: 'settings',
            blockStartMin: block.from,
            blockEndMin: block.to,
            evidence: items.map(({ day, start, end }) => ({ day, start, end })),
            params: {
              direction,
              days: new Set(items.map((b) => b.day)).size,
              percent: Math.round(Math.abs(median(items.map((b) => b.difference))) * 100),
              isFlat: Math.abs(median(items.map((b) => b.glucoseChange))) < 20,
            },
            topics: ['basal'],
            caveats: ['hiddenSettings'],
          }),
        ),
      ),
    )
  },
}

const NIGHT_HOURS = 6

export const overnightDrift: Rule = {
  id: 'B2',
  category: 'settings',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose', 'insulin', 'carbs'])
    if (missing) return missing
    const { minDrift, minShare, minEligibleDays } = ctx.config.overnight
    const nights = settingsDays(ctx).flatMap((day) => {
      const start = ctx.clock.dayStart(day)
      const end = start + NIGHT_HOURS * HOUR
      if (end > ctx.input.asOf || !blockCovered(ctx, start, end)) return []
      const steps = Array.from({ length: NIGHT_HOURS * 4 }, (_, i) => start + i * 15 * MINUTE)
      if (!steps.every((t) => isFasting(ctx, t) && isLoopActive(ctx, t))) return []
      const first = samplesBetween(ctx.samples, start, start + 30 * MINUTE).map((s) => s.mgdl)
      const last = samplesBetween(ctx.samples, end - 30 * MINUTE, end).map((s) => s.mgdl)
      if (first.length === 0 || last.length === 0) return []
      return [{ day, start, end, drift: median(last) - median(first) }]
    })
    if (nights.length < minEligibleDays) return { kind: 'notEnoughData', reason: 'events' }
    const rising = nights.filter((n) => n.drift >= minDrift)
    const falling = nights.filter((n) => n.drift <= -minDrift)
    const main = rising.length >= falling.length ? rising : falling
    if (main.length / nights.length < minShare || !isCurrent(ctx, main.map((n) => n.day))) {
      return { kind: 'noPattern' }
    }
    return found([
      createInsight(ctx, {
        ruleId: 'B2',
        category: 'settings',
        blockStartMin: 0,
        blockEndMin: NIGHT_HOURS * 60,
        evidence: main.map(({ day, start, end }) => ({ day, start, end })),
        params: {
          direction: main === rising ? 'up' : 'down',
          nights: main.length,
          eligible: nights.length,
          drift: Math.round(Math.abs(median(main.map((n) => n.drift)))),
        },
        topics: ['basal', 'mealType'],
        caveats: ['hiddenSettings'],
      }),
    ])
  },
}

function completeDays(ctx: RuleContext, from: DayNumber, to: DayNumber): readonly InsulinDay[] {
  const earliest = ctx.earliestDay ?? -Infinity
  return ctx.insulin.filter((d) => d.complete && d.day >= Math.max(from, earliest) && d.day <= to)
}

export const insulinShift: Rule = {
  id: 'T1',
  category: 'information',
  evaluate: (ctx) => {
    if (ctx.pregnancy !== null) return { kind: 'suppressed', reason: 'pregnancy' }
    const missing = missingData(ctx, ['insulin', 'profiles'])
    if (missing) return missing
    const { recentDays, previousDays, minChange, minRecent, minPrevious } = ctx.config.insulinShift
    const end = ctx.window.endDay
    const recent = completeDays(ctx, end - recentDays + 1, end)
    const previous = completeDays(ctx, end - recentDays - previousDays + 1, end - recentDays)
    if (recent.length < minRecent || previous.length < minPrevious) {
      return { kind: 'notEnoughData', reason: 'days' }
    }
    const now = mean(recent.map((d) => d.total))
    const before = mean(previous.map((d) => d.total))
    const change = (now - before) / before
    if (Math.abs(change) < minChange) return { kind: 'noPattern' }
    return found([
      createInsight(ctx, {
        ruleId: 'T1',
        category: 'information',
        confidence: ctx.coverage >= ctx.config.highConfidenceCoverage ? 'high' : 'medium',
        evidence: recent.map((d) => ({
          day: d.day,
          start: ctx.clock.dayStart(d.day),
          end: ctx.clock.dayStart(d.day + 1),
        })),
        params: {
          direction: change > 0 ? 'up' : 'down',
          percent: Math.round(Math.abs(change) * 100),
          recent: now,
          previous: before,
        },
        topics: ['overall'],
      }),
    ])
  },
}

export function pregnancyWeek(dueDay: DayNumber | null, day: DayNumber): number | null {
  if (dueDay === null) return null
  const week = Math.floor((280 - (dueDay - day)) / 7)
  return week >= 0 && week <= 45 ? week : null
}

export const fallingInsulin: Rule = {
  id: 'N1',
  category: 'urgent',
  evaluate: (shown) => {
    if (!shown.input.context.some((c) => c.kind === 'pregnancy')) return { kind: 'noPattern' }
    const ctx = contextForToday(shown)
    if (ctx.pregnancy === null) return { kind: 'noPattern' }
    const missing = (['insulin', 'profiles'] as const).find((t) => !ctx.available.has(t))
    if (missing !== undefined) return { kind: 'notEnoughData', reason: missing }
    const { recentDays, baselineDays, lookbackDays, minFall, week: weekLimit } = ctx.config.fallingInsulin
    // Today is still running, so the last whole day is the newest one that can be compared.
    const today = ctx.clock.dayOf(ctx.input.asOf)
    const end = Math.min(ctx.window.endDay, today - 1)
    const recent = completeDays(ctx, end - recentDays + 1, end)
    const earlier = completeDays(ctx, end - recentDays - lookbackDays + 1, end - recentDays)
    if (recent.length < recentDays || earlier.length < baselineDays) {
      return { kind: 'notEnoughData', reason: 'insulin' }
    }
    const averages = earlier.flatMap((d) => {
      const group = earlier.filter((o) => o.day > d.day - baselineDays && o.day <= d.day)
      return group.length >= baselineDays - 2 ? [mean(group.map((o) => o.total))] : []
    })
    if (averages.length === 0) return { kind: 'notEnoughData', reason: 'insulin' }
    const highest = Math.max(...averages)
    const now = mean(recent.map((d) => d.total))
    const fall = (highest - now) / highest
    if (fall < minFall) return { kind: 'noPattern' }
    const week = pregnancyWeek(ctx.pregnancy.dueDay, end)
    return found([
      createInsight(ctx, {
        key: `N1-${end}`,
        ruleId: 'N1',
        category: 'urgent',
        confidence: 'high',
        evidence: recent.map((d) => ({
          day: d.day,
          start: ctx.clock.dayStart(d.day),
          end: ctx.clock.dayStart(d.day + 1),
        })),
        params: {
          percent: Math.round(fall * 100),
          contactToday: week === null || week >= weekLimit,
          recent: now,
          previous: highest,
        },
        topics: ['overall'],
      }),
    ])
  },
}

export const siteAge: Rule = {
  id: 'S1',
  category: 'information',
  evaluate: (ctx) => {
    if (!ctx.available.has('glucose')) return { kind: 'notEnoughData', reason: 'glucose' }
    const { minSites, minDifference, maxDays } = ctx.config.siteAge
    const earliest = ctx.earliestDay === null ? -Infinity : ctx.clock.dayStart(ctx.earliestDay)
    const changes = ctx.input.events
      .filter((e) => e.type === 'siteChange' && e.time <= ctx.input.asOf && e.time >= earliest)
      .map((e) => e.time)
      .sort((a, b) => a - b)
    const sites = changes.flatMap((start, i) => {
      const split = start + 2 * DAY
      const end = Math.min(changes[i + 1] ?? ctx.input.asOf, start + maxDays * DAY)
      const enough =
        end - split >= DAY / 2 &&
        coverageOf(ctx.samples, start, split) >= MIN_COVERAGE &&
        coverageOf(ctx.samples, split, end) >= MIN_COVERAGE
      if (!enough) return []
      const average = (from: number, to: number): number =>
        mean(samplesBetween(ctx.samples, from, to).map((s) => s.mgdl))
      return [{ start, split, end, difference: average(split, end) - average(start, split) }]
    })
    if (sites.length < minSites) return { kind: 'notEnoughData', reason: 'events' }
    const difference = bootstrapMean(sites.map((s) => s.difference))
    if (difference.estimate < minDifference || difference.low <= 0) return { kind: 'noPattern' }
    return found([
      createInsight(ctx, {
        ruleId: 'S1',
        category: 'information',
        confidence: sites.length >= 2 * minSites ? 'high' : 'medium',
        impactMinutes: 0,
        evidence: sites.map((s) => ({
          day: ctx.clock.dayOf(s.split),
          start: s.split,
          end: s.end,
        })),
        params: { sites: sites.length, difference: Math.round(difference.estimate) },
        topics: ['siteChange'],
      }),
    ])
  },
}

interface DayMetrics {
  readonly day: DayNumber
  readonly metrics: Metrics
}

export function usableDays(
  ctx: RuleContext,
  from: DayNumber,
  to: DayNumber,
): readonly DayMetrics[] {
  const targets = ctx.targetsOn(ctx.window.endDay)
  const days: DayMetrics[] = []
  for (let day = Math.max(from, ctx.earliestDay ?? -Infinity); day <= to; day++) {
    // A day judged by other targets cannot be compared with today's.
    if (JSON.stringify(ctx.targetsOn(day)) !== JSON.stringify(targets)) continue
    const start = ctx.clock.dayStart(day)
    const end = ctx.clock.dayStart(day + 1)
    if (end > ctx.input.asOf) continue
    const metrics = computeMetrics(samplesBetween(ctx.samples, start, end), targets, end - start)
    if (metrics !== null && metrics.coverage >= MIN_COVERAGE) days.push({ day, metrics })
  }
  return days
}

function changeIn(
  before: readonly DayMetrics[],
  after: readonly DayMetrics[],
  key: 'inRange' | 'below' | 'mean',
): Interval {
  return bootstrapDifference(before.map((d) => d.metrics[key]), after.map((d) => d.metrics[key]))
}

export const profileChangeEffect: Rule = {
  id: 'C1',
  category: 'settings',
  evaluate: (ctx): RuleOutcome => {
    if (!ctx.available.has('profiles')) return { kind: 'notEnoughData', reason: 'profiles' }
    const { minDays, minDaysPregnancy, maxDays } = ctx.config.profileChange
    const needed = ctx.pregnancy === null ? minDays : minDaysPregnancy
    const change = ctx.lastProfileChange
    if (change === null) return { kind: 'noPattern' }
    // The day of the change belongs to neither side.
    const before = usableDays(ctx, change.day - maxDays, change.day - 1)
    const after = usableDays(ctx, change.day + 1, Math.min(change.day + maxDays, ctx.window.endDay))
    if (before.length < needed || after.length < needed) {
      return { kind: 'notEnoughData', reason: 'days' }
    }
    const inRange = changeIn(before, after, 'inRange')
    const below = changeIn(before, after, 'below')
    const average = changeIn(before, after, 'mean')
    return found([
      createInsight(ctx, {
        key: `C1-${change.day}`,
        ruleId: 'C1',
        category: 'settings',
        confidence: ctx.pregnancy === null && before.length >= 10 && after.length >= 10 ? 'high' : 'medium',
        impactMinutes: 0,
        evidence: after.map((d) => ({
          day: d.day,
          start: ctx.clock.dayStart(d.day),
          end: ctx.clock.dayStart(d.day + 1),
        })),
        params: {
          changeDay: change.day,
          profile: change.name,
          daysBefore: before.length,
          daysAfter: after.length,
          inRange: inRange.estimate,
          inRangeClear: excludesZero(inRange),
          below: below.estimate,
          belowClear: excludesZero(below),
          mean: average.estimate,
          meanClear: excludesZero(average),
        },
        topics: ['overall'],
        caveats: ['hiddenSettings', ...(ctx.pregnancy === null ? [] : (['pregnancyChange'] as const))],
      }),
    ])
  },
}

export interface LoopUptime {
  /** Share of time in closed loop with recent status, from 0 to 1. */
  readonly share: number
  readonly gaps: readonly Evidence[]
}

const STATUS_STEP = 15 * MINUTE

/** Nothing is known about the time after the newest record, which may not have been synced yet. */
function newestRecord({ glucose, boluses, tempBasals, loopStatus }: RuleContext['input']): number {
  const newest = [glucose, boluses, tempBasals, loopStatus].map((list) => list.at(-1)?.time ?? -Infinity)
  return Math.max(...newest)
}

export function loopUptime(ctx: RuleContext): LoopUptime | null {
  const { loopStatus, asOf } = ctx.input
  if (loopStatus.length === 0) return null
  // Status is only imported for recent days, so earlier days are unknown rather than down.
  const from = Math.max(ctx.clock.dayStart(ctx.window.startDay), loopStatus[0]!.time)
  const to = Math.min(ctx.clock.dayStart(ctx.window.endDay + 1), asOf, newestRecord(ctx.input))
  if (to - from < 3 * DAY) return null
  let steps = 0
  let good = 0
  for (let t = from; t < to; t += STATUS_STEP) {
    steps++
    const last = loopStatus[lastIndexAtOrBefore(loopStatus, t + STATUS_STEP, (s) => s.time)]
    if (last !== undefined && last.time > t - MINUTE && isLoopActive(ctx, t)) good++
  }
  const times = [...loopStatus.map((s) => s.time).filter((t) => t >= from && t <= to), to]
  const gaps = times.slice(1).flatMap((time, i) => {
    const start = times[i]!
    const isGap = time - start >= ctx.config.loop.gapMin * MINUTE
    return isGap ? [{ day: ctx.clock.dayOf(start), start, end: time }] : []
  })
  return { share: good / steps, gaps }
}

export const loopInterrupted: Rule = {
  id: 'O1',
  category: 'loop',
  evaluate: (ctx) => {
    const uptime = loopUptime(ctx)
    if (uptime === null) return { kind: 'notEnoughData', reason: 'loop' }
    const { minUptime, minGaps } = ctx.config.loop
    if (uptime.share >= minUptime && uptime.gaps.length < minGaps) return { kind: 'noPattern' }
    return found([
      createInsight(ctx, {
        ruleId: 'O1',
        category: 'loop',
        evidence: uptime.gaps,
        params: {
          percent: Math.round(uptime.share * 100),
          gaps: uptime.gaps.length,
          longestHours: Math.max(0, ...uptime.gaps.map((g) => (g.end - g.start) / HOUR)),
        },
        topics: ['loopConnection'],
      }),
    ])
  },
}

export const improvement: Rule = {
  id: 'P1',
  category: 'improvement',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose'])
    if (missing) return missing
    const { minDays, minChange } = ctx.config.improvement
    const recentPeriod = lastDays(ctx.window.endDay, ctx.config.windowDays)
    const recent = usableDays(ctx, recentPeriod.startDay, recentPeriod.endDay)
    const previous = usableDays(
      ctx,
      recentPeriod.startDay - ctx.config.windowDays,
      recentPeriod.startDay - 1,
    )
    if (recent.length < minDays || previous.length < minDays) {
      return { kind: 'notEnoughData', reason: 'days' }
    }
    const inRange = changeIn(previous, recent, 'inRange')
    const below = changeIn(previous, recent, 'below')
    if (inRange.low <= 0 || inRange.estimate < minChange || below.estimate > 0) {
      return { kind: 'noPattern' }
    }
    return found([
      createInsight(ctx, {
        ruleId: 'P1',
        category: 'improvement',
        impactMinutes: 0,
        evidence: recent.map((d) => ({
          day: d.day,
          start: ctx.clock.dayStart(d.day),
          end: ctx.clock.dayStart(d.day + 1),
        })),
        params: {
          points: inRange.estimate,
          now: mean(recent.map((d) => d.metrics.inRange)),
          days: periodLength(recentPeriod, ctx.clock, ctx.input.asOf) / DAY,
        },
        topics: ['overall'],
      }),
    ])
  },
}
