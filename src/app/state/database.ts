import { useLiveQuery } from 'dexie-react-hooks'
import { createContext, useContext, useMemo } from 'react'
import { DAY } from '../../analysis/types'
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

/** A dismissed insight stays away for 14 days, unless it has become clearly worse. */
export function isDismissed(
  insight: { readonly key: string; readonly impactMinutes: number },
  dismissals: readonly Dismissal[],
  now: number,
): boolean {
  const found = dismissals.find((d) => d.key === insight.key)
  if (found === undefined || now - found.dismissedAt >= HIDE_DAYS * DAY) return false
  return found.impactMinutes === 0 || insight.impactMinutes < found.impactMinutes * MUCH_WORSE
}
