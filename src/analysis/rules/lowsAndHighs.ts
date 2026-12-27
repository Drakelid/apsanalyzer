import type { Episode } from '../episodes'
import { basalBetween } from '../insulin'
import { samplesBetween } from '../metrics'
import { mean, median } from '../stats'
import { HOUR, MINUTE, type CaveatId, type Factor } from '../types'
import {
  BLOCKS,
  blockCovered,
  blockTimes,
  corrections,
  createInsight,
  found,
  isCurrent,
  mergeBlocks,
  missingData,
  toEvidence,
  windowDays,
  type Rule,
  type RuleContext,
} from './context'

function countFactor(
  id: Factor['id'],
  episodes: readonly Episode[],
  test: (e: Episode) => boolean,
): Factor {
  return { id, count: episodes.filter(test).length, total: episodes.length }
}

/** What happened before the lows. This is context, not proof of a cause. */
export function lowFactors(ctx: RuleContext, episodes: readonly Episode[]): readonly Factor[] {
  const { input } = ctx
  const manual = corrections(ctx)
  const within = (time: number, end: number, ms: number): boolean => time <= end && end - time <= ms
  const factors = [
    countFactor('correction', episodes, (e) => manual.some((b) => within(b.time, e.start, 4 * HOUR))),
    countFactor('recentSmb', episodes, (e) =>
      input.boluses.some((b) => b.type === 'smb' && within(b.time, e.start, 2 * HOUR)),
    ),
    countFactor('basalReduced', episodes, (e) => {
      const amount = basalBetween(ctx.basal, e.start - HOUR, e.start)
      return amount.scheduled > 0 && amount.delivered < 0.5 * amount.scheduled
    }),
    countFactor('afterMeal', episodes, (e) =>
      ctx.meals.some((m) => e.start >= m.time && e.start < m.time + m.windowMs),
    ),
    countFactor('tempTarget', episodes, (e) =>
      input.tempTargets.some((t) => e.start >= t.time && e.start < t.time + t.durationMs),
    ),
    countFactor('exercise', episodes, (e) =>
      exerciseTimes(ctx).some((time) => within(time, e.start, 12 * HOUR)),
    ),
  ]
  return factors.filter((f) => f.count >= 2 && f.count / f.total >= 0.4)
}

export function exerciseTimes(ctx: RuleContext): readonly number[] {
  return [
    ...ctx.input.events.filter((e) => e.type === 'exercise').map((e) => e.time),
    ...ctx.input.tags.filter((t) => t.kind === 'exercise').map((t) => t.time),
  ].sort((a, b) => a - b)
}

function lowCaveats(episodes: readonly Episode[]): readonly CaveatId[] {
  return episodes.some((e) => e.possibleCompression) ? ['compression'] : []
}

export const recurringLows: Rule = {
  id: 'L1',
  category: 'low',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose'])
    if (missing) return missing
    const matches = BLOCKS.map((block) => ({
      block,
      items: ctx.lows.filter((e) => e.minute >= block.from && e.minute < block.to),
    })).filter(({ items }) => {
      const days = [...new Set(items.map((e) => e.day))]
      return days.length >= ctx.config.recurringLow.minDays && isCurrent(ctx, days)
    })
    return found(
      mergeBlocks(matches).map(({ block, items }) =>
        createInsight(ctx, {
          key: `L1-${block.from}`,
          ruleId: 'L1',
          category: 'low',
          blockStartMin: block.from,
          blockEndMin: block.to,
          evidence: items.map(toEvidence),
          params: {
            days: new Set(items.map((e) => e.day)).size,
            windowDays: windowDays(ctx).length,
            averageMinutes: Math.round(mean(items.map((e) => (e.end - e.start) / MINUTE))),
            lowest: Math.min(...items.map((e) => e.extreme)),
            limit: ctx.targetsOn(ctx.window.endDay).lower,
          },
          factors: lowFactors(ctx, items),
          topics: ['corrections', 'isf', 'basal'],
          caveats: lowCaveats(items),
        }),
      ),
    )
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
      const to = meal.time + meal.windowMs + marginMin * MINUTE
      const low = ctx.lows.find((e) => e.start >= from && e.start < to)
      return low === undefined ? [] : [{ meal, low }]
    })
    const days = hits.map((h) => h.low.day)
    const enough = hits.length >= minCount && hits.length / meals.length >= minShare
    if (!enough || !isCurrent(ctx, days)) return { kind: 'noPattern' }
    const lows = hits.map((h) => h.low)
    return found([
      createInsight(ctx, {
        ruleId: 'L2',
        category: 'low',
        evidence: lows.map(toEvidence),
        params: {
          count: hits.length,
          meals: meals.length,
          averageHours: mean(hits.map((h) => (h.low.start - h.meal.time) / HOUR)),
        },
        factors: lowFactors(ctx, lows).filter((f) => f.id !== 'afterMeal'),
        topics: ['carbRatio', 'mealTiming', 'carbEntry'],
        caveats: hits.some((h) => h.meal.slow) ? ['slowAbsorption'] : [],
      }),
    ])
  },
}

export const highsAfterLows: Rule = {
  id: 'L3',
  category: 'high',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose'])
    if (missing) return missing
    const { minCount, minShare, withinMin } = ctx.config.highAfterLow
    if (ctx.lows.length < minCount) return { kind: 'noPattern' }
    const hits = ctx.lows.flatMap((low) => {
      const upper = ctx.targetsOn(low.day).upper
      const after = samplesBetween(ctx.samples, low.end, low.end + withinMin * MINUTE)
      const high = after.find((s) => s.mgdl > upper)
      return high === undefined
        ? []
        : [{ low, highAt: high.time, peak: Math.max(...after.map((s) => s.mgdl)) }]
    })
    const enough = hits.length >= minCount && hits.length / ctx.lows.length >= minShare
    if (!enough || !isCurrent(ctx, hits.map((h) => h.low.day))) return { kind: 'noPattern' }
    return found([
      createInsight(ctx, {
        ruleId: 'L3',
        category: 'high',
        evidence: hits.map((h) => ({ day: h.low.day, start: h.low.start, end: h.highAt })),
        params: {
          count: hits.length,
          lows: ctx.lows.length,
          typicalPeak: Math.round(median(hits.map((h) => h.peak))),
        },
        topics: ['lowTreatment'],
      }),
    ])
  },
}

export const recurringHighs: Rule = {
  id: 'H1',
  category: 'high',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose'])
    if (missing) return missing
    const { minShare, minEligibleDays } = ctx.config.recurringHigh
    const matches = BLOCKS.flatMap((block) => {
      const days = windowDays(ctx).flatMap((day) => {
        const { start, end } = blockTimes(ctx, day, block)
        if (end > ctx.input.asOf || !blockCovered(ctx, start, end)) return []
        const typical = median(samplesBetween(ctx.samples, start, end).map((s) => s.mgdl))
        return [{ day, start, end, typical, isHigh: typical > ctx.targetsOn(day).upper }]
      })
      const high = days.filter((d) => d.isHigh)
      const enough = days.length >= minEligibleDays && high.length / days.length >= minShare
      return enough && isCurrent(ctx, high.map((d) => d.day)) ? [{ block, items: high }] : []
    })
    return found(
      mergeBlocks(matches).map(({ block, items }) =>
        createInsight(ctx, {
          key: `H1-${block.from}`,
          ruleId: 'H1',
          category: 'high',
          blockStartMin: block.from,
          blockEndMin: block.to,
          evidence: items.map(({ day, start, end }) => ({ day, start, end })),
          params: {
            days: new Set(items.map((d) => d.day)).size,
            windowDays: windowDays(ctx).length,
            typical: Math.round(median(items.map((d) => d.typical))),
            limit: ctx.targetsOn(ctx.window.endDay).upper,
          },
          topics: ['basal', 'carbRatio', 'mealTiming'],
        }),
      ),
    )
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
    const hits = sessions.flatMap((time) => {
      const low = ctx.lows.find((e) => e.start >= time && e.start - time <= withinHours * HOUR)
      return low === undefined ? [] : [{ time, low }]
    })
    const enough = hits.length >= minCount && hits.length / sessions.length >= minShare
    if (!enough || !isCurrent(ctx, hits.map((h) => h.low.day))) return { kind: 'noPattern' }
    return found([
      createInsight(ctx, {
        ruleId: 'E1',
        category: 'low',
        evidence: hits.map((h) => toEvidence(h.low)),
        params: {
          count: hits.length,
          sessions: sessions.length,
          averageHours: mean(hits.map((h) => (h.low.start - h.time) / HOUR)),
        },
        topics: ['exercise'],
      }),
    ])
  },
}
