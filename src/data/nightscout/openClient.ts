import { MINUTE } from '../../analysis/types'
import type { NightscoutClient } from './client'
import { createReader, SourceError, type ReaderOptions } from './http'
import type { Collection } from './mapping'
import { openListSchema, openStatusSchema, versionSchema } from './schemas'

type Dated = Exclude<Collection, 'profile'>

/** Loop status documents are large, so fewer are asked for at a time. */
const MAX_DOCUMENTS: Readonly<Record<Dated, number>> = {
  entries: 5000,
  treatments: 5000,
  devicestatus: 2000,
}
const MAX_SWITCHES = 100
/** Without a start time, the older API only looks at the last few days. */
const BEFORE_NIGHTSCOUT = '2010-01-01T00:00:00.000Z'
const READ_ALL = { entries: 'r', treatments: 'r', devicestatus: 'r', profile: 'r' }

function rangeQuery(collection: Dated, from: number, to: number): string {
  // Glucose is searched by a number, and everything else by a time written as text.
  const isGlucose = collection === 'entries'
  const field = isGlucose ? 'date' : 'created_at'
  const write = (time: number): string => (isGlucose ? String(time) : new Date(time).toISOString())
  return new URLSearchParams({
    [`find[${field}][$gte]`]: write(from),
    [`find[${field}][$lt]`]: write(to),
    count: String(MAX_DOCUMENTS[collection]),
  }).toString()
}

/**
 * Reads a site that is open without a token, such as a shared T1Pal link. Nightscout only offers
 * API v1 there, because v3 always asks for a token.
 */
export function createOpenClient(options: ReaderOptions): NightscoutClient {
  const read = createReader(options)

  /** The older API has no pages, so a range with too many documents is read in halves. */
  async function readRange(collection: Dated, from: number, to: number): Promise<readonly unknown[]> {
    const documents = await read(`/api/v1/${collection}.json?${rangeQuery(collection, from, to)}`, openListSchema)
    if (documents.length < MAX_DOCUMENTS[collection]) return documents
    if (to - from <= MINUTE) throw new SourceError('limit')
    const middle = from + Math.floor((to - from) / 2)
    const older = await readRange(collection, from, middle)
    return [...older, ...(await readRange(collection, middle, to))]
  }

  const version = async (): Promise<string> =>
    (await read('/api/v3/version', versionSchema)).result.version
  const serverTime = async (): Promise<number> =>
    (await read('/api/v1/status.json', openStatusSchema)).serverTimeEpoch
  const profileStore = (): Promise<readonly unknown[]> => read('/api/v1/profile.json', openListSchema)

  return {
    version,
    serverTime,
    status: async () => {
      // There is no list of rights to ask for. A site that needs a token refuses this request.
      await read('/api/v1/entries.json?count=1', openListSchema)
      return { version: await version(), serverTime: await serverTime(), permissions: READ_ALL }
    },
    search: (collection, from, to) =>
      collection === 'profile' ? profileStore() : readRange(collection, from, to),
    // The older API cannot search by change time. Recent days are read again at every sync instead.
    history: async () => ({ documents: [], isFull: false }),
    modifiedAt: async () => [],
    profileSwitches: () => {
      const query = new URLSearchParams({
        'find[eventType]': 'Profile Switch',
        'find[created_at][$gte]': BEFORE_NIGHTSCOUT,
        count: String(MAX_SWITCHES),
      })
      return read(`/api/v1/treatments.json?${query.toString()}`, openListSchema)
    },
    profileStore,
  }
}
