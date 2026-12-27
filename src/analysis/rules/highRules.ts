import { MAX_GAP_MS } from '../episodes'
import { samplesBetween, type Sample } from '../metrics'
import { median } from '../stats'
import { MINUTE, type DayNumber, type Insight, type SafetyNoteId } from '../types'
import {
  BLOCKS,
  blockTimes,
  createInsight,
  found,
  isCurrent,
  joinParts,
  mergeBlocks,
  missingData,
  seenDays,
  type Rule,
  type RuleContext,
  type TimeBlock,
} from './context'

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
      if (high === undefined) return []
      // After a meal, the high says more about the meal than about the low.
      if (ctx.meals.some((m) => m.time >= low.start && m.time <= high.time)) return []
      return [{ low, highAt: high.time, peak: Math.max(...after.map((s) => s.mgdl)) }]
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

interface JudgedDay {
  readonly day: DayNumber
  readonly start: number
  readonly end: number
  readonly typical: number
  readonly isHigh: boolean
}

/** A wide range of the user's own must not hide glucose that is high enough to need advice on ketones. */
const highLimit = (ctx: RuleContext, day: DayNumber): number =>
  Math.min(ctx.targetsOn(day).upper, ctx.config.veryHigh.mgdl)

function judgeDays(ctx: RuleContext, block: TimeBlock): readonly JudgedDay[] {
  return seenDays(ctx, block).map((day) => {
    const { start, end } = blockTimes(ctx, day, block)
    const typical = median(samplesBetween(ctx.samples, start, end).map((s) => s.mgdl))
    return { day, start, end, typical, isHigh: typical > highLimit(ctx, day) }
  })
}

/** A gap in the data ends the stretch, because nothing is known about that time. */
function hasLongStretch(samples: readonly Sample[], above: number, length: number): boolean {
  let since: number | null = null
  let previous = -Infinity
  for (const { time, mgdl, weightMs } of samples) {
    if (mgdl <= above) since = null
    else if (since === null || time - previous > MAX_GAP_MS) since = time
    if (since !== null && time + weightMs - since >= length) return true
    previous = time
  }
  return false
}

/** Glucose this high for hours can mean that insulin is not getting through, whatever the cause. */
function highNotes(ctx: RuleContext, days: readonly JudgedDay[]): readonly SafetyNoteId[] {
  const { mgdl, longMin } = ctx.config.veryHigh
  const isVeryHigh = median(days.map((d) => d.typical)) > mgdl
  const hasLong = days.some(({ start, end }) => {
    // Looks a little past the block, because a long stretch rarely keeps to it.
    const near = samplesBetween(ctx.samples, start - longMin * MINUTE, end + longMin * MINUTE)
    return hasLongStretch(near, mgdl, longMin * MINUTE)
  })
  return isVeryHigh || hasLong ? ['ketones'] : []
}

interface JudgedBlock {
  readonly block: TimeBlock
  readonly days: readonly JudgedDay[]
}

const highDays = ({ days }: JudgedBlock): readonly JudgedDay[] => days.filter((d) => d.isHigh)

function isOftenHigh(ctx: RuleContext, judged: JudgedBlock): boolean {
  const { minShare, minEligibleDays } = ctx.config.recurringHigh
  const high = highDays(judged)
  const enough = judged.days.length >= minEligibleDays && high.length / judged.days.length >= minShare
  return enough && isCurrent(ctx, high.map((d) => d.day))
}

/**
 * Neighbouring blocks become one insight, judged again as a whole so that each day counts once. If
 * they were high on different days, they are not one long pattern and stay apart.
 */
function joinBlocks(ctx: RuleContext, blocks: readonly JudgedBlock[]): readonly JudgedBlock[] {
  return mergeBlocks(blocks.map((b) => ({ block: b.block, items: [b] }))).flatMap(({ block, items }) => {
    const whole = { block, days: judgeDays(ctx, block) }
    return isOftenHigh(ctx, whole) ? [whole] : items
  })
}

function highInsight(ctx: RuleContext, judged: JudgedBlock): Insight {
  const { block } = judged
  const high = highDays(judged)
  return createInsight(ctx, {
    key: `H1-${block.from}`,
    ruleId: 'H1',
    category: 'high',
    blockStartMin: block.from,
    blockEndMin: block.to,
    evidence: high.map(({ day, start, end }) => ({ day, start, end })),
    params: {
      days: new Set(high.map((d) => d.day)).size,
      windowDays: judged.days.length,
      typical: Math.round(median(high.map((d) => d.typical))),
      limit: highLimit(ctx, ctx.window.endDay),
    },
    safetyNotes: highNotes(ctx, high),
    topics: ['basal', 'carbRatio', 'mealTiming', 'insulinDelivery'],
  })
}

export const recurringHighs: Rule = {
  id: 'H1',
  category: 'high',
  evaluate: (ctx) => {
    const missing = missingData(ctx, ['glucose'])
    if (missing) return missing
    const { minEligibleDays } = ctx.config.recurringHigh
    const blocks = BLOCKS.map((block) => ({ block, days: judgeDays(ctx, block) }))
    const unseen = blocks.filter((b) => b.days.length < minEligibleDays).map((b) => b.block)
    if (unseen.length === BLOCKS.length) return { kind: 'notEnoughData', reason: 'coverage' }
    const matches = blocks.filter((b) => isOftenHigh(ctx, b))
    return found(joinBlocks(ctx, matches).map((b) => highInsight(ctx, b)), joinParts(unseen))
  },
}
