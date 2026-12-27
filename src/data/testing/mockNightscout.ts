import type { Fetch } from '../nightscout/client'

type Doc = Readonly<Record<string, unknown>>
type Collections = Record<'entries' | 'treatments' | 'devicestatus' | 'profile', readonly Doc[]>

export interface MockOptions {
  readonly token?: string
  readonly maxLimit?: number
  readonly permissions?: Readonly<Record<string, string>>
  readonly version?: string
  readonly now?: number
  /** Can be read without a token, through the older API. */
  readonly isOpen?: boolean
}

export interface MockServer {
  readonly fetch: Fetch
  readonly requests: { readonly method: string; readonly path: string }[]
  data: Collections
  /** Answers the next requests with this status, or fails them when 'offline'. */
  failures: (number | 'offline')[]
  logins: number
  expireSessions(): void
}

const READ_ALL = { entries: 'r', treatments: 'r', devicestatus: 'r', profile: 'r' }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

function matches(doc: Doc, params: URLSearchParams): boolean {
  return [...params].every(([name, wanted]) => {
    const [field, operator] = name.split('$')
    if (operator === undefined || operator === 'desc') return true
    const value = doc[field!]
    if (value === undefined || value === null) return false
    const [a, b] = typeof value === 'number' ? [value, Number(wanted)] : [String(value), wanted]
    if (operator === 'gte') return a >= b
    if (operator === 'lt') return a < b
    return a === b
  })
}

/** Turns the filters of the older API, `find[date][$gte]`, into those of the newer one. */
function olderFilters(params: URLSearchParams): URLSearchParams {
  const filters = [...params].flatMap(([name, value]) => {
    const [, field, operator = '$eq'] = /^find\[(\w+)\](?:\[(\$\w+)\])?$/.exec(name) ?? []
    return field === undefined ? [] : [[`${field}${operator}`, value]]
  })
  return new URLSearchParams(filters)
}

/** A small imitation of the parts of Nightscout that the app uses. */
export function createMockNightscout(
  data: Partial<Collections> = {},
  options: MockOptions = {},
): MockServer {
  const token = options.token ?? 'reader-0123456789abcdef'
  const maxLimit = options.maxLimit ?? 1000
  let session = 0

  const list = (name: keyof Collections, params: URLSearchParams, rest: readonly string[]): Response => {
    const limit = Number(params.get('limit') ?? maxLimit)
    if (limit > maxLimit) return json({ status: 400 }, 400)
    if (rest[0] === 'history') {
      const since = Number(rest[1])
      const changed = server.data[name]
        .filter((d) => typeof d.srvModified === 'number' && d.srvModified > since)
        .sort((a, b) => Number(a.srvModified) - Number(b.srvModified))
      return json({ status: 200, result: changed.slice(0, limit) })
    }
    const found = server.data[name].filter((d) => d.isValid !== false && matches(d, params))
    const skip = Number(params.get('skip') ?? 0)
    return json({ status: 200, result: found.slice(skip, skip + limit) })
  }

  /** The older API answers with the newest documents, up to `count`, and no sign that there are more. */
  const olderApi = (path: string, params: URLSearchParams, now: number): Response => {
    if (options.isOpen !== true) return json({ status: 401 }, 401)
    const name = path.replace(/^\/api\/v1\/|\.json$/g, '')
    if (name === 'status') return json({ status: 'ok', serverTimeEpoch: now })
    const filters = olderFilters(params)
    const found = server.data[name as keyof Collections]
      .filter((d) => matches(d, filters))
      .sort((a, b) => Number(b.date) - Number(a.date))
    return json(found.slice(0, Number(params.get('count') ?? 10)))
  }

  const server: MockServer = {
    requests: [],
    failures: [],
    logins: 0,
    data: { entries: [], treatments: [], devicestatus: [], profile: [], ...data },
    expireSessions: () => {
      session++
    },
    fetch: (address, init) => {
      const url = new URL(address)
      server.requests.push({ method: init.method ?? 'GET', path: url.pathname })
      const failure = server.failures.shift()
      if (failure === 'offline') return Promise.reject(new TypeError(`Failed to fetch ${address}`))
      if (failure !== undefined) return Promise.resolve(json({}, failure))
      const now = options.now ?? 0
      if (url.pathname === '/api/v3/version') {
        return Promise.resolve(json({ result: { version: options.version ?? '15.0.3', srvDate: now } }))
      }
      if (url.pathname.startsWith('/api/v1/')) {
        return Promise.resolve(olderApi(url.pathname, url.searchParams, now))
      }
      if (url.pathname.startsWith('/api/v2/authorization/request/')) {
        if (!url.pathname.endsWith(`/${token}`)) return Promise.resolve(json({}, 401))
        server.logins++
        return Promise.resolve(json({ token: `jwt-${session}`, exp: now / 1000 + 28_800 }))
      }
      const header = new Headers(init.headers).get('Authorization')
      if (header !== `Bearer jwt-${session}`) return Promise.resolve(json({}, 401))
      const [, , , name, ...rest] = url.pathname.split('/')
      if (name === 'status') {
        const apiPermissions = options.permissions ?? READ_ALL
        const result = { version: options.version ?? '15.0.3', srvDate: now, apiPermissions }
        return Promise.resolve(json({ result }))
      }
      if (name === 'lastModified') return Promise.resolve(json({ result: { srvDate: now } }))
      return Promise.resolve(list(name as keyof Collections, url.searchParams, rest))
    },
  }
  return server
}
