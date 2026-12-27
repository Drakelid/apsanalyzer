import { expect, test } from 'vitest'
import { runInsights } from './engine'
import { patternless, range } from './testing/builder'

const WINDOWS = 400
const LIMIT = 0.05

test('shows an insight in fewer than 1 in 20 windows without a built-in pattern', () => {
  const hits = range(WINDOWS).flatMap((seed) =>
    runInsights(patternless(14, 1000 + seed)).insights.length > 0 ? [seed] : [],
  )
  expect(hits.length / WINDOWS).toBeLessThan(LIMIT)
}, 180_000)