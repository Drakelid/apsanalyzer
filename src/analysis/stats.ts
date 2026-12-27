export function mean(values: readonly number[]): number {
  return values.length === 0 ? NaN : values.reduce((sum, v) => sum + v, 0) / values.length
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return NaN
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

export interface Weighted {
  readonly value: number
  readonly weight: number
}

/** Percentile with linear interpolation between the centres of each value's weight. */
export function weightedPercentile(items: readonly Weighted[], percentile: number): number {
  const sorted = items.filter((i) => i.weight > 0).sort((a, b) => a.value - b.value)
  if (sorted.length === 0) return NaN
  const total = sorted.reduce((sum, i) => sum + i.weight, 0)
  const wanted = (percentile / 100) * total
  let cumulative = 0
  let previousCentre = 0
  let previousValue = sorted[0]!.value
  for (const item of sorted) {
    const centre = cumulative + item.weight / 2
    if (wanted <= centre) {
      if (cumulative === 0) return item.value
      const share = (wanted - previousCentre) / (centre - previousCentre)
      return previousValue + share * (item.value - previousValue)
    }
    cumulative += item.weight
    previousCentre = centre
    previousValue = item.value
  }
  return previousValue
}

/** Small seeded generator, so that the same data always gives the same result. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface Interval {
  readonly estimate: number
  readonly low: number
  readonly high: number
}

const RESAMPLES = 1000
const SEED = 20261227

type Statistic = (values: readonly number[]) => number

function resample(values: readonly number[], random: () => number): readonly number[] {
  return values.map(() => values[Math.floor(random() * values.length)]!)
}

function interval(estimate: number, draws: readonly number[]): Interval {
  const sorted = [...draws].sort((a, b) => a - b)
  const at = (share: number): number => sorted[Math.round(share * (sorted.length - 1))]!
  return { estimate, low: at(0.025), high: at(0.975) }
}

/** 95% interval for statistic(b) - statistic(a). Each value must be one independent unit, such as a day. */
export function bootstrapDifference(
  a: readonly number[],
  b: readonly number[],
  statistic: Statistic = mean,
): Interval {
  const random = seededRandom(SEED)
  const draws = Array.from(
    { length: RESAMPLES },
    () => statistic(resample(b, random)) - statistic(resample(a, random)),
  )
  return interval(statistic(b) - statistic(a), draws)
}

export function bootstrapMean(values: readonly number[]): Interval {
  const random = seededRandom(SEED)
  const draws = Array.from({ length: RESAMPLES }, () => mean(resample(values, random)))
  return interval(mean(values), draws)
}

export function excludesZero(i: Interval): boolean {
  return i.low > 0 || i.high < 0
}

/** Rounds shares of 100 so that they still add up to 100 (largest remainder method). */
export function roundTo100(shares: readonly number[]): readonly number[] {
  const floors = shares.map(Math.floor)
  const missing = Math.round(shares.reduce((s, v) => s + v, 0)) - floors.reduce((s, v) => s + v, 0)
  const order = shares
    .map((share, index) => ({ index, remainder: share - Math.floor(share) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
    .slice(0, Math.max(0, missing))
    .map((item) => item.index)
  const raised = new Set(order)
  return floors.map((value, index) => (raised.has(index) ? value + 1 : value))
}
