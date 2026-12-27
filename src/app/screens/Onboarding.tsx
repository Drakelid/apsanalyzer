import { useState } from 'react'
import { TARGETS } from '../../analysis/targets'
import { addDemoConnection } from '../../data/connections'
import { Checkbox, Notice, Screen, Section, Segments } from '../components/ui'
import { RestoreForm } from '../components/BackupForms'
import { InstallHint } from '../components/InstallHint'
import { SourceNotes } from '../components/SourceNotes'
import { changePreferences, db } from '../state/database'
import { navigate } from '../state/router'
import { markUsed, requestPersistentStorage, wasUsed } from '../state/storage'
import { syncAll } from '../state/sync'
import { saveFirstTargets, type FirstTargets } from '../state/targets'
import { createFormatter, type Unit } from '../text/format'
import { TARGET_NAMES, targetRange } from '../text/targets'

type Start = 'nightscout' | 'file' | 'demo'

const FIRST_TARGETS: readonly FirstTargets[] = ['general', 'highRisk']

export function Onboarding() {
  const [unit, setUnit] = useState<Unit>('mmol')
  const [targets, setTargets] = useState<FirstTargets>('general')
  const [accepted, setAccepted] = useState(false)
  const [isStarting, setIsStarting] = useState(false)
  const [hasFailed, setHasFailed] = useState(false)

  const start = async (choice: Start): Promise<void> => {
    setIsStarting(true)
    setHasFailed(false)
    try {
      await saveFirstTargets(targets)
      if (choice === 'demo') await addDemoConnection(db, 'Demo data', Date.now())
      // The browser may refuse, which Settings then shows.
      await requestPersistentStorage().catch(() => false)
      if (choice === 'nightscout') navigate('connections', 'new')
      else if (choice === 'file') navigate('connections', 'file')
      else navigate('')
      await changePreferences({ unit, onboarded: true })
      markUsed()
      if (choice === 'demo') void syncAll(true)
    } catch {
      setHasFailed(true)
    } finally {
      setIsStarting(false)
    }
  }

  return (
    <Screen title="See what repeats in your AAPS data">
      {wasUsed() && (
        <Notice kind="alert">
          <p>
            <strong>The browser has deleted this app’s data.</strong> This can happen when storage
            is low, when browsing data is cleared, or after a long time without use.
          </p>
          <p>Restore a backup below, or connect your source again to import its history.</p>
        </Notice>
      )}
      <div className="stack">
        <p>
          This app reads your glucose, insulin, carb and loop data, finds patterns that repeat, and
          shows the days behind each one.
        </p>
        <ul>
          <li>It only reads. It cannot change AAPS, Nightscout or your pump.</li>
          <li>
            Your data goes from your own source to this browser, and is kept only there. T1Pal sites are
            read through the server that hosts this app, which stores nothing.
          </li>
          <li>It gives no alarms and checks nothing while it is closed.</li>
          <li>It never suggests a dose or a setting value.</li>
        </ul>
      </div>
      <Section title="Glucose unit">
        <div>
          <Segments
            label="Glucose unit"
            value={unit}
            options={[{ value: 'mmol', label: 'mmol/L' }, { value: 'mgdl', label: 'mg/dL' }]}
            onChange={setUnit}
          />
        </div>
      </Section>
      <Section title="Glucose targets">
        <div>
          <Segments
            label="Glucose targets"
            value={targets}
            options={FIRST_TARGETS.map((value) => ({ value, label: TARGET_NAMES[value] }))}
            onChange={setTargets}
          />
        </div>
        <p className="small muted">
          {targetRange(TARGETS[targets], createFormatter(unit))}, with a goal of at
          least {TARGETS[targets].goals.inRange}% of the time in range and less
          than {TARGETS[targets].goals.below}% below it. If your care team has given you other targets,
          enter them in Settings.
        </p>
      </Section>
      <InstallHint />
      <Section title="Where is your data?">
        <SourceNotes ids={['nightscout', 'file', 'demo']} />
        <Checkbox checked={accepted} onChange={setAccepted}>
          I understand that this app is not for treatment decisions, and that I should discuss
          changes to my treatment with my care team.
        </Checkbox>
        <div className="row">
          <button type="button" className="primary" disabled={!accepted || isStarting} onClick={() => void start('nightscout')}>
            Connect Nightscout
          </button>
          <button type="button" disabled={!accepted || isStarting} onClick={() => void start('file')}>
            Import a file
          </button>
          <button type="button" disabled={!accepted || isStarting} onClick={() => void start('demo')}>
            Try with demo data
          </button>
        </div>
        {hasFailed && (
          <Notice kind="alert" live>
            <p>Your choices could not be saved. Storage in this browser may be full or turned off, for example in a private window.</p>
          </Notice>
        )}
        <details open={wasUsed()}>
          <summary>Restore a backup</summary>
          <RestoreForm onRestored={() => { markUsed(); navigate('') }} />
        </details>
      </Section>
    </Screen>
  )
}
