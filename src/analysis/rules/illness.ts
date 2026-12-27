import { coveredMs } from '../metrics'
import { isActiveOn } from '../targets'
import { daysIn } from '../time'
import { DAY, type DayNumber, type RuleId } from '../types'
import type { RuleContext } from './context'

/** Safety and technical checks, which matter just as much during illness. */
const KEEPS_ILL_DAYS: ReadonlySet<RuleId> = new Set(['N1', 'O1'])

function isIll(ctx: RuleContext, day: DayNumber): boolean {
  return ctx.input.context.some((c) => c.kind === 'illness' && isActiveOn(c, day))
}

/**
 * Insulin needs are different during illness, so those days say nothing about ordinary patterns.
 * Without their readings, every rule treats them as days that cannot be judged.
 */
export function withoutIllDays(ctx: RuleContext): RuleContext {
  if (!ctx.input.context.some((c) => c.kind === 'illness')) return ctx
  const isWell = ({ day }: { readonly day: DayNumber }): boolean => !isIll(ctx, day)
  const windowSamples = ctx.windowSamples.filter(isWell)
  const days = daysIn(ctx.window)
  const wellDays = days.filter((day) => !isIll(ctx, day))
  // At least half of the window is asked for, so that a few well days are not taken for all of it.
  const wanted = Math.max(wellDays.length, ctx.config.windowDays / 2) * DAY
  return {
    ...ctx,
    samples: ctx.samples.filter(isWell),
    windowSamples,
    coverage: wellDays.length === days.length ? ctx.coverage : Math.min(1, coveredMs(windowSamples) / wanted),
    lows: ctx.lows.filter(isWell),
    highs: ctx.highs.filter(isWell),
    meals: ctx.meals.filter(isWell),
    insulin: ctx.insulin.filter(isWell),
    days: wellDays,
  }
}

export function contextFor(ruleId: RuleId, all: RuleContext, well: RuleContext): RuleContext {
  return KEEPS_ILL_DAYS.has(ruleId) ? all : well
}
