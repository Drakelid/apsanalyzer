import { InstallHint } from '../components/InstallHint'
import { LinkList } from '../components/LinkList'
import { Screen } from '../components/ui'
import { pathTo } from '../state/router'

const LINKS = [
  { href: pathTo('connections'), name: 'Connections', note: 'Where your data comes from' },
  { href: pathTo('context'), name: 'Health context', note: 'Slow absorption, illness' },
  { href: pathTo('print'), name: 'Report for a clinic visit', note: 'Print, or save as PDF' },
  { href: pathTo('settings'), name: 'Settings', note: 'Units, targets, backup, delete data' },
]

export function More() {
  return (
    <Screen title="More">
      <LinkList links={LINKS} />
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
