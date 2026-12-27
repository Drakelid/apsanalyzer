import { useEffect, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { HOUR, MINUTE } from '../analysis/types'
import { PeriodProvider } from './components/period'
import { Notice } from './components/ui'
import { Compare } from './screens/Compare'
import { ConnectionScreen } from './screens/ConnectionScreen'
import { Connections } from './screens/Connections'
import { DayScreen } from './screens/DayScreen'
import { FileImport } from './screens/FileImport'
import { HealthContextScreen } from './screens/HealthContextScreen'
import { InsightScreen } from './screens/InsightScreen'
import { More } from './screens/More'
import { Onboarding } from './screens/Onboarding'
import { Overview } from './screens/Overview'
import { PrintScreen } from './screens/PrintScreen'
import { Reports } from './screens/Reports'
import { Settings } from './screens/Settings'
import { PREGNANCY_MODE } from './state/config'
import { db, PreferencesContext, useLatestReading, useStoredPreferences } from './state/database'
import { pathTo, useRoute, useScreenFocus } from './state/router'
import { useAutoSync, useSyncStatus } from './state/sync'
import { useLiveQuery } from 'dexie-react-hooks'
import { formatAge } from './text/format'

const TABS = [
  { route: '', label: 'Overview' },
  { route: 'reports', label: 'Reports' },
  { route: 'day', label: 'Day' },
  { route: 'compare', label: 'Compare' },
  { route: 'more', label: 'More' },
]
/** Screens that are reached from "More". */
const UNDER_MORE = ['connections', 'context', 'settings', 'print']

function CurrentScreen({ route }: { readonly route: readonly string[] }) {
  const [name, first] = route
  switch (name) {
    case 'insight':
      return <InsightScreen insightKey={first ?? ''} />
    case 'reports':
      return <Reports report={first} />
    case 'day':
      return <DayScreen iso={first} />
    case 'compare':
      return <Compare />
    case 'more':
      return <More />
    case 'connections':
      if (first === 'file') return <FileImport />
      return first === undefined ? <Connections /> : <ConnectionScreen key={first} id={first === 'new' ? null : first} />
    case 'context':
      return <HealthContextScreen />
    case 'settings':
      return <Settings />
    case 'print':
      return <PrintScreen />
    default:
      return <Overview />
  }
}

function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** The age of the newest data is on every screen, so that old data never looks current. */
function StatusLine() {
  const latest = useLatestReading()
  const now = useNow()
  const { progress } = useSyncStatus()
  const shares = Object.values(progress)
  const isOld = latest != null && now - latest > HOUR
  return (
    <div className="status-line">
      <strong>APS Analyzer</strong>
      <span>
        {shares.length > 0 && <>Syncing {Math.round(Math.min(...shares) * 100)}%, </>}
        {latest === undefined ? '' : latest === null ? 'no glucose data' : (
          <span className={isOld ? 'status-old' : undefined}>newest glucose {formatAge(latest, now)}</span>
        )}
      </span>
    </div>
  )
}

function UpdatePrompt() {
  const { needRefresh: [needRefresh, setNeedRefresh], updateServiceWorker } = useRegisterSW()
  if (!needRefresh) return null
  return (
    <div className="no-print">
      <Notice live>
        <p>A new version of the app is ready.</p>
        <div className="row">
          <button type="button" className="primary" onClick={() => void updateServiceWorker(true)}>Update now</button>
          <button type="button" onClick={() => setNeedRefresh(false)}>Later</button>
        </div>
      </Notice>
    </div>
  )
}

function useTheme(theme: 'system' | 'light' | 'dark' | undefined): void {
  useEffect(() => {
    if (theme === undefined) return
    const root = document.documentElement
    if (theme === 'system') delete root.dataset.theme
    else root.dataset.theme = theme
  }, [theme])
}

/** Needs change quickly in pregnancy, so the default period is shorter. */
function useDefaultPeriod(): number | undefined {
  return useLiveQuery(async () => {
    if (!PREGNANCY_MODE) return 14
    const active = await db.contexts.filter((c) => c.kind === 'pregnancy' && c.endDay === null).count()
    return active > 0 ? 7 : 14
  }, [])
}

export function App() {
  const route = useRoute()
  const preferences = useStoredPreferences()
  const defaultPeriod = useDefaultPeriod()
  useTheme(preferences?.theme)
  useAutoSync(preferences?.onboarded === true)
  useScreenFocus(route)
  if (preferences === undefined || defaultPeriod === undefined) return null

  const active = UNDER_MORE.includes(route[0] ?? '') ? 'more' : route[0]
  return (
    <PreferencesContext value={preferences}>
      <PeriodProvider initial={defaultPeriod}>
        <div className="app">
          {!preferences.onboarded ? (
            <Onboarding />
          ) : (
            <>
              <StatusLine />
              <UpdatePrompt />
              <CurrentScreen route={route} />
              <nav className="tabs" aria-label="Main">
                {TABS.map((tab) => (
                  <a key={tab.route} href={pathTo(tab.route)} aria-current={active === tab.route ? 'page' : undefined}>
                    {tab.label}
                  </a>
                ))}
              </nav>
            </>
          )}
        </div>
      </PeriodProvider>
    </PreferencesContext>
  )
}
