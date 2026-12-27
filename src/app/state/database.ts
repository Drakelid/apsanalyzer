import { useLiveQuery } from 'dexie-react-hooks'
import { createContext, useContext, useMemo } from 'react'
import { DAY, type Insight } from '../../analysis/types'
import {
  AppDatabase,
  DEFAULT_PREFERENCES,
  readPreferences,
  updatePreferences,
  type Connection,
  type Dismissal,
  type Preferences,
} from '../../data/db'
import { newestTime } from '../../data/store'
import { createFormatter, type Formatter } from '../text/format'
import { dataChanged } from './analysis'

export const db = new AppDatabase()

/** Set once in App, after the first read, so that screens never flash with default settings. */
export const PreferencesContext = createContext<Preferences>(DEFAULT_PREFERENCES)

export function usePreferences(): Preferences {
  return useContext(PreferencesContext)
}

export function useStoredPreferences(): Preferences | undefined {
  return useLiveQuery(() => readPreferences(db), [])
}

export async function changePreferences(change: Partial<Preferences>): Promise<void> {
  await updatePreferences(db, change)
  dataChanged()
}

export function useFormatter(): Formatter {
  const { unit } = usePreferences()
  return useMemo(() => createFormatter(unit), [unit])
}

export function useConnections(): readonly Connection[] | undefined {
  return useLiveQuery(async () => {
    const all = await db.connections.toArray()
    return all.sort((a, b) => a.createdAt - b.createdAt)
  }, [])
}

/** Time of the newest glucose reading from any source. Null when there is none. */
export function useLatestReading(): number | null | undefined {
  return useLiveQuery(async () => {
    const ids = await db.connections.toCollection().primaryKeys()
    const newest = await Promise.all(ids.map((id) => newestTime(db.glucose, id, Date.now() + DAY)))
    const times = newest.filter((t) => t !== null)
    return times.length === 0 ? null : Math.max(...times)
  }, [])
}

export function useDismissals(): readonly Dismissal[] | undefined {
  return useLiveQuery(() => db.dismissals.toArray(), [])
}

const HIDE_DAYS = 14
const MUCH_WORSE = 1.5

const VERY_LOW = 54
const MUCH_LOWER = 10

/** Lows can become more dangerous without lasting longer. */
function isDeeper(now: number | null, before: number | null | undefined): boolean {
  if (now === null || before == null) return false
  return before - now >= MUCH_LOWER || (now < VERY_LOW && before >= VERY_LOW)
}

export type Dismissable = Pick<Insight, 'key' | 'impactMinutes' | 'lowest' | 'safetyNotes' | 'params'>

/** What a dismissal has to remember, to tell later whether the insight says something new. */
export function dismissalOf(insight: Dismissable, notUseful: boolean, now: number): Dismissal {
  return {
    key: insight.key,
    dismissedAt: now,
    impactMinutes: insight.impactMinutes,
    lowest: insight.lowest,
    safetyNotes: insight.safetyNotes,
    alsoHigh: insight.params.alsoHighDays != null,
    notUseful,
  }
}

/** A safety text or a pattern of highs that has joined the insight since it was hidden. */
function hasNewContent(insight: Dismissable, found: Dismissal): boolean {
  const isNewNote = insight.safetyNotes.some((note) => !(found.safetyNotes ?? []).includes(note))
  return isNewNote || (insight.params.alsoHighDays != null && found.alsoHigh !== true)
}

/** A dismissed insight stays away for 14 days, unless it has become clearly worse. */
export function isDismissed(
  insight: Dismissable,
  dismissals: readonly Dismissal[],
  now: number,
): boolean {
  const found = dismissals.find((d) => d.key === insight.key)
  if (found === undefined || now - found.dismissedAt >= HIDE_DAYS * DAY) return false
  if (isDeeper(insight.lowest, found.lowest) || hasNewContent(insight, found)) return false
  return found.impactMinutes === 0 || insight.impactMinutes < found.impactMinutes * MUCH_WORSE
}
