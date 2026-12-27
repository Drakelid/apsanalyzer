import { useLiveQuery } from 'dexie-react-hooks'
import { DAY, type DataType } from '../../analysis/types'
import { addDemoConnection } from '../../data/connections'
import type { Connection } from '../../data/db'
import { summarizeConnection, type ConnectionSummary } from '../../data/store'
import { SourceNotes } from '../components/SourceNotes'
import { Screen, Section, Select } from '../components/ui'
import { changePreferences, db, useConnections, usePreferences } from '../state/database'
import { pathTo } from '../state/router'
import { syncAll, useSyncStatus } from '../state/sync'
import { statusText } from '../text/connections'
import { formatAge } from '../text/format'
import { DATA_TYPES } from '../text/insights'

export function Connections() {
  const connections = useConnections()
  const { progress } = useSyncStatus()
  if (connections === undefined) return null
  const isSyncing = Object.keys(progress).length > 0
  const canSync = connections.some((c) => !c.isPaused && !c.isDraft && c.connectorId !== 'file')
  return (
    <Screen title="Connections" intro="Where your data comes from. The app only reads it, and keeps it in this browser.">
      {connections.length > 0 && (
        <ul className="items">
          {connections.map((c) => <ConnectionItem key={c.id} connection={c} progress={progress[c.id]} />)}
        </ul>
      )}
      {canSync && (
        <div>
          <button type="button" disabled={isSyncing} onClick={() => void syncAll(true)}>
            {isSyncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      )}
      <Section title="Add a source">
        <div className="row">
          <a className="button primary" href={pathTo('connections', 'new')}>Nightscout</a>
          <a className="button" href={pathTo('connections', 'file')}>File from another app</a>
          {connections.length === 0 && (
            <button
              type="button"
              onClick={() => void addDemoConnection(db, 'Demo data', Date.now()).then(() => syncAll(true))}
            >
              Demo data
            </button>
          )}
        </div>
        <SourceNotes ids={connections.length === 0 ? ['nightscout', 'file', 'demo'] : ['nightscout', 'file']} />
      </Section>
      {connections.length > 1 && <MainSources connections={connections} />}
    </Screen>
  )
}

type Behind = ConnectionSummary & { readonly newestTreatment: number }

const isBehind = (summary: ConnectionSummary | undefined): summary is Behind =>
  summary?.newestTreatment != null && summary.newest !== null && summary.newest - summary.newestTreatment >= DAY

interface ConnectionItemProps {
  readonly connection: Connection
  readonly progress: number | undefined
}

function ConnectionItem({ connection, progress }: ConnectionItemProps) {
  const summary = useLiveQuery(() => summarizeConnection(db, connection.id), [connection.id])
  const now = Date.now()
  return (
    <li>
      <a className="item-link" href={pathTo('connections', connection.id)}>
        <span>
          <strong>{connection.name}</strong><br />
          <span className="small muted">
            {progress === undefined ? statusText(connection, now) : `Syncing, ${Math.round(progress * 100)}%`}
            {summary !== undefined && summary.newest !== null &&
              `. ${summary.records.toLocaleString('en-GB')} records, newest ${formatAge(summary.newest, now)}`}
            {isBehind(summary) && `, but newest treatment ${formatAge(summary.newestTreatment, now)}`}
          </span>
        </span>
      </a>
      {progress !== undefined && <progress value={progress} aria-label={`Syncing ${connection.name}`} />}
    </li>
  )
}

const AUTOMATIC = ''

interface MainSourcesProps {
  readonly connections: readonly Connection[]
}

/** Two sources often hold the same insulin, so each kind of data comes from one of them. */
function MainSources({ connections }: MainSourcesProps) {
  const { mainSource } = usePreferences()
  const choose = (type: DataType, id: string): void => {
    const others = Object.fromEntries(Object.entries(mainSource).filter(([key]) => key !== type))
    void changePreferences({ mainSource: id === AUTOMATIC ? others : { ...others, [type]: id } })
  }
  return (
    <Section title="Main source for each kind of data">
      <p className="small muted">
        Sources are not added together, so that nothing is counted twice. Gaps in glucose are filled from the others.
      </p>
      <div className="columns">
        {(Object.keys(DATA_TYPES) as DataType[]).map((type) => (
          <Select
            key={type}
            label={DATA_TYPES[type].replace(/^./, (c) => c.toUpperCase())}
            value={mainSource[type] ?? AUTOMATIC}
            options={[{ value: AUTOMATIC, label: 'Automatic' }, ...connections.map((c) => ({ value: c.id, label: c.name }))]}
            onChange={(id) => choose(type, id)}
          />
        ))}
      </div>
    </Section>
  )
}
