import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import { deleteAllData, deletePregnancyData, type Preferences } from '../../data/db'
import { BackupForm, RestoreForm } from '../components/BackupForms'
import { ConfirmButton } from '../components/ConfirmButton'
import { TargetSettings } from '../components/TargetSettings'
import { Field, Notice, Screen, Section, Segments, Select } from '../components/ui'
import { dataChanged } from '../state/analysis'
import { PREGNANCY_MODE } from '../state/config'
import { changePreferences, db, usePreferences } from '../state/database'
import { clearCaches, clearUsed, isStoragePersistent, requestPersistentStorage } from '../state/storage'
import { formatClock, minuteFromClock, type Unit } from '../text/format'

export function Settings() {
  const preferences = usePreferences()
  return (
    <Screen title="Settings">
      <TargetSettings />
      <Section title="Display">
        <div className="stack">
          <h3>Glucose unit</h3>
          <div>
            <Segments<Unit>
              label="Glucose unit"
              value={preferences.unit}
              options={[{ value: 'mmol', label: 'mmol/L' }, { value: 'mgdl', label: 'mg/dL' }]}
              onChange={(unit) => void changePreferences({ unit })}
            />
          </div>
          <h3>Appearance</h3>
          <div>
            <Segments<Preferences['theme']>
              label="Appearance"
              value={preferences.theme}
              options={[{ value: 'system', label: 'As phone' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]}
              onChange={(theme) => void changePreferences({ theme })}
            />
          </div>
        </div>
      </Section>
      <Section title="Times of day">
        <StartTimes
          title="Meals start at"
          names={{ breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', night: 'Night' }}
          values={preferences.mealStarts}
          onChange={(mealStarts) => void changePreferences({ mealStarts })}
        />
        <StartTimes
          title="Parts of the day start at"
          names={{ night: 'Night', morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening' }}
          values={preferences.blockStarts}
          onChange={(blockStarts) => void changePreferences({ blockStarts })}
        />
      </Section>
      <Section title="Analysis">
        <Select
          label="A normal meal affects glucose for"
          hint="If food is absorbed slowly because of a condition or medicine, use Health context instead."
          value={String(preferences.absorptionHours)}
          options={[3, 4, 5, 6].map((h) => ({ value: String(h), label: `${h} hours` }))}
          onChange={(hours) => void changePreferences({ absorptionHours: Number(hours) })}
        />
        <Select<Preferences['timeZone']>
          label="Time zone"
          hint="“As recorded” keeps the local time you had on journeys."
          value={preferences.timeZone}
          options={[{ value: 'records', label: 'As recorded' }, { value: 'device', label: 'This phone’s time zone' }]}
          onChange={(timeZone) => void changePreferences({ timeZone })}
        />
      </Section>
      <Section title="Backup"><BackupForm /></Section>
      <Section title="Restore a backup"><RestoreForm onRestored={() => undefined} /></Section>
      <StorageSection />
      <DeleteSection />
    </Screen>
  )
}

interface StartTimesProps<K extends string> {
  readonly title: string
  readonly names: Readonly<Record<K, string>>
  readonly values: Readonly<Record<K, number>>
  readonly onChange: (values: Readonly<Record<K, number>>) => void
}

/** The times must follow each other around the clock, and may pass midnight once. */
function isInOrder(minutes: readonly number[]): boolean {
  const drops = minutes.filter((m, i) => m >= minutes[(i + 1) % minutes.length]!).length
  return drops === 1
}

function StartTimes<K extends string>({ title, names, values, onChange }: StartTimesProps<K>) {
  const [hasError, setHasError] = useState(false)
  const keys = Object.keys(names) as K[]
  const change = (key: K, text: string): void => {
    const minute = minuteFromClock(text)
    if (minute === null) return
    const next = { ...values, [key]: minute }
    const isValid = isInOrder(keys.map((k) => next[k]))
    setHasError(!isValid)
    if (isValid) onChange(next)
  }
  return (
    <fieldset>
      <legend>{title}</legend>
      <div className="columns">
        {keys.map((key) => (
          <Field key={key} label={names[key]}>
            {(ids) => (
              <input
                {...ids} key={values[key]} type="time" defaultValue={formatClock(values[key])}
                onBlur={(e) => change(key, e.target.value)}
              />
            )}
          </Field>
        ))}
      </div>
      {hasError && <p className="small" role="alert">The times must follow each other through the day. The last change was not saved.</p>}
    </fieldset>
  )
}

function StorageSection() {
  const [isPersistent, setIsPersistent] = useState<boolean | null>(null)
  const [wasRefused, setWasRefused] = useState(false)
  useEffect(() => {
    let isCurrent = true
    void isStoragePersistent().then((result) => {
      if (isCurrent) setIsPersistent(result)
    })
    return () => {
      isCurrent = false
    }
  }, [])
  const request = async (): Promise<void> => {
    const isGranted = await requestPersistentStorage()
    setIsPersistent(isGranted)
    setWasRefused(!isGranted)
  }
  return (
    <Section title="Storage">
      {isPersistent === true && <p>The browser has agreed not to delete this app’s data on its own.</p>}
      {isPersistent === false && (
        <>
          <p>
            The browser may delete this app’s data when storage is low or after a long time without use. Adding
            the app to your home screen makes this less likely. A backup protects your settings.
          </p>
          <div><button type="button" onClick={() => void request()}>Ask the browser to keep the data</button></div>
          {wasRefused && <Notice kind="note" live><p>The browser did not agree. Add the app to your home screen and try again.</p></Notice>}
        </>
      )}
    </Section>
  )
}

function DeleteSection() {
  const [hasFailed, setHasFailed] = useState(false)
  // A backup can hold pregnancy data even when this build does not offer the mode.
  const pregnancyEntries = useLiveQuery(() => db.contexts.where('kind').anyOf('pregnancy', 'afterBirth').count(), [])
  const deleteAll = async (): Promise<void> => {
    try {
      await deleteAllData(db)
      clearUsed()
      await clearCaches()
      window.location.hash = ''
      window.location.reload()
    } catch {
      setHasFailed(true)
    }
  }
  return (
    <Section title="Delete">
      {(PREGNANCY_MODE || (pregnancyEntries ?? 0) > 0) && (
        <ConfirmButton
          label="Delete pregnancy data"
          question="Everything about pregnancy and the time after birth is deleted from this browser."
          confirmLabel="Delete pregnancy data"
          onConfirm={() => void deletePregnancyData(db).then(dataChanged)}
        />
      )}
      <ConfirmButton
        label="Delete everything"
        question="All data, connections, tokens and settings in this app are deleted from this browser. Your Nightscout site is not changed. This cannot be undone."
        confirmLabel="Delete everything"
        onConfirm={() => void deleteAll()}
      />
      {hasFailed && <Notice kind="alert" live><p>Not everything could be deleted. Close other tabs with this app and try again.</p></Notice>}
    </Section>
  )
}
