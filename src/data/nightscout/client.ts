import type { z } from 'zod'
import type { Collection } from './mapping'
import {
  authorizationSchema,
  lastModifiedSchema,
  listSchema,
  statusSchema,
  versionSchema,
} from './schemas'

export type FailureKind =
  | 'unreachable'
  | 'unauthorized'
  | 'forbidden'
  | 'notFound'
  | 'limit'
  | 'server'
  | 'badResponse'

/** Carries a code for the user interface. It never contains the address, which includes the token. */
export class SourceError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly status: number | null = null,
  ) {
    super(`Request failed: ${kind}`)
    this.name = 'SourceError'
  }
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

const TIMEOUT_MS = 30_000
const RENEW_BEFORE_MS = 60_000
const DEFAULT_PAGE = 1000
const MIN_PAGE = 10
const RETRY_DELAYS_MS = [500, 2000]

const FIELDS: Readonly<Partial<Record<Collection, string>>> = {
  entries: 'identifier,_id,date,created_at,utcOffset,srvModified,isValid,type,sgv,units,device',
  // Older Nightscout versions drop the whole `openaps` object when only nested fields are requested.
  devicestatus: 'identifier,_id,date,created_at,utcOffset,srvModified,isValid,openaps',
}

export interface NightscoutClientOptions {
  readonly url: string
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

function failureFor(status: number): FailureKind {
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'notFound'
  if (status === 400) return 'limit'
  return 'server'
}

function isTemporary(error: unknown): boolean {
  return error instanceof SourceError && (error.kind === 'server' || error.kind === 'unreachable')
}

/**
 * Reads from the Nightscout API v3. Every request is a GET, so the app has no way to change data.
 */
export function createNightscoutClient(options: NightscoutClientOptions): NightscoutClient {
  const doFetch: Fetch = options.fetch ?? ((url, init) => fetch(url, init))
  const now = options.now ?? Date.now
  const wait = options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let session: { readonly jwt: string; readonly expires: number } | null = null
  let pageSize = DEFAULT_PAGE

  async function getOnce<T>(path: string, schema: z.ZodType<T>, jwt: string | null): Promise<T> {
    let response: Response
    try {
      response = await doFetch(`${options.url}${path}`, {
        method: 'GET',
        headers: jwt === null ? {} : { Authorization: `Bearer ${jwt}` },
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      // The original error can contain the address, and with it the token.
      throw new SourceError('unreachable')
    }
    if (!response.ok) throw new SourceError(failureFor(response.status), response.status)
    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new SourceError('badResponse', response.status)
    }
    const parsed = schema.safeParse(body)
    if (!parsed.success) throw new SourceError('badResponse', response.status)
    return parsed.data
  }

  async function get<T>(path: string, schema: z.ZodType<T>, jwt: string | null): Promise<T> {
    for (const delay of RETRY_DELAYS_MS) {
      try {
        return await getOnce(path, schema, jwt)
      } catch (error: unknown) {
        if (!isTemporary(error)) throw error
        await wait(delay)
      }
    }
    return getOnce(path, schema, jwt)
  }

  async function authorize(): Promise<string> {
    if (session !== null && session.expires - RENEW_BEFORE_MS > now()) return session.jwt
    const path = `/api/v2/authorization/request/${encodeURIComponent(options.token)}`
    const result = await get(path, authorizationSchema, null)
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
    version: async () => (await get('/api/v3/version', versionSchema, null)).result.version,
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
