import { useLiveQuery } from 'dexie-react-hooks'
import type { InsightReport } from '../../analysis/engine'
import { changePreferences, db, usePreferences } from '../state/database'
import { Notice } from './ui'

interface PregnancyInformationProps {
  readonly week: number | null
}

/**
 * DRAFT, awaiting clinical review. These texts are only reachable when the app is built with
 * VITE_PREGNANCY_MODE=on, which must not be done for a release before that review.
 */
export function PregnancyInformation({ week }: PregnancyInformationProps) {
  return (
    <Notice kind="alert">
      <h2>Pregnancy{week !== null && `, week ${week}`}</h2>
      <p><strong>This app does not monitor you.</strong> Nothing is checked while it is closed, so open it every day. No message does not mean that all is well.</p>
      <p>
        Ketones can become dangerous faster in pregnancy, and at lower glucose than usual. Follow the plan you
        have from your care team for when to test and what to do.
      </p>
      <p>
        Contact your maternity unit at once if you vomit and cannot keep fluids down, have ketones, have had a
        severe low, or notice that the baby moves less. A sudden fall in insulin needs late in pregnancy should
        also be discussed with them the same day.
      </p>
      <p className="small muted">Draft text that has not yet been reviewed by a clinician.</p>
    </Notice>
  )
}

interface InsulinCheckNoticeProps {
  readonly report: InsightReport
}

/** DRAFT, awaiting clinical review. A check that cannot be made must not look like good news. */
export function InsulinCheckNotice({ report }: InsulinCheckNoticeProps) {
  const check = report.results.find((r) => r.ruleId === 'N1')
  if (check?.outcome.kind !== 'notEnoughData') return null
  return (
    <Notice kind="alert">
      <p>
        <strong>The check for falling insulin needs cannot be made now.</strong> It needs complete insulin
        records for the last three days and for a week or more before them. This does not mean that all is well.
      </p>
      <p><a href="#/connections">Check your connections</a></p>
    </Notice>
  )
}

/** DRAFT, awaiting clinical review. Shown until it has been read once after each birth. */
export function AfterBirthReminder() {
  const { acknowledged } = usePreferences()
  const birth = useLiveQuery(() => db.contexts.filter((c) => c.kind === 'afterBirth' && c.endDay === null).first(), [])
  if (birth === undefined || acknowledged.includes(birth.id)) return null
  return (
    <Notice kind="alert">
      <h2>Insulin after birth</h2>
      <p>
        Insulin needs can fall by half or more after birth, and the risk of lows is then higher. Follow the plan
        from your care team for insulin settings, and contact them if you do not have one.
      </p>
      <div>
        <button type="button" onClick={() => void changePreferences({ acknowledged: [...acknowledged, birth.id] })}>I have read this</button>
      </div>
      <p className="small muted">Draft text that has not yet been reviewed by a clinician.</p>
    </Notice>
  )
}
