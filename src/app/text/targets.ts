import { TARGET_LIMITS, VERY_LOW, type TargetProblem } from '../../analysis/targets'
import type { TargetKind, TargetProfile } from '../../analysis/types'
import type { Formatter } from './format'

export const TARGET_NAMES: Readonly<Record<TargetKind, string>> = {
  general: 'General adult',
  highRisk: 'Older or high-risk adult',
  pregnancyType1: 'Pregnancy, type 1 diabetes',
  pregnancyOther: 'Pregnancy, type 2 or gestational diabetes',
  custom: 'Own targets',
}

export function targetRange(targets: TargetProfile, f: Formatter): string {
  return `${f.value(targets.lower)}–${f.glucose(targets.upper)}`
}

export function limitHints(f: Formatter): Readonly<Record<'lower' | 'upper' | 'veryHigh', string>> {
  const between = ([least, most]: readonly [number, number]): string => `${f.value(least)} to ${f.value(most)}`
  return {
    lower: between(TARGET_LIMITS.lower),
    upper: between(TARGET_LIMITS.upper),
    veryHigh: `${between(TARGET_LIMITS.veryHigh)}, or empty for none`,
  }
}

export function problemText(problem: TargetProblem, f: Formatter): string {
  const hints = limitHints(f)
  switch (problem) {
    case 'lower':
      return `Start the range somewhere from ${hints.lower} ${f.unitLabel}. Below ${f.value(VERY_LOW)} always counts as very low.`
    case 'upper':
      return `End the range somewhere from ${hints.upper} ${f.unitLabel}, and above where it starts.`
    case 'veryHigh':
      return `Set the limit for very high above the end of the range, from ${hints.veryHigh}.`
    case 'goals':
      return 'Goals must be from 0 to 100%, or empty.'
  }
}
