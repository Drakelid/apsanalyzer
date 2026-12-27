import type { z } from 'zod'

export type FailureKind =
  | 'unreachable'
  | 'unauthorized'
  | 'forbidden'
  | 'notFound'
  | 'limit'
  | 'server'
  | 'badResponse'

/** Carries a code for the user interface. It never contains the address, which can give access. */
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

export interface ReaderOptions {
  readonly url: string
  readonly fetch?: Fetch | undefined
  readonly wait?: ((ms: number) => Promise<void>) | undefined
}

export type Read = <T>(path: string, schema: z.ZodType<T>, jwt?: string) => Promise<T>

const TIMEOUT_MS = 30_000
const RETRY_DELAYS_MS = [500, 2000]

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

/** Reads from one site. Every request is a GET, so the app has no way to change data. */
export function createReader(options: ReaderOptions): Read {
  const doFetch: Fetch = options.fetch ?? ((url, init) => fetch(url, init))
  const wait = options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  async function readOnce<T>(path: string, schema: z.ZodType<T>, jwt?: string): Promise<T> {
    let response: Response
    try {
      response = await doFetch(`${options.url}${path}`, {
        method: 'GET',
        headers: jwt === undefined ? {} : { Authorization: `Bearer ${jwt}` },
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

  return async (path, schema, jwt) => {
    for (const delay of RETRY_DELAYS_MS) {
      try {
        return await readOnce(path, schema, jwt)
      } catch (error: unknown) {
        if (!isTemporary(error)) throw error
        await wait(delay)
      }
    }
    return readOnce(path, schema, jwt)
  }
}
