import Dexie, { type Table } from 'dexie'
import {
  DEFAULT_BLOCK_STARTS,
  DEFAULT_MEAL_STARTS,
  type BlockStarts,
  type DataType,
  type HealthContext,
  type MealStarts,
  type TargetSegment,
  type UserTag,
} from '../analysis/types'
import type { ConnectorId, SyncState } from './connectors/types'
import type { FailureKind } from './nightscout/client'
import type { GlucoseRecord, ProfileRecord, StatusRecord, TreatmentRecord } from './records'

export interface Connection {
  readonly id: string
  readonly connectorId: ConnectorId
  readonly name: string
  readonly url: string
  readonly importDays: number
  readonly isPaused: boolean
  /** Saved without a successful test. Drafts are never synced. */
  readonly isDraft: boolean
  readonly savesToken: boolean
  /** False for a site that is open without a token. Missing in older entries, which all have one. */
  readonly usesToken?: boolean | undefined
  readonly createdAt: number
  readonly lastSuccess: number | null
  readonly lastFailure: FailureKind | 'storage' | null
  readonly skipped: number
}

/** All records of one kind from one connection on one UTC day, oldest first. */
export interface DayRow<T> {
  readonly id: string
  readonly connectionId: string
  readonly day: number
  readonly count: number
  readonly records: readonly T[]
}

export interface StoredSyncState {
  readonly connectionId: string
  readonly state: SyncState
}

export interface StoredTarget extends TargetSegment {
  readonly id: string
}

export interface Dismissal {
  readonly key: string
  readonly dismissedAt: number
  readonly impactMinutes: number
  /** Lowest glucose when it was dismissed. Not present in older entries. */
  readonly lowest?: number | null | undefined
  /** The safety texts it had, and whether it also described highs. */
  readonly safetyNotes?: readonly string[] | undefined
  readonly alsoHigh?: boolean | undefined
  readonly notUseful: boolean
}

export interface Preferences {
  readonly unit: 'mmol' | 'mgdl'
  readonly absorptionHours: number
  readonly timeZone: 'records' | 'device'
  readonly mainSource: Readonly<Partial<Record<DataType, string>>>
  readonly onboarded: boolean
  readonly lastBackup: number | null
  readonly weeklySeen: number | null
  readonly theme: 'system' | 'light' | 'dark'
  readonly mealStarts: MealStarts
  readonly blockStarts: BlockStarts
  /** Keys of N1 messages the user has acknowledged. */
  readonly acknowledged: readonly string[]
}

export const DEFAULT_PREFERENCES: Preferences = {
  unit: 'mmol',
  absorptionHours: 4,
  timeZone: 'records',
  mainSource: {},
  onboarded: false,
  lastBackup: null,
  weeklySeen: null,
  theme: 'system',
  mealStarts: DEFAULT_MEAL_STARTS,
  blockStarts: DEFAULT_BLOCK_STARTS,
  acknowledged: [],
}

interface PreferenceRow {
  readonly id: 'main'
  readonly value: Partial<Preferences>
}

export interface SecretRow {
  readonly id: string
  readonly iv: Uint8Array<ArrayBuffer>
  readonly data: ArrayBuffer
}

interface KeyRow {
  readonly id: 'main'
  readonly key: CryptoKey
}

export class AppDatabase extends Dexie {
  connections!: Table<Connection, string>
  syncStates!: Table<StoredSyncState, string>
  glucose!: Table<DayRow<GlucoseRecord>, string>
  treatments!: Table<DayRow<TreatmentRecord>, string>
  status!: Table<DayRow<StatusRecord>, string>
  /** One row each. They are few, and the one in use can be older than any period. */
  profiles!: Table<ProfileRecord, string>
  targets!: Table<StoredTarget, string>
  contexts!: Table<HealthContext, string>
  tags!: Table<UserTag, string>
  dismissals!: Table<Dismissal, string>
  preferences!: Table<PreferenceRow, string>
  secrets!: Table<SecretRow, string>
  keys!: Table<KeyRow, string>

  constructor(name = 'aps-analyzer') {
    super(name)
    this.version(1).stores({
      connections: 'id',
      syncStates: 'connectionId',
      glucose: 'id, [connectionId+day+count]',
      treatments: 'id, [connectionId+day+count]',
      status: 'id, [connectionId+day+count]',
      profiles: 'key, connectionId',
      targets: 'id',
      contexts: 'id, kind',
      tags: 'id',
      dismissals: 'key',
      preferences: 'id',
      secrets: 'id',
      keys: 'id',
    })
  }
}

export async function readPreferences(db: AppDatabase): Promise<Preferences> {
  const row = await db.preferences.get('main')
  return { ...DEFAULT_PREFERENCES, ...row?.value }
}

export async function updatePreferences(
  db: AppDatabase,
  change: Partial<Preferences>,
): Promise<void> {
  await db.transaction('rw', db.preferences, async () => {
    const current = await readPreferences(db)
    await db.preferences.put({ id: 'main', value: { ...current, ...change } })
  })
}

/** Removes everything the app has stored, including keys and saved tokens. */
export async function deleteAllData(db: AppDatabase): Promise<void> {
  await db.delete()
  await db.open()
}

/** Pregnancy data can be removed on its own, without a trace in the rest of the app. */
export async function deletePregnancyData(db: AppDatabase): Promise<void> {
  await db.transaction('rw', db.contexts, db.dismissals, db.preferences, async () => {
    await db.contexts.where('kind').anyOf('pregnancy', 'afterBirth').delete()
    await db.dismissals.filter((d) => d.key.startsWith('N1')).delete()
    await updatePreferences(db, { acknowledged: [] })
  })
}
