import { z } from 'zod'
import { treatmentsStoppedAt } from '../../analysis/insulin'
import { analyze, comparePeriods, dayDetail } from '../../analysis/reports'
import { createClock } from '../../analysis/time'
import type { Period } from '../../analysis/types'
import { AppDatabase } from '../../data/db'
import { loadInput } from '../../data/loadInput'
import { PREGNANCY_MODE } from './config'
import type { AnalysisReply, AnalysisRequest, WorkerRequest, WorkerResponse } from './protocol'

// Without this, zod tries to compile code, which the content security policy blocks.
z.config({ jitless: true })

const db = new AppDatabase()

function periodOf(request: AnalysisRequest): number | Period {
  switch (request.kind) {
    case 'report':
      return request.period
    case 'day':
      return { startDay: request.day, endDay: request.day }
    case 'compare':
      return {
        startDay: Math.min(request.before.startDay, request.after.startDay),
        endDay: Math.max(request.before.endDay, request.after.endDay),
      }
  }
}

async function answer({ request, now }: WorkerRequest): Promise<AnalysisReply> {
  const loaded = await loadInput(db, {
    now,
    period: periodOf(request),
    pregnancyMode: PREGNANCY_MODE,
  })
  const { input, hasData, sources } = loaded
  const clock = createClock(input.offsets)
  const today = clock.dayOf(now)
  const base = { offsets: input.offsets, today, hasData, sources, treatmentsStoppedAt: treatmentsStoppedAt(input) }
  switch (request.kind) {
    case 'report':
      return {
        ...base,
        kind: 'report',
        report: analyze(input),
        newestGlucose: input.glucose.findLast((g) => clock.dayOf(g.time) <= input.period.endDay)?.time ?? null,
        hasOtherConcentration: loaded.hasOtherConcentration,
      }
    case 'day':
      return { ...base, kind: 'day', detail: dayDetail(input, request.day) }
    case 'compare':
      return {
        ...base,
        kind: 'compare',
        comparison: comparePeriods(input, request.before, request.after),
      }
  }
}

self.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const { id } = event.data
  const send = (response: WorkerResponse): void => self.postMessage(response)
  answer(event.data).then(
    (reply) => send({ id, reply }),
    (error: unknown) => send({ id, error: error instanceof Error ? error.name : 'Error' }),
  )
})
