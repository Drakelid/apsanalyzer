import { lastIndexAtOrBefore } from '../time'
import { MINUTE, type CaveatId, type LoopMode, type LoopModeSegment } from '../types'
import type { RuleContext } from './context'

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

/** Without any record, the loop is taken to be closed, which `modeCaveats` then says. */
export function isLoopActive(ctx: RuleContext, time: number): boolean {
  const mode = loopModeAt(ctx, time)
  return mode === null || mode === 'closed'
}

/** Older versions of AAPS only upload a mode when it changes, so it can be unknown at first. */
export function modeCaveats(ctx: RuleContext): readonly CaveatId[] {
  return loopModeAt(ctx, ctx.clock.dayStart(ctx.window.startDay)) === null ? ['unknownMode'] : []
}

const JOIN_MS = 5 * MINUTE

interface Stretch {
  readonly start: number
  readonly end: number
}

/** Times between two moments when the pump was recorded as disconnected or suspended. */
export function noInsulinBetween(ctx: RuleContext, from: number, to: number): readonly Stretch[] {
  const { loopModes } = ctx.input
  const isStopped = ({ mode }: LoopModeSegment): boolean => mode === 'noInsulin'
  const single = loopModes.flatMap((segment, i) => {
    if (!isStopped(segment)) return []
    const start = Math.max(from, segment.start)
    const end = Math.min(to, segment.end ?? Infinity, loopModes[i + 1]?.start ?? Infinity)
    return end > start ? [{ start, end }] : []
  })
  // Disconnecting again when an hour has run out makes one long stretch, not two short ones.
  return single.reduce<readonly Stretch[]>((joined, next) => {
    const last = joined.at(-1)
    return last !== undefined && next.start - last.end <= JOIN_MS
      ? [...joined.slice(0, -1), { start: last.start, end: next.end }]
      : [...joined, next]
  }, [])
}

export function hadNoInsulin(ctx: RuleContext, from: number, to: number): boolean {
  return noInsulinBetween(ctx, from, to).length > 0
}
