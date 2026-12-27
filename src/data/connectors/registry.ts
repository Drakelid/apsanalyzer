import { z } from 'zod'
import { DAY } from '../../analysis/types'
import { demoRecords } from '../demo/generate'
import { createNightscoutConnector } from '../nightscout/connector'
import type { Connector, ConnectorId } from './types'

const ALL_TYPES = ['glucose', 'insulin', 'carbs', 'profiles', 'loop'] as const
const DEMO_CHUNK_DAYS = 15
const demoState = z.object({ doneUntil: z.number() })

export function createDemoConnector(
  offsetAt: (time: number) => number = (time) => -new Date(time).getTimezoneOffset(),
): Connector {
  return {
    id: 'demo',
    fields: [],
    provides: ALL_TYPES,
    test: () => Promise.resolve({ checks: [], passed: true }),
    async *fetchChanges({ connectionId, state, importDays, now }) {
      const saved = demoState.safeParse(state)
      const start = saved.success ? saved.data.doneUntil : now - importDays * DAY
      for (let from = start; from < now; from += DEMO_CHUNK_DAYS * DAY) {
        const to = Math.min(now, from + DEMO_CHUNK_DAYS * DAY)
        const records = demoRecords({ connectionId, from, to, offsetAt })
        yield {
          batch: { records, deleted: [], skipped: 0 },
          state: { doneUntil: to },
          progress: (to - start) / (now - start),
        }
      }
    },
  }
}

/** Files are read once, when the user picks them. There is nothing to sync afterwards. */
const fileConnector: Connector = {
  id: 'file',
  fields: [],
  provides: ['glucose', 'insulin', 'carbs'],
  test: () => Promise.resolve({ checks: [], passed: true }),
  async *fetchChanges() {},
}

const CONNECTORS: Readonly<Record<ConnectorId, Connector>> = {
  nightscout: createNightscoutConnector(),
  file: fileConnector,
  demo: createDemoConnector(),
}

export function getConnector(id: ConnectorId): Connector {
  return CONNECTORS[id]
}
