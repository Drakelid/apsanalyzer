import { readableMeals, type Meal, type MealPeriod, type MealWithCurve } from '../meals'
import { samplesBetween, type Sample } from '../metrics'
import { bootstrapDifference, excludesZero, median } from '../stats'
import { sliceByTime } from '../time'
import { MINUTE, type Evidence, type Factor, type RuleOutcome } from '../types'
import {
  createInsight,
  found,
  isCurrent,
  missingData,
  type Rule,
  type RuleContext,
} from './context'

function mealEvidence(meals: readonly Meal[]): readonly Evidence[] {
  return meals.map((m) => ({ day: m.day, start: m.time, end: m.time + m.windowMs }))
}

/** When the loop stopped counting carbs from a meal. Null when it reported none, or never stopped. */
function carbsGoneAt(ctx: RuleContext, meal: Meal): number | null {
  const reported = sliceByTime(
    ctx.input.loopStatus, meal.time, meal.time + meal.windowMs, (s) => s.time,
  ).filter((s) => s.cob !== null)
  const first = reported.findIndex((s) => s.cob! > 0)
  if (first === -1) return null
  return reported.slice(first).find((s) => s.cob === 0)?.time ?? null
}

/** Meals where glucose went on rising after the loop had stopped counting their carbs. */
function carbsGoneFactor(ctx: RuleContext, meals: readonly Meal[]): readonly Factor[] {
  const { minCount, minRise } = ctx.config.carbsGone
  const count = meals.filter((meal) => {
    const gone = carbsGoneAt(ctx, meal)
    if (gone === null) return false
    const after = samplesBetween(ctx.samples, gone, meal.time + meal.windowMs).map((s) => s.mgdl)
    return after.length > 0 && Math.max(...after) - after[0]! >= minRise
  }).length
  return count >= minCount ? [{ id: 'carbsGone', count, total: meals.length }] : []
}

const PERIODS: readonly MealPeriod[] = ['breakfast', 'lunch', 'dinner', 'night']

export const largeMealRise: Rule = {
  id: 'H2',
  category: 'high',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose', 'carbs'])
    if (missing) return missing
    const { minMeals, minRise, minRisePregnancy } = ctx.config.mealRise
    const needed = ctx.pregnancy === null ? minRise : minRisePregnancy
    const readable = readableMeals(ctx.meals)
    // Slow and ordinary meals rise differently, so they are never averaged together.
    const groups = PERIODS.flatMap((period) =>
      [false, true].map((slow) => ({
        period,
        slow,
        meals: readable.filter((m) => m.period === period && m.slow === slow),
      })),
    ).filter((g) => g.meals.length >= minMeals)
    if (groups.length === 0) return { kind: 'notEnoughData', reason: 'events' }
    return found(
      groups
        .filter((g) => median(g.meals.map((m) => m.curve.rise)) > needed)
        .filter((g) => isCurrent(ctx, g.meals.map((m) => m.day)))
        .map(({ period, slow, meals }) =>
          createInsight(ctx, {
            key: `H2-${period}-${slow ? 'slow' : 'ordinary'}`,
            ruleId: 'H2',
            category: 'high',
            evidence: mealEvidence(meals),
            factors: carbsGoneFactor(ctx, meals),
            params: {
              period,
              slow,
              meals: meals.length,
              rise: Math.round(median(meals.map((m) => m.curve.rise))),
              peakAfterMin: Math.round(median(meals.map((m) => m.curve.peakAfterMin))),
              lateRise: Math.round(median(meals.map((m) => m.curve.lateRise))),
            },
            topics: ['carbRatio', 'mealTiming', 'carbEntry'],
            caveats: slow ? ['slowAbsorption'] : [],
          }),
        ),
    )
  },
}

export const bolusTiming: Rule = {
  id: 'H3',
  category: 'information',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose', 'carbs', 'insulin'])
    if (missing) return missing
    // An earlier bolus could make early lows worse when food is absorbed slowly.
    const slowness = [slowMeals, earlyLowLateHigh].some((r) => r.evaluate(ctx).kind === 'found')
    if (slowness) return { kind: 'suppressed', reason: 'slowAbsorption' }
    const { earlyMin, minPerGroup, minDifference } = ctx.config.bolusTiming
    const withBolus = readableMeals(ctx.meals).flatMap((meal) =>
      meal.bolusAt === null || meal.slow
        ? []
        : [{ meal, early: meal.time - meal.bolusAt >= earlyMin * MINUTE }],
    )
    const early = withBolus.filter((m) => m.early).map((m) => m.meal)
    const later = withBolus.filter((m) => !m.early).map((m) => m.meal)
    if (early.length < minPerGroup || later.length < minPerGroup) {
      return ctx.meals.some((m) => m.slow)
        ? { kind: 'suppressed', reason: 'slowAbsorption' }
        : { kind: 'notEnoughData', reason: 'events' }
    }
    const rises = (meals: readonly MealWithCurve[]): readonly number[] => meals.map((m) => m.curve.rise)
    const difference = bootstrapDifference(rises(later), rises(early), median)
    if (!excludesZero(difference) || difference.estimate > -minDifference) return { kind: 'noPattern' }
    return found([
      createInsight(ctx, {
        ruleId: 'H3',
        category: 'information',
        evidence: mealEvidence(early),
        params: {
          early: early.length,
          later: later.length,
          difference: Math.round(-difference.estimate),
          minutes: earlyMin,
        },
        topics: ['mealTiming'],
      }),
    ])
  },
}

interface Rise {
  readonly start: Sample
  readonly end: Sample
}

/** Fast rises, at most one per two hours. */
function fastRises(ctx: RuleContext): readonly Rise[] {
  const { minRise, withinMin } = ctx.config.unannounced
  const samples = ctx.windowSamples
  const rises: Rise[] = []
  let notBefore = -Infinity
  let head = 0
  for (const [i, start] of samples.entries()) {
    if (start.time < notBefore) continue
    head = Math.max(head, i)
    while (head + 1 < samples.length && samples[head + 1]!.time - start.time <= withinMin * MINUTE) head++
    const end = samples.slice(i, head + 1).find((s) => s.mgdl - start.mgdl >= minRise)
    if (end === undefined) continue
    rises.push({ start, end })
    notBefore = start.time + 120 * MINUTE
  }
  return rises
}

export const unannouncedMeals: Rule = {
  id: 'H4',
  category: 'information',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose'])
    if (missing) return missing
    const { noCarbsMin, minCount } = ctx.config.unannounced
    const hits = fastRises(ctx).filter(({ start }) => {
      const near = ctx.input.carbs.some((c) => Math.abs(c.time - start.time) <= noCarbsMin * MINUTE)
      const absorbing = ctx.meals.some((m) => start.time >= m.time && start.time < m.time + m.windowMs)
      // A rise out of a low is usually its treatment, which L3 covers.
      const afterLow = ctx.lows.some(
        (e) => start.time >= e.start - 15 * MINUTE && start.time <= e.end + 30 * MINUTE,
      )
      return !near && !absorbing && !afterLow
    })
    const days = hits.map((h) => h.start.day)
    if (hits.length < minCount || !isCurrent(ctx, days)) return { kind: 'noPattern' }
    return found([
      createInsight(ctx, {
        ruleId: 'H4',
        category: 'information',
        evidence: hits.map((h) => ({ day: h.start.day, start: h.start.time, end: h.end.time })),
        params: { count: hits.length, days: new Set(days).size },
        topics: ['carbEntry'],
      }),
    ])
  },
}

export const slowMeals: Rule = {
  id: 'M1',
  category: 'information',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose', 'carbs'])
    if (missing) return missing
    const { minMeals, minShare, latePeakMin, minLateRise, minRise } = ctx.config.slowMeals
    const meals = readableMeals(ctx.meals)
    if (meals.length < minMeals) return { kind: 'notEnoughData', reason: 'events' }
    const late = meals.filter(
      ({ curve }) =>
        (curve.rise >= minRise && curve.peakAfterMin > latePeakMin) || curve.lateRise >= minLateRise,
    )
    if (late.length / meals.length < minShare || !isCurrent(ctx, late.map((m) => m.day))) {
      return { kind: 'noPattern' }
    }
    return found([
      createInsight(ctx, {
        ruleId: 'M1',
        category: 'information',
        evidence: mealEvidence(late),
        factors: carbsGoneFactor(ctx, late),
        params: {
          count: late.length,
          meals: meals.length,
          peakAfterMin: Math.round(median(late.map((m) => m.curve.peakAfterMin))),
          alreadyLonger: late.every((m) => m.slow),
        },
        topics: ['mealType', 'mealTiming'],
      }),
    ])
  },
}

export const earlyLowLateHigh: Rule = {
  id: 'M2',
  category: 'low',
  evaluate: (ctx): RuleOutcome => {
    const missing = missingData(ctx, ['glucose', 'carbs', 'insulin'])
    if (missing) return missing
    const { minCount, lowWithinMin, highFromMin, highToMin } = ctx.config.earlyLowLateHigh
    const hits = ctx.meals.flatMap((meal) => {
      if (meal.bolusAt === null || meal.hasNausea) return []
      const bolusAt = meal.bolusAt
      const low = ctx.lows.find(
        (e) => e.start >= bolusAt && e.start - bolusAt <= lowWithinMin * MINUTE,
      )
      if (low === undefined) return []
      const from = meal.time + highFromMin * MINUTE
      // After the next meal, a high no longer says anything about this one.
      const to = Math.min(meal.time + highToMin * MINUTE, meal.nextMealAt ?? Infinity)
      const upper = ctx.targetsOn(meal.day).upper
      const high = samplesBetween(ctx.samples, from, to).find((s) => s.mgdl > upper)
      return high === undefined ? [] : [{ meal, low, high }]
    })
    if (hits.length < minCount || !isCurrent(ctx, hits.map((h) => h.meal.day))) {
      return { kind: 'noPattern' }
    }
    return found([
      createInsight(ctx, {
        ruleId: 'M2',
        category: 'low',
        evidence: hits.map((h) => ({ day: h.meal.day, start: h.meal.time, end: h.high.time })),
        impactMinutes: hits.reduce((sum, h) => sum + (h.low.end - h.low.start) / MINUTE, 0),
        params: {
          count: hits.length,
          lowAfterMin: Math.round(median(hits.map((h) => (h.low.start - h.meal.time) / MINUTE))),
          highAfterMin: Math.round(median(hits.map((h) => (h.high.time - h.meal.time) / MINUTE))),
        },
        topics: ['mealTiming', 'mealType', 'carbEntry'],
        caveats: hits.some((h) => h.meal.treatedAt !== null) ? ['treatmentCarbs'] : [],
      }),
    ])
  },
}
