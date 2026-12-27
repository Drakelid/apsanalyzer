import type { DataType } from '../../analysis/types'
import type { RecordBatch } from '../records'

export type ConnectorId = 'nightscout' | 'file' | 'demo'

export interface ConnectionField {
  readonly id: 'url' | 'token'
  readonly type: 'url' | 'secret'
}

export interface ConnectionSettings {
  readonly url: string
  readonly token: string
}

export type CheckId =
  | 'address'
  | 'reachable'
  | 'version'
  | 'token'
  | 'permissions'
  | 'excessPermissions'
  | 'glucose'
  | 'treatments'
  | 'loop'
  | 'profile'

export type CheckResult = 'ok' | 'warning' | 'failed'

export interface Check {
  readonly id: CheckId
  readonly result: CheckResult
  /** A version number or a time, shown next to the check. */
  readonly detail: string | number | null
}

export interface TestReport {
  readonly checks: readonly Check[]
  readonly passed: boolean
}

/** Progress of a sync, saved with the data it belongs to. Its content is private to a connector. */
export type SyncState = Readonly<Record<string, unknown>>

export interface SyncStep {
  readonly batch: RecordBatch
  readonly state: SyncState
  /** From 0 to 1. */
  readonly progress: number
}

export interface SyncRequest {
  readonly connectionId: string
  readonly settings: ConnectionSettings
  readonly state: SyncState | null
  readonly importDays: number
  readonly now: number
}

/** A source of data. There is deliberately no way to write to one. */
export interface Connector {
  readonly id: ConnectorId
  readonly fields: readonly ConnectionField[]
  readonly provides: readonly DataType[]
  test(settings: ConnectionSettings, now: number): Promise<TestReport>
  fetchChanges(request: SyncRequest): AsyncIterable<SyncStep>
}
