import type { Episode } from '../episodes'
import { basalBetween } from '../insulin'
import { mean } from '../stats'
import { VERY_LOW } from '../targets'
import { HOUR, MINUTE, type CaveatId, type DayNumber, type Factor, type Insight } from '../types'
import {
  BLOCK_MIN,
  BLOCKS,
  corrections,
  createInsight,
  found,
  isCurrent,
  isInsulinMissing,
  joinParts,
  mergeBlocks,
  missingData,
  seenDays,
  toEvidence,
  type Rule,
  type RuleContext,
  type TimeBlock,
} from './context'
import { hadNoInsulin } from './loopMode'

function countFactor(
  id: Factor['id'],
  episodes: readonly Episode[],
  test: (e: Episode) => boolean,
  isKnown: (e: Episode) => boolean,
): Factor {
  const judged = episodes.filter((e) => isKnown(e) || test(e))
  return { id, count: judged.filter(test).length, total: judged.length }
}

/** What happened before the lows. This is context, not proof of a cause. */
export function lowFactors(ctx: RuleContext, episodes: readonly Episode[]): readonly Factor[] {
  const { input } = ctx
  const manual = corrections(ctx)
  const within = (time: number, end: number, ms: number): boolean => time <= end && end - time <= ms
  const isKnown = (e: Episode): boolean => !isInsulinMissing(ctx, e.start - HOUR, e.start)
  const count = (id: Factor['id'], test: (e: Episode) => boolean): Factor => countFactor(id, episodes, test, isKnown)
  const factors = [
    count('correction', (e) => manual.some((b) => within(b.time, e.start, 4 * HOUR))),
    count('recentSmb', (e) =>
      input.boluses.some((b) => b.type === 'smb' && within(b.time, e.start, 2 * HOUR)),
    ),
    count('basalReduced', (e) => {
      // A disconnected pump gives no basal either, but that is not the loop reacting.
      if (hadNoInsulin(ctx, e.start - HOUR, e.start)) return false
      const amount = basalBetween(ctx.basal, e.start - HOUR, e.start)
      return amount.scheduled > 0 && amount.delivered < 0.5 * amount.scheduled
    }),
    count('afterMeal', (e) =>
      ctx.meals.some((m) => e.start >= m.time && e.start < m.time + m.windowMs),
    ),
    count('tempTarget', (e) =>
      input.tempTargets.some((t) => e.start >= t.time && e.start < t.time + t.durationMs),
    ),
    count('exercise', (e) =>
      exerciseTimes(ctx).some((time) => within(time, e.start, 12 * HOUR)),
    ),
  ]
  return factors.filter((f) => f.count >= 2 && f.count / f.total >= 0.4)
}

/** Entries this close are one session, for example one uploaded and one marked in this app. */
const SAME_SESSION_MS = HOUR

export function exerciseTimes(ctx: RuleContext): readonly number[] {
  const times = [
    ...ctx.input.events.filter((e) => e.type === 'exercise').map((e) => e.time),
    ...ctx.input.tags.filter((t) => t.kind === 'exercise').map((t) => t.time),
  ].sort((a, b) => a - b)
  return times.filter((time, i) => i === 0 || time - times[i - 1]! >= SAME_SESSION_MS)
}

const FIRST_SENSOR_DAY_MS = 24 * HOUR

function lowCaveats(ctx: RuleContext, episodes: readonly Episode[]): readonly CaveatId[] {
  const sensors = ctx.input.events.filter((e) => e.type === 'sensorChange').map((e) => e.time)
  const isEarly = (e: Episode): boolean =>
    sensors.some((time) => e.start >= time && e.start - time < FIRST_SENSOR_DAY_MS)
  return [
    ...(episodes.some((e) => e.possibleCompression) ? (['compression'] as const) : []),
    ...(episodes.some(isEarly) ? (['newSensor'] as const) : []),
  ]
}

const daysOf = (episodes: readonly Episode[]): number => new Set(episodes.map((e) => e.day)).size

/** How deep the lows were. Every insight about lows carries this. */
export function lowSeverity(
  ctx: RuleContext,
  episodes: readonly Episode[],
): Pick<Insight, 'lowest' | 'safetyNotes'> & { readonly veryLowDays: number } {
  const veryLowDays = daysOf(episodes.filter((e) => e.extreme < VERY_LOW))
  return {
    lowest: Math.min(...episodes.map((e) => e.extreme)),
    veryLowDays,
    safetyNotes: veryLowDays >= ctx.config.repeatedVeryLow.minDays ? ['veryLow'] : [],
  }
}

interface LowGroup {
  readonly block: TimeBlock
  readonly items: readonly Episode[]
}

/** The day on which a block that contains the episode begins, for blocks that pass midnight. */
function nightOf(block: TimeBlock, episode: Episode): DayNumber {
  return block.to <= block.from && episode.minute < block.to ? episode.day - 1 : episode.day
}

const nightsIn = ({ block, items }: LowGroup): number =>
  new Set(items.map((e) => nightOf(block, e))).size

function isInBlock(block: TimeBlock, minute: number): boolean {
  return block.to > block.from
    ? minute >= block.from && minute < block.to
    : minute >= block.from || minute < block.to
}

/** Three-hour blocks that start at the other hours, some of which pass midnight. */
const SHIFTED: readonly TimeBlock[] = Array.from({ length: 24 }, (_, hour) => ({
  from: hour * 60,
  to: (hour * 60 + BLOCK_MIN) % 1440,
})).filter(({ from }) => from % BLOCK_MIN !== 0)

/**
 * Lows on both sides of a block edge, which no fixed block would show. Trying more blocks finds more
 * patterns by chance, so these need one more day.
 */
function shiftedGroups(ctx: RuleContext, lows: readonly Episode[]): readonly LowGroup[] {
  const groups = SHIFTED.map((block) => ({ block, items: lows.filter((e) => isInBlock(block, e.minute)) }))
  const best = groups.reduce((a, b) => (nightsIn(b) > nightsIn(a) ? b : a))
  if (nightsIn(best) < ctx.config.recurringLow.minDaysShifted) return []
  const rest = lows.filter((e) => !best.items.includes(e))
  return [best, ...shiftedGroups(ctx, rest)]
}

function lowGroups(ctx: RuleContext): readonly LowGroup[] {
  const fixed = BLOCKS.map((block) => ({
    block,
    items: ctx.lows.filter((e) => isInBlock(block, e.minute)),
  })).filter((g) => nightsIn(g) >= ctx.config.recurringLow.minDays)
  const used = new Set(fixed.flatMap((g) => g.items))
  const isStillCurrent = ({ items }: LowGroup): boolean => isCurrent(ctx, items.map((e) => e.day))
  return [
    ...mergeBlocks(fixed.filter(isStillCurrent)),
    ...shiftedGroups(ctx, ctx.lows.filter((e) => !used.has(e))).filter(isStillCurrent),
  ]
}

function lowInsight(ctx: RuleContext, group: LowGroup): Insight {
  const { block, items } = group
  const { lowest, veryLowDays, safetyNotes } = lowSeverity(ctx, items)
  const days = nightsIn(group)
  return createInsight(ctx, {
    key: `L1-${block.from}`,
    ruleId: 'L1',
    category: 'low',
    blockStartMin: block.from,
    blockEndMin: block.to,
    evidence: items.map(toEvidence),
    params: {
      days,
      // A low can be found on a day that has gaps, so there are never fewer days than lows.
      windowDays: Math.max(days, seenDays(ctx, block).length),
      averageMinutes: Math.round(mean(items.map((e) => (e.end - e.start) / MINUTE))),
      lowest,
      veryLowDays,
      limit: ctx.targetsOn(ctx.window.endDay).lower,
    },
    lowest,
    safetyNotes,
    factors: lowFactors(ctx, items),
    topics: ['corrections', 'isf', 'basal'],
    caveats: lowCaveats(ctx, items),
  })
}

export const recurringLows: Rule = {
  id: 'L1',
  category: 'low',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose'])
    if (missing) return missing
    const insights = lowGroups(ctx).map((group) => lowInsight(ctx, group))
    const { minSeenDays } = ctx.config.recurringLow
    const unseen = BLOCKS.filter((block) => seenDays(ctx, block).length < minSeenDays)
    if (insights.length === 0 && unseen.length === BLOCKS.length) {
      return { kind: 'notEnoughData', reason: 'coverage' }
    }
    return found(insights, joinParts(unseen))
  },
}

export const lowsAfterMeals: Rule = {
  id: 'L2',
  category: 'low',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose', 'carbs'])
    if (missing) return missing
    const { afterMin, marginMin, minCount, minShare } = ctx.config.lowAfterMeal
    const meals = ctx.meals.filter((m) => m.clean)
    if (meals.length < minCount) return { kind: 'notEnoughData', reason: 'events' }
    const hits = meals.flatMap((meal) => {
      const from = meal.time + afterMin * MINUTE
      // A low belongs to the latest meal before it, so that it is not counted for two.
      const next = (meal.nextMealAt ?? Infinity) + afterMin * MINUTE
      const to = Math.min(meal.time + meal.windowMs + marginMin * MINUTE, next)
      const low = ctx.lows.find((e) => e.start >= from && e.start < to)
      return low === undefined ? [] : [{ meal, low }]
    })
    const days = hits.map((h) => h.low.day)
    const enough = hits.length >= minCount && hits.length / meals.length >= minShare
    if (!enough || !isCurrent(ctx, days)) return { kind: 'noPattern' }
    const lows = hits.map((h) => h.low)
    const { lowest, veryLowDays, safetyNotes } = lowSeverity(ctx, lows)
    return found([
      createInsight(ctx, {
        ruleId: 'L2',
        category: 'low',
        evidence: lows.map(toEvidence),
        params: {
          count: hits.length,
          meals: meals.length,
          averageHours: mean(hits.map((h) => (h.low.start - h.meal.time) / HOUR)),
          lowest,
          veryLowDays,
        },
        lowest,
        safetyNotes,
        factors: lowFactors(ctx, lows).filter((f) => f.id !== 'afterMeal'),
        topics: ['carbRatio', 'mealTiming', 'carbEntry'],
        caveats: [
          ...lowCaveats(ctx, lows),
          ...(hits.some((h) => h.meal.slow) ? (['slowAbsorption'] as const) : []),
        ],
      }),
    ])
  },
}

export const lowsAfterExercise: Rule = {
  id: 'E1',
  category: 'low',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose'])
    if (missing) return missing
    const { minCount, minShare, withinHours } = ctx.config.exercise
    const from = ctx.clock.dayStart(ctx.window.startDay)
    const sessions = exerciseTimes(ctx).filter((t) => t >= from && t <= ctx.input.asOf)
    if (sessions.length < minCount) return { kind: 'notEnoughData', reason: 'events' }
    const hits = sessions.flatMap((time, i) => {
      // A low belongs to the session just before it, so that it is not counted twice.
      const next = sessions[i + 1] ?? Infinity
      const low = ctx.lows.find(
        (e) => e.start >= time && e.start < next && e.start - time <= withinHours * HOUR,
      )
      return low === undefined ? [] : [{ time, low }]
    })
    const enough = hits.length >= minCount && hits.length / sessions.length >= minShare
    if (!enough || !isCurrent(ctx, hits.map((h) => h.low.day))) return { kind: 'noPattern' }
    const lows = hits.map((h) => h.low)
    const { lowest, veryLowDays, safetyNotes } = lowSeverity(ctx, lows)
    return found([
      createInsight(ctx, {
        ruleId: 'E1',
        category: 'low',
        evidence: lows.map(toEvidence),
        params: {
          count: hits.length,
          sessions: sessions.length,
          averageHours: mean(hits.map((h) => (h.low.start - h.time) / HOUR)),
          lowest,
          veryLowDays,
        },
        lowest,
        safetyNotes,
        topics: ['exercise'],
        caveats: lowCaveats(ctx, lows),
      }),
    ])
  },
}
