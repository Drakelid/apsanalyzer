import { DEMO_CONNECTION_ID, demoTables, removeDemo } from './connections'
import type { Connector, SyncStep } from './connectors/types'
import type { AppDatabase, Connection } from './db'
import { SourceError } from './nightscout/client'
import { deleteToken, readToken } from './secrets'
import { dataTables, deleteRecords, storeBatch } from './store'

export type SyncOutcome =
  | { readonly kind: 'done' }
  | { readonly kind: 'needsToken' }
  | { readonly kind: 'failed'; readonly reason: NonNullable<Connection['lastFailure']> }

/** Data and progress are saved together, so an interruption can neither lose nor skip anything. */
async function storeStep(db: AppDatabase, started: Connection, step: SyncStep): Promise<boolean> {
  const connectionId = started.id
  return db.transaction(
    'rw',
    demoTables(db),
    async () => {
      const connection = await db.connections.get(connectionId)
      // Removed, paused or moved to another address while the sync was running.
      if (connection === undefined || connection.isPaused) return false
      if (connection.url !== started.url) return false
      if (connectionId !== DEMO_CONNECTION_ID && step.batch.records.length > 0) await removeDemo(db)
      await storeBatch(db, step.batch)
      await db.syncStates.put({ connectionId, state: step.state })
      if (step.batch.skipped > 0) {
        await db.connections.update(connectionId, {
          skipped: connection.skipped + step.batch.skipped,
        })
      }
      return true
    },
  )
}

interface RunningSync {
  readonly url: string
  readonly outcome: Promise<SyncOutcome>
}

const running = new Map<string, RunningSync>()

export interface SyncOptions {
  readonly now: number
  readonly onProgress?: (share: number) => void
}

async function run(
  db: AppDatabase,
  connector: Connector,
  connection: Connection,
  options: SyncOptions,
): Promise<SyncOutcome> {
  const needsToken = connection.usesToken !== false && connector.fields.some((f) => f.type === 'secret')
  const token = needsToken ? await readToken(db, connection.id) : ''
  if (token === null) return { kind: 'needsToken' }
  // The connection can have moved while this sync waited, and the token then belongs to the new site.
  if ((await db.connections.get(connection.id))?.url !== connection.url) return { kind: 'done' }
  try {
    const saved = await db.syncStates.get(connection.id)
    const steps = connector.fetchChanges({
      connectionId: connection.id,
      settings: { url: connection.url, token },
      state: saved?.state ?? null,
      importDays: connection.importDays,
      now: options.now,
    })
    for await (const step of steps) {
      if (!(await storeStep(db, connection, step))) return { kind: 'done' }
      options.onProgress?.(step.progress)
    }
    await db.connections.update(connection.id, { lastSuccess: options.now, lastFailure: null })
    return { kind: 'done' }
  } catch (error: unknown) {
    const reason = error instanceof SourceError ? error.kind : 'storage'
    await db.connections.update(connection.id, { lastFailure: reason })
    return { kind: 'failed', reason }
  }
}

/**
 * Runs one sync per connection at a time. A second call joins the one that is running, or waits for
 * it to end when the address has changed since.
 */
export function syncConnection(
  db: AppDatabase,
  connector: Connector,
  connection: Connection,
  options: SyncOptions,
): Promise<SyncOutcome> {
  if (connection.isPaused || connection.isDraft) return Promise.resolve({ kind: 'done' })
  const existing = running.get(connection.id)
  if (existing?.url === connection.url) return existing.outcome
  if (existing !== undefined) {
    return existing.outcome.then(() => syncConnection(db, connector, connection, options))
  }
  const outcome = run(db, connector, connection, options).finally(() => running.delete(connection.id))
  running.set(connection.id, { url: connection.url, outcome })
  return outcome
}

export async function removeConnection(
  db: AppDatabase,
  connectionId: string,
  keepData: boolean,
): Promise<void> {
  await deleteToken(db, connectionId)
  await db.transaction(
    'rw',
    [db.connections, db.syncStates, ...dataTables(db)],
    async () => {
      await db.syncStates.delete(connectionId)
      if (keepData) {
        await db.connections.update(connectionId, { isPaused: true, url: '', savesToken: false })
        return
      }
      await db.connections.delete(connectionId)
      await deleteRecords(db, connectionId)
    },
  )
}
