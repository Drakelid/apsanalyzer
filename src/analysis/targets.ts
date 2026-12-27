import type {
  DayNumber,
  HealthContext,
  Period,
  TargetKind,
  TargetProfile,
  TargetSegment,
} from './types'

/** Level 2 low, the same in every profile. */
export const VERY_LOW = 54

/** Limits for targets that the user enters, lowest and highest. */
export const TARGET_LIMITS = { lower: [54, 120], upper: [100, 300] } as const

const NO_GOALS = { inRange: null, below: null, veryLow: null, above: null, veryHigh: null } as const

/** Goals from the 2019 international consensus on time in range. */
export const TARGETS: Readonly<Record<Exclude<TargetKind, 'custom'>, TargetProfile>> = {
  general: {
    kind: 'general',
    lower: 70,
    upper: 180,
    veryHigh: 250,
    goals: { inRange: 70, below: 4, veryLow: 1, above: 25, veryHigh: 5 },
  },
  highRisk: {
    kind: 'highRisk',
    lower: 70,
    upper: 180,
    veryHigh: 250,
    goals: { inRange: 50, below: 1, veryLow: null, above: null, veryHigh: 10 },
  },
  pregnancyType1: {
    kind: 'pregnancyType1',
    lower: 63,
    upper: 140,
    veryHigh: null,
    goals: { inRange: 70, below: 4, veryLow: 1, above: 25, veryHigh: null },
  },
  pregnancyOther: {
    kind: 'pregnancyOther',
    lower: 63,
    upper: 140,
    veryHigh: null,
    goals: NO_GOALS,
  },
}

export function isActiveOn(
  item: { readonly startDay: DayNumber; readonly endDay: DayNumber | null },
  day: DayNumber,
): boolean {
  return day >= item.startDay && (item.endDay === null || day <= item.endDay)
}

export function isPregnancy(targets: TargetProfile): boolean {
  return targets.kind === 'pregnancyType1' || targets.kind === 'pregnancyOther'
}

export type TargetLookup = (day: DayNumber) => TargetProfile

export function createTargetLookup(
  segments: readonly TargetSegment[],
  context: readonly HealthContext[],
): TargetLookup {
  // When two segments overlap, the one that started last applies.
  const sorted = [...segments].sort((a, b) => b.startDay - a.startDay)
  return (day) => {
    for (const item of context) {
      if (item.kind === 'pregnancy' && isActiveOn(item, day)) {
        return item.diabetesType === 'type1' ? TARGETS.pregnancyType1 : TARGETS.pregnancyOther
      }
    }
    return sorted.find((segment) => isActiveOn(segment, day))?.targets ?? TARGETS.general
  }
}

function sameLimits(a: TargetProfile, b: TargetProfile): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export interface TargetPart extends Period {
  readonly targets: TargetProfile
}

/** Splits a period wherever the targets change, so that no figure mixes two target ranges. */
export function splitByTargets(period: Period, lookup: TargetLookup): readonly TargetPart[] {
  const parts: TargetPart[] = []
  for (let day = period.startDay; day <= period.endDay; day++) {
    const targets = lookup(day)
    const last = parts[parts.length - 1]
    if (last !== undefined && sameLimits(last.targets, targets)) {
      parts[parts.length - 1] = { ...last, endDay: day }
    } else {
      parts.push({ startDay: day, endDay: day, targets })
    }
  }
  return parts
}
