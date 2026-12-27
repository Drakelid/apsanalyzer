import { TARGETS } from '../../analysis/targets'
import type { TargetKind } from '../../analysis/types'
import { db } from './database'

/** Start day of targets that apply to all data, however old. */
export const ALL_DATES = 0

export type FirstTargets = Extract<TargetKind, 'general' | 'highRisk'>

/** The general targets apply when nothing is saved. */
export async function saveFirstTargets(kind: FirstTargets): Promise<void> {
  if (kind === 'general') return
  await db.targets.put({ id: `from-${ALL_DATES}`, startDay: ALL_DATES, endDay: null, targets: TARGETS[kind] })
}
