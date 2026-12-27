import { parentPort, workerData } from 'node:worker_threads'
import { runInsights } from '../engine'
import { patternless } from './builder'

/** Runs in a thread of its own: counts the given windows that show an insight. */
const seeds = workerData as readonly number[]
parentPort?.postMessage(seeds.filter((seed) => runInsights(patternless(14, seed)).insights.length > 0).length)
