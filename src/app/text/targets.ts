import type { TargetKind, TargetProfile } from '../../analysis/types'
import type { Formatter } from './format'

export const TARGET_NAMES: Readonly<Record<TargetKind, string>> = {
  general: 'General adult',
  highRisk: 'Older or high-risk adult',
  pregnancyType1: 'Pregnancy, type 1 diabetes',
  pregnancyOther: 'Pregnancy, type 2 or gestational diabetes',
  custom: 'Agreed with care team',
}

export function targetRange(targets: TargetProfile, f: Formatter): string {
  return `${f.value(targets.lower)}–${f.glucose(targets.upper)}`
}
