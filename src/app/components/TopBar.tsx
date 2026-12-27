import { useEffect, useState } from 'react'
import { HOUR, MINUTE } from '../../analysis/types'
import { DEMO_CONNECTION_ID } from '../../data/connections'
import { screenOf, type Route, type ScreenId } from '../state/backLink'
import { useConnections, useLatestReading } from '../state/database'
import { currentBackLink, markReturn, markTab, pathTo } from '../state/router'
import { useSyncStatus } from '../state/sync'
import { formatAge } from '../text/format'
import { CompareIcon, DayIcon, MoreIcon, OverviewIcon, PreviousIcon, ReportsIcon } from './icons'

const TABS = [
  { route: '', label: 'Overview', Icon: OverviewIcon, screens: ['overview'] },
  { route: 'reports', label: 'Reports', Icon: ReportsIcon, screens: ['reports', 'report'] },
  { route: 'day', label: 'Day', Icon: DayIcon, screens: ['day'] },
  { route: 'compare', label: 'Compare', Icon: CompareIcon, screens: ['compare'] },
  { route: 'more', label: 'More', Icon: MoreIcon, screens: ['more', 'connections', 'connection', 'context', 'settings', 'print'] },
] as const satisfies readonly { readonly screens: readonly ScreenId[]; readonly [key: string]: unknown }[]

function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** The age of the newest data is on every screen, so that old data never looks current. */
function DataStatus() {
  const latest = useLatestReading()
  const isDemo = useConnections()?.some((c) => c.id === DEMO_CONNECTION_ID) ?? false
  const now = useNow()
  const { progress } = useSyncStatus()
  const shares = Object.values(progress)
  const isOld = latest != null && now - latest > HOUR
  return (
    <p className="data-status">
      {isDemo && <><strong>Made-up demo data</strong>, </>}
      {shares.length > 0 && <>Syncing {Math.round(Math.min(...shares) * 100)}%, </>}
      {latest === undefined ? '' : latest === null ? 'no glucose data' : (
        <span className={isOld ? 'status-old' : undefined}>newest glucose {formatAge(latest, now)}</span>
      )}
    </p>
  )
}

interface TopBarProps {
  readonly route: Route
}

/** On phones the tabs are fixed to the bottom of the screen, within reach of a thumb. */
export function TopBar({ route }: TopBarProps) {
  const screen = screenOf(route)
  return (
    <header className="top-bar">
      <strong className="brand">APS Analyzer</strong>
      <nav className="tabs" aria-label="Main">
        {TABS.map(({ route: target, label, Icon, screens }) => (
          <a
            key={target}
            href={pathTo(target)}
            aria-current={(screens as readonly ScreenId[]).includes(screen) ? 'page' : undefined}
            onClick={() => markTab(target)}
          >
            <Icon />
            {label}
          </a>
        ))}
      </nav>
      <DataStatus />
    </header>
  )
}

export function BackLink({ route }: TopBarProps) {
  const back = currentBackLink(route)
  if (back === null) return null
  return (
    <a className="back" href={pathTo(...back.route)} onClick={() => markReturn(back.route)}>
      <PreviousIcon />
      <span><span className="visually-hidden">Back to </span>{back.name}</span>
    </a>
  )
}
