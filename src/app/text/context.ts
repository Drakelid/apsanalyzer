import type { HealthContext } from '../../analysis/types'
import { formatShortDay } from './format'

export const CONTEXT_NAMES: Readonly<Record<HealthContext['kind'], string>> = {
  slowAbsorption: 'Slow food absorption',
  illness: 'Illness',
  pregnancy: 'Pregnancy',
  afterBirth: 'After birth',
}

export function contextText(context: HealthContext): string {
  const { startDay, endDay } = context
  const time = endDay === null
    ? `since ${formatShortDay(startDay)}`
    : `${formatShortDay(startDay)} – ${formatShortDay(endDay)}`
  return context.kind === 'slowAbsorption' ? `${time}, meals followed for ${context.windowHours} hours` : time
}
