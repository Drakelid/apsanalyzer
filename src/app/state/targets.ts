import { TARGETS } from '../../analysis/targets'
import type { DayNumber, TargetKind, TargetProfile } from '../../analysis/types'
import { db } from './database'

/** Start day of targets that apply to all data, however old. */
export const ALL_DATES = 0

/** Targets for all dates replace every other one. Targets from a date leave earlier days as they were. */
export async function saveTargets(targets: TargetProfile, startDay: DayNumber): Promise<void> {
  await db.transaction('rw', db.targets, async () => {
    if (startDay === ALL_DATES) await db.targets.clear()
    await db.targets.put({ id: `from-${startDay}`, startDay, endDay: null, targets })
  })
}

export type FirstTargets = Extract<TargetKind, 'general' | 'highRisk'>

/** The general targets apply when nothing is saved. */
export async function saveFirstTargets(kind: FirstTargets): Promise<void> {
  if (kind === 'general') return
  await saveTargets(TARGETS[kind], ALL_DATES)
}
