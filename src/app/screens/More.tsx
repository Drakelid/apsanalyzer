import { InstallHint } from '../components/InstallHint'
import { Screen } from '../components/ui'
import { pathTo } from '../state/router'

const LINKS = [
  { route: 'connections', name: 'Connections', note: 'Where your data comes from' },
  { route: 'context', name: 'Health context', note: 'Slow absorption, illness' },
  { route: 'print', name: 'Report for a clinic visit', note: 'Print, or save as PDF' },
  { route: 'settings', name: 'Settings', note: 'Units, targets, backup, delete data' },
]

export function More() {
  return (
    <Screen title="More">
      <ul className="items">
        {LINKS.map((l) => (
          <li key={l.route}>
            <a className="item-link" href={pathTo(l.route)}>
              <span><strong>{l.name}</strong><br /><span className="small muted">{l.note}</span></span>
            </a>
          </li>
        ))}
      </ul>
      <InstallHint />
      <p className="small muted">
        This app is not for treatment decisions. Discuss changes to your treatment with your care team.
      </p>
      <p className="small muted">
        Version {__APP_VERSION__}, built {new Date(__BUILD_TIME__).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
      </p>
    </Screen>
  )
}
