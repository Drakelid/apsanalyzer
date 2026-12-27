import { LinkList } from '../components/LinkList'
import { Screen } from '../components/ui'
import { pathTo } from '../state/router'
import { REPORTS } from '../text/reports'

export function ReportList() {
  return (
    <Screen title="Reports" intro="The period you choose is kept when you move between reports.">
      <LinkList links={REPORTS.map((r) => ({ href: pathTo('reports', r.value), name: r.label, note: r.note }))} />
    </Screen>
  )
}
