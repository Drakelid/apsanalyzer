import { z } from 'zod'
import { DAY, HOUR } from '../../analysis/types'
import type {
  Check,
  CheckId,
  CheckResult,
  ConnectionSettings,
  Connector,
  SyncRequest,
  SyncState,
  SyncStep,
  TestReport,
} from '../connectors/types'
import { EMPTY_BATCH, type RecordBatch } from '../records'
import {
  createNightscoutClient,
  normalizeUrl,
  SourceError,
  type NightscoutClient,
  type NightscoutClientOptions,
} from './client'
import { documentTime, mapDocuments, type Collection } from './mapping'

type Synced = Exclude<Collection, 'profile'>
const COLLECTIONS: readonly Synced[] = ['entries', 'treatments', 'devicestatus']

const WINDOW_MS: Readonly<Record<Synced, number>> = {
  entries: 7 * DAY,
  treatments: 7 * DAY,
  devicestatus: 3 * DAY,
}
/** Loop status documents are large, so fewer days are fetched. */
const MAX_STATUS_DAYS = 30
/**
 * Documents from the older API carry no change time, and an open site cannot search by it, so recent ones are always read again. Loop
 * status is never edited and its documents are large, so a shorter time is enough.
 */
const OVERLAP_MS: Readonly<Record<Synced, number>> = {
  entries: 2 * DAY,
  treatments: 2 * DAY,
  devicestatus: 6 * HOUR,
}
/** After a long absence, this much is read and saved at a time. */
const CATCH_UP_MS = 3 * DAY
/** The version AAPS needs. Older sites may still work. */
const RECOMMENDED_VERSION = [15, 0, 9] as const

const progressSchema = z.object({ cursor: z.number(), importedBackTo: z.number() })
const stateSchema = z.object({
  importFrom: z.number(),
  lastRun: z.number(),
  profilesLoaded: z.boolean(),
  collections: z.object({
    entries: progressSchema,
    treatments: progressSchema,
    devicestatus: progressSchema,
  }),
})
type State = z.infer<typeof stateSchema>

function parseState(state: SyncState | null): State | null {
  const parsed = stateSchema.safeParse(state)
  return parsed.success ? parsed.data : null
}

/** The oldest time that is of interest in a collection. */
function oldestOf(collection: Synced, now: number): number {
  return collection === 'devicestatus' ? now - MAX_STATUS_DAYS * DAY : -Infinity
}

function startOf(state: State, collection: Synced, now: number): number {
  return Math.max(state.importFrom, oldestOf(collection, now))
}

function withCollection(state: State, id: Synced, change: Partial<State['collections'][Synced]>): State {
  const updated = { ...state.collections[id], ...change }
  return { ...state, collections: { ...state.collections, [id]: updated } }
}

function modifiedTimes(documents: readonly unknown[]): readonly number[] {
  return documents.flatMap((d) => {
    const parsed = z.object({ srvModified: z.number() }).safeParse(d)
    return parsed.success ? [parsed.data.srvModified] : []
  })
}

function importProgress(state: State, now: number): number {
  const shares = COLLECTIONS.map((id) => {
    const total = now - startOf(state, id, now)
    const done = now - Math.max(state.collections[id].importedBackTo, startOf(state, id, now))
    return total <= 0 ? 1 : Math.min(1, done / total)
  })
  return shares.reduce((sum, s) => sum + s, 0) / shares.length
}

/** Reads older data in windows, newest first, so that the app is useful early. */
async function* importHistory(
  client: NightscoutClient,
  request: SyncRequest,
  initial: State,
): AsyncGenerator<SyncStep, State> {
  let state = initial
  for (;;) {
    const pending = COLLECTIONS.filter(
      (id) => state.collections[id].importedBackTo > startOf(state, id, request.now),
    )
    if (pending.length === 0) return state
    const next = pending.reduce((a, b) =>
      state.collections[b].importedBackTo > state.collections[a].importedBackTo ? b : a,
    )
    const to = state.collections[next].importedBackTo
    const from = Math.max(startOf(state, next, request.now), to - WINDOW_MS[next])
    const documents = await client.search(next, from, to)
    state = withCollection(state, next, { importedBackTo: from })
    yield {
      batch: mapDocuments(request.connectionId, next, documents),
      state,
      progress: importProgress(state, request.now),
    }
  }
}

/** Reads what has changed since the last sync, including deletions. */
async function* readChanges(
  client: NightscoutClient,
  request: SyncRequest,
  initial: State,
): AsyncGenerator<SyncStep, State> {
  let state = initial
  for (const id of COLLECTIONS) {
    for (;;) {
      const cursor = Math.max(state.collections[id].cursor, oldestOf(id, request.now))
      const page = await client.history(id, cursor)
      const times = modifiedTimes(page.documents)
      if (times.length === 0) break
      const newest = Math.max(...times)
      // A full page can end in the middle of documents that share one change time.
      const isTie = page.isFull && newest - 1 <= cursor
      // Searches leave out deleted documents, so the page itself is always used as well.
      const rest = isTie ? await client.modifiedAt(id, newest) : []
      const documents = [...page.documents, ...rest]
      state = withCollection(state, id, { cursor: page.isFull && !isTie ? newest - 1 : newest })
      yield { batch: mapDocuments(request.connectionId, id, documents), state, progress: 1 }
      if (!page.isFull) break
    }
  }
  return state
}

/** Reads the time since the last sync again by date, oldest first, for documents without a change time. */
async function* readRecent(
  client: NightscoutClient,
  { connectionId, now }: SyncRequest,
  initial: State,
): AsyncGenerator<SyncStep, State> {
  let state = initial
  const start = Math.min(now, state.lastRun)
  for (let from = start; ; from += CATCH_UP_MS) {
    const to = from + CATCH_UP_MS
    const isLast = to >= now
    for (const id of COLLECTIONS) {
      const since = Math.max(from === start ? from - OVERLAP_MS[id] : from, oldestOf(id, now))
      const until = isLast ? now + DAY : to
      if (since >= until) continue
      const documents = await client.search(id, since, until)
      // The same documents are read at every sync, so unreadable ones are not counted again.
      yield { batch: { ...mapDocuments(connectionId, id, documents), skipped: 0 }, state, progress: 1 }
    }
    if (isLast) return state
    state = { ...state, lastRun: to }
  }
}

function joinBatches(batches: readonly RecordBatch[]): RecordBatch {
  return batches.reduce(
    (all, b) => ({
      records: [...all.records, ...b.records],
      deleted: [...all.deleted, ...b.deleted],
      emptied: [...(all.emptied ?? []), ...(b.emptied ?? [])],
      skipped: all.skipped + b.skipped,
    }),
    EMPTY_BATCH,
  )
}

/**
 * Switches are read once, and later ones arrive as changes. The store is read again every day,
 * because the older API gives it no change time.
 */
async function profileBatch(
  client: NightscoutClient,
  connectionId: string,
  isFirst: boolean,
): Promise<RecordBatch> {
  const switches = isFirst ? await client.profileSwitches() : []
  const store = await client.profileStore()
  return joinBatches([
    mapDocuments(connectionId, 'treatments', switches),
    mapDocuments(connectionId, 'profile', store),
  ])
}

async function* fetchChanges(client: NightscoutClient, request: SyncRequest): AsyncGenerator<SyncStep> {
  const { connectionId, now } = request
  const wantedFrom = now - request.importDays * DAY
  const saved = parseState(request.state)
  let state: State
  if (saved === null) {
    // Taken before the import, so that changes made during it are not missed.
    const cursor = await client.serverTime()
    const start = { cursor, importedBackTo: now + DAY }
    state = {
      importFrom: wantedFrom,
      lastRun: now,
      profilesLoaded: false,
      collections: { entries: start, treatments: start, devicestatus: start },
    }
  } else {
    state = { ...saved, importFrom: Math.min(saved.importFrom, wantedFrom) }
  }

  const isNewDay = Math.floor(state.lastRun / DAY) !== Math.floor(now / DAY)
  if (!state.profilesLoaded || isNewDay) {
    const isFirst = !state.profilesLoaded
    const profiles = await profileBatch(client, connectionId, isFirst)
    const batch = isFirst ? profiles : { ...profiles, skipped: 0 }
    state = { ...state, profilesLoaded: true }
    yield { batch, state, progress: 0 }
  }

  state = yield* importHistory(client, request, state)
  state = yield* readChanges(client, request, state)

  if (saved !== null) state = yield* readRecent(client, request, state)
  yield { batch: EMPTY_BATCH, state: { ...state, lastRun: now }, progress: 1 }
}

function isRecommended(version: string): boolean {
  const parts = version.split(/[.-]/).map(Number)
  for (const [i, wanted] of RECOMMENDED_VERSION.entries()) {
    const part = parts[i] ?? 0
    if (Number.isNaN(part) || part < wanted) return false
    if (part > wanted) return true
  }
  return true
}

async function newestTime(client: NightscoutClient, id: Synced, now: number): Promise<number | null> {
  const documents = await client.search(id, now - 2 * DAY, now + DAY)
  const times = documents.flatMap((d) => {
    const time = typeof d === 'object' && d !== null ? documentTime(d) : null
    return time === null ? [] : [time]
  })
  return times.length === 0 ? null : Math.max(...times)
}

async function runTest(
  settings: ConnectionSettings,
  now: number,
  build: (options: NightscoutClientOptions) => NightscoutClient,
): Promise<TestReport> {
  const checks: Check[] = []
  const add = (id: CheckId, result: CheckResult, detail: Check['detail'] = null): void => {
    checks.push({ id, result, detail })
  }
  const report = (): TestReport => ({ checks, passed: checks.every((c) => c.result !== 'failed') })

  const url = normalizeUrl(settings.url)
  add('address', url === null ? 'failed' : 'ok')
  if (url === null) return report()
  const client = build({ url, token: settings.token.trim() })

  try {
    const version = await client.version()
    add('reachable', 'ok')
    add('version', isRecommended(version) ? 'ok' : 'warning', version)
  } catch (error: unknown) {
    add('reachable', 'failed', error instanceof SourceError ? error.kind : null)
    return report()
  }

  let permissions: Readonly<Record<string, string>>
  try {
    permissions = (await client.status()).permissions
    if (settings.token.trim() !== '') add('token', 'ok')
  } catch (error: unknown) {
    add('token', 'failed', error instanceof SourceError ? error.kind : null)
    return report()
  }

  const canRead = [...COLLECTIONS, 'profile'].every((id) => permissions[id]?.includes('r'))
  add('permissions', canRead ? 'ok' : 'failed')
  if (!canRead) return report()
  const canWrite = Object.values(permissions).some((p) => /[cud]/.test(p))
  if (canWrite) add('excessPermissions', 'warning')

  const data: readonly (readonly [CheckId, Synced])[] = [
    ['glucose', 'entries'],
    ['treatments', 'treatments'],
    ['loop', 'devicestatus'],
  ]
  for (const [check, id] of data) {
    try {
      const newest = await newestTime(client, id, now)
      add(check, newest === null ? 'warning' : 'ok', newest)
    } catch {
      add(check, 'failed')
    }
  }
  try {
    add('profile', (await client.profileStore()).length === 0 ? 'warning' : 'ok')
  } catch {
    add('profile', 'failed')
  }
  return report()
}

export function createNightscoutConnector(
  build: (options: NightscoutClientOptions) => NightscoutClient = createNightscoutClient,
): Connector {
  return {
    id: 'nightscout',
    fields: [
      { id: 'url', type: 'url' },
      { id: 'token', type: 'secret' },
    ],
    provides: ['glucose', 'insulin', 'carbs', 'profiles', 'loop'],
    test: (settings, now) => runTest(settings, now, build),
    fetchChanges: (request) => {
      const url = normalizeUrl(request.settings.url)
      if (url === null) throw new SourceError('unreachable')
      return fetchChanges(build({ url, token: request.settings.token }), request)
    },
  }
}
