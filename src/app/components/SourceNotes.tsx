import { getConnector } from '../../data/connectors/registry'
import type { ConnectorId } from '../../data/connectors/types'
import { SOURCES } from '../text/connections'
import { DATA_TYPES } from '../text/insights'

interface SourceNotesProps {
  readonly ids: readonly ConnectorId[]
}

const list = new Intl.ListFormat('en-GB', { type: 'conjunction' })

/** What each source gives, and what the user needs to have ready for it. */
export function SourceNotes({ ids }: SourceNotesProps) {
  return (
    <ul className="small">
      {ids.map((id) => (
        <li key={id}>
          <strong>{SOURCES[id].name}</strong>{' '}
          <span className="muted">
            {SOURCES[id].gives} {list.format(getConnector(id).provides.map((type) => DATA_TYPES[type]))}. {SOURCES[id].needs}
          </span>
        </li>
      ))}
    </ul>
  )
}
