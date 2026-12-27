import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AnalysisReply, AnalysisRequest, ReplyFor, WorkerResponse } from './protocol'
import { createQueue } from './queue'

interface Waiting {
  readonly resolve: (reply: AnalysisReply) => void
  readonly reject: (error: Error) => void
}

let worker: Worker | null = null
let nextId = 0
const waiting = new Map<number, Waiting>()

function failAll(): void {
  const requests = [...waiting.values()]
  waiting.clear()
  worker?.terminate()
  worker = null
  requests.forEach(({ reject }) => reject(new Error('The analysis stopped')))
}

function startWorker(): Worker {
  const created = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' })
  created.addEventListener('message', ({ data }: MessageEvent<WorkerResponse>) => {
    const request = waiting.get(data.id)
    waiting.delete(data.id)
    if ('reply' in data) request?.resolve(data.reply)
    else request?.reject(new Error(data.error))
  })
  created.addEventListener('error', failAll)
  return created
}

/** Loads the worker while the first screen is still being drawn, so that results come sooner. */
export function prepareAnalysis(): void {
  worker ??= startWorker()
}

function run(request: AnalysisRequest): Promise<AnalysisReply> {
  worker ??= startWorker()
  const target = worker
  const id = nextId++
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    target.postMessage({ id, request, now: Date.now() })
  })
}

const enqueue = createQueue(run)

/** Counts changes to the data. Results are kept until the next change. */
let revision = 0
const listeners = new Set<() => void>()
let results = new Map<string, Promise<AnalysisReply>>()
/** The finished ones, so that a screen opened again is complete at once. */
let finished = new Map<string, AnalysisReply>()

export function dataChanged(): void {
  revision++
  results = new Map()
  finished = new Map()
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function runOnce(request: AnalysisRequest): Promise<AnalysisReply> {
  const key = JSON.stringify(request)
  const store = results
  const done = finished
  const known = store.get(key)
  if (known !== undefined) return known
  const result = enqueue(key, request)
  store.set(key, result)
  // A failure is not kept, so that the next attempt starts fresh.
  result.then((reply) => done.set(key, reply), () => store.delete(key))
  return result
}

export type AnalysisState<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly data: T }

interface Settled<T> {
  readonly key: string
  /** The revision of the data that the result was asked for. */
  readonly revision: number
  readonly state: AnalysisState<T>
}

/**
 * Runs an analysis in the worker. While data changes, the previous result stays on screen. A result
 * that is already outdated is still shown when it is newer than that, because during a long import
 * the data can change again before each analysis is done.
 */
export function useAnalysis<R extends AnalysisRequest>(
  request: R,
): AnalysisState<ReplyFor<R['kind']>> {
  const current = useSyncExternalStore(subscribe, () => revision)
  const key = JSON.stringify(request)
  const [settled, setSettled] = useState<Settled<ReplyFor<R['kind']>> | null>(null)

  const wanted = useRef<string | null>(null)

  useEffect(() => {
    wanted.current = key
    return () => {
      wanted.current = null
    }
  }, [key])

  useEffect(() => {
    const finish = (state: AnalysisState<ReplyFor<R['kind']>>): void => {
      if (wanted.current !== key) return
      setSettled((shown) =>
        shown?.key === key && shown.revision > current ? shown : { key, revision: current, state })
    }
    runOnce(JSON.parse(key) as R).then(
      (reply) => finish({ status: 'ready', data: reply as ReplyFor<R['kind']> }),
      () => finish({ status: 'failed' }),
    )
  }, [key, current])

  if (settled === null || settled.key !== key) {
    const known = finished.get(key) as ReplyFor<R['kind']> | undefined
    return known === undefined ? { status: 'loading' } : { status: 'ready', data: known }
  }
  // "No data" from before an import must not be shown while the imported data is being read.
  const { state } = settled
  const isOutdated = settled.revision !== current
  return isOutdated && state.status === 'ready' && !state.data.hasData ? { status: 'loading' } : state
}
