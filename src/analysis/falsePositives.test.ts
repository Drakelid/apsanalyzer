import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { build, type Rolldown } from 'vite'
import { expect, test } from 'vitest'
import { range } from './testing/builder'

const WINDOWS = 400
const LIMIT = 0.05
/** The windows do not depend on each other, so they are divided over this many threads. */
const THREADS = 4

/** The code of the thread as one script, because Node cannot load the source files itself. */
async function bundleWorker(): Promise<string> {
  const result = (await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      ssr: fileURLToPath(new URL('./testing/falsePositives.worker.ts', import.meta.url)),
      write: false,
      rolldownOptions: { output: { format: 'cjs' } },
    },
  })) as Rolldown.RolldownOutput
  return result.output[0].code
}

function countHits(code: string, seeds: readonly number[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(code, { eval: true, workerData: seeds })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('The thread ended without a result')))
  })
}

test('shows an insight in fewer than 1 in 20 windows without a built-in pattern', async () => {
  const code = await bundleWorker()
  const seeds = range(WINDOWS).map((i) => 1000 + i)
  const parts = range(THREADS).map((part) => seeds.filter((_, i) => i % THREADS === part))
  const hits = await Promise.all(parts.map((part) => countHits(code, part)))
  expect(hits.reduce((sum, h) => sum + h, 0) / WINDOWS).toBeLessThan(LIMIT)
}, 180_000)
