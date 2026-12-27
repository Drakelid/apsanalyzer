import { useEffect } from 'react'
import { PeriodProvider } from './components/period'
import { BackLink, TopBar } from './components/TopBar'
import { UpdatePrompt } from './components/UpdatePrompt'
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
import { ReportList } from './screens/ReportList'
import { Settings } from './screens/Settings'
import { PREGNANCY_MODE } from './state/config'
import { db, PreferencesContext, useStoredPreferences } from './state/database'
import { useRoute, useScreenFocus } from './state/router'
import { useAutoSync } from './state/sync'
import { useLiveQuery } from 'dexie-react-hooks'

function CurrentScreen({ route }: { readonly route: readonly string[] }) {
  const [name, first] = route
  switch (name) {
    case 'insight':
      return <InsightScreen insightKey={first ?? ''} />
    case 'reports':
      return first === undefined ? <ReportList /> : <Reports report={first} />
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

  return (
    <PreferencesContext value={preferences}>
      <PeriodProvider initial={defaultPeriod}>
        <div className="app">
          {!preferences.onboarded ? (
            <Onboarding />
          ) : (
            <>
              <TopBar route={route} />
              <UpdatePrompt />
              <BackLink route={route} />
              <CurrentScreen route={route} />
            </>
          )}
        </div>
      </PeriodProvider>
    </PreferencesContext>
  )
}
