import type { z } from 'zod'
import { createReader, SourceError, type Fetch } from './http'
import type { Collection } from './mapping'
import { createOpenClient } from './openClient'
import { readAddress } from './relay'
import {
  authorizationSchema,
  lastModifiedSchema,
  listSchema,
  statusSchema,
  versionSchema,
} from './schemas'

export { SourceError, type FailureKind, type Fetch } from './http'

const RENEW_BEFORE_MS = 60_000
const DEFAULT_PAGE = 1000
const MIN_PAGE = 10

const FIELDS: Readonly<Partial<Record<Collection, string>>> = {
  entries: 'identifier,_id,date,created_at,utcOffset,srvModified,isValid,type,sgv,units,device',
  // Older Nightscout versions drop the whole `openaps` object when only nested fields are requested.
  devicestatus: 'identifier,_id,date,created_at,utcOffset,srvModified,isValid,openaps',
}

export interface NightscoutClientOptions {
  readonly url: string
  /** Empty for a site that is open without one. */
  readonly token: string
  readonly fetch?: Fetch
  readonly now?: () => number
  readonly wait?: (ms: number) => Promise<void>
}

export interface ServerStatus {
  readonly version: string
  readonly serverTime: number
  readonly permissions: Readonly<Record<string, string>>
}

export interface Page {
  readonly documents: readonly unknown[]
  /** True when the server may have more. */
  readonly isFull: boolean
}

export interface NightscoutClient {
  version(): Promise<string>
  status(): Promise<ServerStatus>
  serverTime(): Promise<number>
  search(collection: Collection, from: number, to: number): Promise<readonly unknown[]>
  history(collection: Collection, since: number): Promise<Page>
  modifiedAt(collection: Collection, time: number): Promise<readonly unknown[]>
  /** Profile switches whatever their age, because the current profile may be older than the import. */
  profileSwitches(): Promise<readonly unknown[]>
  profileStore(): Promise<readonly unknown[]>
}

const MAX_SWITCHES = 100

/** Accepts an address as people type it. Returns null unless it is a valid https address. */
export function normalizeUrl(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

/** Without a token, only sites that are open to everyone with the address can be read. */
export function createNightscoutClient(options: NightscoutClientOptions): NightscoutClient {
  const appAddress = typeof location === 'undefined' ? null : location.href
  const reachable = { ...options, url: readAddress(options.url, appAddress) }
  return options.token === '' ? createOpenClient(reachable) : createTokenClient(reachable)
}

/** Reads from the Nightscout API v3. */
function createTokenClient(options: NightscoutClientOptions): NightscoutClient {
  const get = createReader(options)
  const now = options.now ?? Date.now
  let session: { readonly jwt: string; readonly expires: number } | null = null
  let pageSize = DEFAULT_PAGE

  async function authorize(): Promise<string> {
    if (session !== null && session.expires - RENEW_BEFORE_MS > now()) return session.jwt
    const path = `/api/v2/authorization/request/${encodeURIComponent(options.token)}`
    const result = await get(path, authorizationSchema)
    session = { jwt: result.token, expires: result.exp * 1000 }
    return result.token
  }

  async function getSecured<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    try {
      return await get(path, schema, await authorize())
    } catch (error: unknown) {
      if (!(error instanceof SourceError) || error.kind !== 'unauthorized' || session === null) throw error
      // The session may have ended early, for example after a server restart.
      session = null
      return get(path, schema, await authorize())
    }
  }

  /** Asks for smaller pages when the site owner has set a lower limit. */
  async function getPage(buildPath: (limit: number) => string): Promise<Page> {
    for (;;) {
      const limit = pageSize
      try {
        const { result } = await getSecured(buildPath(limit), listSchema)
        return { documents: result, isFull: result.length >= limit }
      } catch (error: unknown) {
        const canShrink = error instanceof SourceError && error.kind === 'limit' && limit > MIN_PAGE
        if (!canShrink) throw error
        pageSize = Math.max(MIN_PAGE, Math.floor(limit / 2))
      }
    }
  }

  async function getAll(
    collection: Collection,
    filter: Readonly<Record<string, string>>,
    sort = 'date',
  ): Promise<readonly unknown[]> {
    const fields = FIELDS[collection]
    const documents: unknown[] = []
    for (;;) {
      const page = await getPage((limit) => {
        const query = new URLSearchParams({
          ...filter,
          sort,
          limit: String(limit),
          skip: String(documents.length),
          ...(fields === undefined ? {} : { fields }),
        })
        return `/api/v3/${collection}?${query.toString()}`
      })
      documents.push(...page.documents)
      if (!page.isFull) return documents
    }
  }

  return {
    version: async () => (await get('/api/v3/version', versionSchema)).result.version,
    status: async () => {
      const { result } = await getSecured('/api/v3/status', statusSchema)
      return {
        version: result.version,
        serverTime: result.srvDate,
        permissions: result.apiPermissions,
      }
    },
    serverTime: async () =>
      (await getSecured('/api/v3/lastModified', lastModifiedSchema)).result.srvDate,
    search: async (collection, from, to) => {
      const byDate = await getAll(collection, { date$gte: String(from), date$lt: String(to) })
      if (collection !== 'treatments') return byDate
      // Treatments from the older API can lack `date`, so they are found by `created_at`.
      const range = {
        created_at$gte: new Date(from).toISOString(),
        created_at$lt: new Date(to).toISOString(),
      }
      return [...byDate, ...(await getAll(collection, range, 'created_at'))]
    },
    history: (collection, since) =>
      getPage((limit) => {
        const fields = FIELDS[collection]
        const query = new URLSearchParams({
          limit: String(limit),
          ...(fields === undefined ? {} : { fields }),
        })
        return `/api/v3/${collection}/history/${since}?${query.toString()}`
      }),
    modifiedAt: (collection, time) => getAll(collection, { srvModified$eq: String(time) }),
    profileSwitches: async () => {
      const { documents } = await getPage((limit) => {
        const query = new URLSearchParams({
          eventType$eq: 'Profile Switch',
          sort$desc: 'date',
          limit: String(Math.min(limit, MAX_SWITCHES)),
        })
        return `/api/v3/treatments?${query.toString()}`
      })
      return documents
    },
    profileStore: () => getAll('profile', {}, 'created_at'),
  }
}
