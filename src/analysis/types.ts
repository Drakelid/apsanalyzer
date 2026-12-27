/** Domain types. All times are Unix milliseconds, glucose is mg/dL and insulin is units. */

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

/** A local calendar day, counted as whole days since 1970-01-01. */
export type DayNumber = number

export interface Period {
  readonly startDay: DayNumber
  /** Inclusive. */
  readonly endDay: DayNumber
}

export interface OffsetSegment {
  readonly from: number
  readonly offsetMin: number
}

export interface GlucoseReading {
  readonly time: number
  readonly mgdl: number
}

export type BolusType = 'manual' | 'smb' | 'priming'

export interface Bolus {
  readonly time: number
  readonly units: number
  readonly type: BolusType
  readonly isBasal: boolean
  /** Set for an extended bolus, which is delivered evenly over this time. */
  readonly durationMs?: number
}

export interface CarbEntry {
  readonly time: number
  readonly grams: number
  /** Above zero for extended carbs. */
  readonly durationMs: number
}

export interface TempBasal {
  readonly time: number
  readonly durationMs: number
  /** Units per hour, already converted from percent. */
  readonly rate: number
}

export interface ScheduleBlock {
  readonly startMin: number
  readonly value: number
}

export interface ProfileSegment {
  readonly start: number
  readonly name: string
  readonly basal: readonly ScheduleBlock[]
  readonly isf: readonly ScheduleBlock[]
  readonly carbRatio: readonly ScheduleBlock[]
  /** Temporary switches, such as 80% for two hours, are not setting changes. */
  readonly isTemporary: boolean
}

/** With `off`, the pump still gives the scheduled basal. With `noInsulin`, it is disconnected or suspended. */
export type LoopMode = 'closed' | 'lowSuspendOnly' | 'open' | 'off' | 'noInsulin'

export interface LoopModeSegment {
  readonly start: number
  /** Null means until the next segment. */
  readonly end: number | null
  readonly mode: LoopMode
}

export interface LoopStatus {
  readonly time: number
  readonly iob: number | null
  readonly cob: number | null
}

export type TherapyEventType =
  | 'siteChange'
  | 'sensorChange'
  | 'insulinChange'
  | 'exercise'
  | 'note'
  | 'other'

export interface TherapyEvent {
  readonly time: number
  readonly type: TherapyEventType
  readonly durationMs: number
  readonly notes: string
}

export interface TempTarget {
  readonly time: number
  readonly durationMs: number
  readonly low: number
  readonly high: number
}

export type TargetKind = 'general' | 'pregnancyType1' | 'pregnancyOther' | 'highRisk' | 'custom'

export interface TargetGoals {
  /** Percent. Null means that no goal is set. */
  readonly inRange: number | null
  readonly below: number | null
  readonly veryLow: number | null
  readonly above: number | null
  readonly veryHigh: number | null
}

export interface TargetProfile {
  readonly kind: TargetKind
  readonly lower: number
  readonly upper: number
  /** Null merges the two bands above range into one. */
  readonly veryHigh: number | null
  readonly goals: TargetGoals
}

export interface TargetSegment {
  readonly startDay: DayNumber
  readonly endDay: DayNumber | null
  readonly targets: TargetProfile
}

export type DiabetesType = 'type1' | 'type2' | 'gestational'

interface ContextBase {
  readonly id: string
  readonly startDay: DayNumber
  readonly endDay: DayNumber | null
}

export type HealthContext =
  | (ContextBase & {
      readonly kind: 'pregnancy'
      readonly diabetesType: DiabetesType
      readonly dueDay: DayNumber | null
    })
  | (ContextBase & { readonly kind: 'afterBirth' })
  | (ContextBase & { readonly kind: 'slowAbsorption'; readonly windowHours: number })
  | (ContextBase & { readonly kind: 'illness' })

export type TagKind = 'slowMeal' | 'nausea' | 'exercise' | 'poorSleep' | 'ignoreLow'

/** A mark the user adds in this app. The time is that of the meal, event or low it belongs to. */
export interface UserTag {
  readonly id: string
  readonly kind: TagKind
  readonly time: number
}

export type DataType = 'glucose' | 'insulin' | 'carbs' | 'profiles' | 'loop'

/** Local minute at which each meal period starts. */
export interface MealStarts {
  readonly breakfast: number
  readonly lunch: number
  readonly dinner: number
  readonly night: number
}

export const DEFAULT_MEAL_STARTS: MealStarts = { breakfast: 300, lunch: 630, dinner: 900, night: 1320 }

/** Local minute at which each part of the day starts, used in reports only. */
export interface BlockStarts {
  readonly night: number
  readonly morning: number
  readonly afternoon: number
  readonly evening: number
}

export const DEFAULT_BLOCK_STARTS: BlockStarts = { night: 0, morning: 360, afternoon: 720, evening: 1080 }

export interface AnalysisInput {
  /** The period shown in reports. Insight rules use their own window ending on the same day. */
  readonly period: Period
  /** The time the analysis describes. Data after this is ignored. */
  readonly asOf: number
  readonly offsets: readonly OffsetSegment[]
  readonly glucose: readonly GlucoseReading[]
  readonly boluses: readonly Bolus[]
  readonly carbs: readonly CarbEntry[]
  readonly tempBasals: readonly TempBasal[]
  readonly profiles: readonly ProfileSegment[]
  readonly loopModes: readonly LoopModeSegment[]
  readonly loopStatus: readonly LoopStatus[]
  readonly events: readonly TherapyEvent[]
  readonly tempTargets: readonly TempTarget[]
  readonly targets: readonly TargetSegment[]
  readonly context: readonly HealthContext[]
  readonly tags: readonly UserTag[]
  /** Time a normal meal is assumed to affect glucose. */
  readonly absorptionHours: number
  readonly mealStarts: MealStarts
  readonly blockStarts: BlockStarts
}

export type Confidence = 'high' | 'medium'

export type InsightCategory =
  | 'urgent'
  | 'low'
  | 'loop'
  | 'high'
  | 'settings'
  | 'information'
  | 'improvement'

export type RuleId =
  | 'L1' | 'L2' | 'L3'
  | 'H1' | 'H2' | 'H3' | 'H4'
  | 'M1' | 'M2'
  | 'N1'
  | 'B1' | 'B2'
  | 'T1' | 'S1' | 'C1' | 'O1' | 'E1' | 'P1'

export type TopicId =
  | 'basal' | 'isf' | 'carbRatio' | 'corrections' | 'mealTiming' | 'mealType'
  | 'carbEntry' | 'lowTreatment' | 'siteChange' | 'loopConnection' | 'exercise' | 'overall'
  | 'insulinDelivery'

export type CaveatId =
  | 'missingCarbs' | 'mixedSettings' | 'compression' | 'hiddenSettings'
  | 'pregnancyChange' | 'slowAbsorption' | 'treatmentCarbs' | 'coverage' | 'concentration'
  | 'loopCorrecting' | 'unknownMode' | 'newSensor'

/** Fixed safety texts, shown with the finding itself and not among the limitations. */
export type SafetyNoteId = 'ketones' | 'veryLow'

export interface Factor {
  readonly id: 'correction' | 'basalReduced' | 'recentSmb' | 'tempTarget' | 'exercise' | 'afterMeal' | 'carbsGone'
  readonly count: number
  readonly total: number
}

export interface Evidence {
  readonly day: DayNumber
  readonly start: number
  readonly end: number
}

export interface Insight {
  /** Stable across runs, so that a dismissal can be remembered. */
  readonly key: string
  readonly ruleId: RuleId
  readonly ruleVersion: number
  readonly category: InsightCategory
  readonly confidence: Confidence
  /** Numbers and codes for the text. Wording lives in the app, not in the rules. */
  readonly params: Readonly<Record<string, number | string | boolean | null>>
  readonly evidence: readonly Evidence[]
  /** Time of day the insight concerns, in local minutes. */
  readonly blockStartMin: number | null
  readonly blockEndMin: number | null
  /** Used to sort insights and to judge whether a dismissed one has become worse. */
  readonly impactMinutes: number
  readonly coverage: number
  readonly factors: readonly Factor[]
  readonly topics: readonly TopicId[]
  readonly caveats: readonly CaveatId[]
  readonly safetyNotes: readonly SafetyNoteId[]
  /** Lowest glucose behind an insight about lows. Null for other insights. */
  readonly lowest: number | null
}

/** Part of the day in local minutes. It passes midnight when `to` is not after `from`. */
export interface PartOfDay {
  readonly from: number
  readonly to: number
}

export type RuleOutcome =
  | { readonly kind: 'found'; readonly insights: readonly Insight[] }
  /** `unseen` holds the parts of the day with too little data to judge. */
  | { readonly kind: 'noPattern'; readonly unseen?: readonly PartOfDay[] }
  | { readonly kind: 'notEnoughData'; readonly reason: DataType | 'coverage' | 'events' | 'days' | 'illness' }
  | { readonly kind: 'suppressed'; readonly reason: 'slowAbsorption' | 'pregnancy' | 'moreLows' }
