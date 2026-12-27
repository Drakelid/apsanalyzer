import type {
  Bolus,
  CarbEntry,
  DataType,
  GlucoseReading,
  LoopModeSegment,
  LoopStatus,
  ProfileSegment,
  TempBasal,
  TempTarget,
  TherapyEvent,
} from '../analysis/types'

/** One stored record. The key is the connection plus the identifier used by the source. */
interface RecordBase {
  readonly key: string
  readonly connectionId: string
  readonly time: number
  /** Local offset in minutes as reported by the source, or null when unknown. */
  readonly offsetMin: number | null
}

type Stored<Kind extends string, Value> = RecordBase & {
  readonly kind: Kind
  readonly value: Value
}

export type GlucoseRecord = Stored<'glucose', GlucoseReading & { readonly device: string }>

/** Effective profiles are what AAPS really used. The store only says what was saved. */
export type ProfileOrigin = 'effective' | 'switch' | 'store'

export type ProfileRecord = Stored<
  'profile',
  ProfileSegment & { readonly origin: ProfileOrigin; readonly durationMs: number }
>

export type TreatmentRecord =
  | Stored<'bolus', Bolus & { readonly concentration: number }>
  | Stored<'carbs', CarbEntry>
  | Stored<'tempBasal', TempBasal>
  | Stored<'loopMode', LoopModeSegment>
  | Stored<'event', TherapyEvent>
  | Stored<'tempTarget', TempTarget>

export type StatusRecord = Stored<'status', LoopStatus>

export type DataRecord = GlucoseRecord | TreatmentRecord | ProfileRecord | StatusRecord

export interface RecordBatch {
  readonly records: readonly DataRecord[]
  /** Identifiers that the source has deleted. */
  readonly deleted: readonly string[]
  /** Treatments that still exist but no longer hold anything, such as a dose edited to zero. */
  readonly emptied?: readonly string[]
  readonly skipped: number
}

export const EMPTY_BATCH: RecordBatch = { records: [], deleted: [], skipped: 0 }

export function recordKey(connectionId: string, identifier: string): string {
  return `${connectionId}|${identifier}`
}

/** One document can hold a dose given at once, an extended dose and carbs, which are kept apart. */
const KEY_PARTS = ['', '#extended', '#carbs'] as const

/** Every key that records from the same document can have. */
export function documentKeys(key: string): readonly string[] {
  const base = key.replace(/#(?:extended|carbs)$/, '')
  return KEY_PARTS.map((part) => `${base}${part}`)
}

const TYPE_OF_KIND: Readonly<Record<DataRecord['kind'], DataType | null>> = {
  glucose: 'glucose',
  bolus: 'insulin',
  tempBasal: 'insulin',
  carbs: 'carbs',
  profile: 'profiles',
  loopMode: 'loop',
  status: 'loop',
  event: null,
  tempTarget: null,
}

/** The data type that decides which connection a record is taken from. Null means all of them. */
export function dataTypeOf(kind: DataRecord['kind']): DataType | null {
  return TYPE_OF_KIND[kind]
}
