import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { dismissalOf, isDismissed, type Dismissable } from './database'

const NOW = 1_000_000_000
const DAY = 86_400_000
const insight: Dismissable = { key: 'L1-180', impactMinutes: 100, lowest: 60, safetyNotes: [], params: {} }
const dismissal = dismissalOf(insight, false, NOW)

test('a hidden insight stays hidden for 14 days', () => {
  expect(isDismissed(insight, [], NOW)).toBe(false)
  expect(isDismissed(insight, [dismissal], NOW + 13 * DAY)).toBe(true)
  expect(isDismissed(insight, [dismissal], NOW + 14 * DAY)).toBe(false)
})

test('it comes back earlier when it lasts much longer, or when the lows are deeper', () => {
  expect(isDismissed({ ...insight, impactMinutes: 160 }, [dismissal], NOW)).toBe(false)
  expect(isDismissed({ ...insight, lowest: 57 }, [dismissal], NOW)).toBe(true)
  expect(isDismissed({ ...insight, lowest: 53 }, [dismissal], NOW)).toBe(false)
  expect(isDismissed({ ...insight, lowest: 42 }, [{ ...dismissal, lowest: 52 }], NOW)).toBe(false)
  // Entries from before the depth was stored, and insights that are not about lows.
  expect(isDismissed({ ...insight, lowest: 42 }, [{ ...dismissal, lowest: undefined }], NOW)).toBe(true)
  expect(isDismissed({ ...insight, lowest: null }, [{ ...dismissal, lowest: null }], NOW)).toBe(true)
})

test('it comes back when it carries a new safety text or a pattern of highs', () => {
  const high: Dismissable = { ...insight, params: { alsoHighDays: 9 } }
  const urgent: Dismissable = { ...insight, safetyNotes: ['ketones'] }
  expect(isDismissed(high, [dismissal], NOW)).toBe(false)
  expect(isDismissed(urgent, [dismissal], NOW)).toBe(false)
  expect(isDismissed(high, [dismissalOf(high, false, NOW)], NOW)).toBe(true)
  expect(isDismissed(urgent, [dismissalOf(urgent, false, NOW)], NOW)).toBe(true)
})
