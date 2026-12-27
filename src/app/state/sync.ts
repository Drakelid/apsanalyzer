import { useEffect, useSyncExternalStore } from 'react'
import { MINUTE } from '../../analysis/types'
import { getConnector } from '../../data/connectors/registry'
import type { Connection } from '../../data/db'
import { syncConnection, type SyncOutcome } from '../../data/sync'
import { dataChanged } from './analysis'
import { db } from './database'
import { todayHere } from './today'

const SYNC_AFTER_MS = 5 * MINUTE
/** During a long import, results on screen are renewed this often. */
const REFRESH_MS = 6000

export interface SyncStatus {
  /** Share done, from 0 to 1, for each connection that is syncing. */
  readonly progress: Readonly<Record<string, number>>
  readonly needsToken: readonly string[]
}

let status: SyncStatus = { progress: {}, needsToken: [] }
const listeners = new Set<() => void>()

function update(change: Partial<SyncStatus>): void {
  status = { ...status, ...change }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribe, () => status)
}

function withoutKey(
  progress: SyncStatus['progress'],
  id: string,
): SyncStatus['progress'] {
  return Object.fromEntries(Object.entries(progress).filter(([key]) => key !== id))
}

export async function syncNow(connection: Connection): Promise<SyncOutcome> {
  let refreshed = Date.now()
  update({ progress: { ...status.progress, [connection.id]: 0 } })
  try {
    const outcome = await syncConnection(db, getConnector(connection.connectorId), connection, {
      now: Date.now(),
      onProgress: (share) => {
        update({ progress: { ...status.progress, [connection.id]: share } })
        if (Date.now() - refreshed < REFRESH_MS) return
        refreshed = Date.now()
        dataChanged()
      },
    })
    const others = status.needsToken.filter((id) => id !== connection.id)
    update({ needsToken: outcome.kind === 'needsToken' ? [...others, connection.id] : others })
    return outcome
  } finally {
    update({ progress: withoutKey(status.progress, connection.id) })
    dataChanged()
  }
}

let lastRun = 0

export async function syncAll(force = false): Promise<void> {
  if (!force && Date.now() - lastRun < SYNC_AFTER_MS) return
  lastRun = Date.now()
  const connections = await db.connections.toArray()
  const active = connections.filter((c) => !c.isPaused && !c.isDraft && c.connectorId !== 'file')
  await Promise.all(active.map(syncNow))
}

/** Syncs when the app opens and each time it comes back to the front. */
export function useAutoSync(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    let day = todayHere()
    const check = (): void => {
      if (document.visibilityState !== 'visible') return
      // Results name today's date, so those from yesterday are worked out again.
      if (day !== todayHere()) dataChanged()
      day = todayHere()
      void syncAll()
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [enabled])
}
