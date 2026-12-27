import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { pregnancyWeek } from '../../analysis/rules/settingsRules'
import { dayFromIso, dayToIso } from '../../analysis/time'
import type { DayNumber, DiabetesType, HealthContext } from '../../analysis/types'
import { ConfirmButton } from '../components/ConfirmButton'
import { DateField } from '../components/DateField'
import { PregnancyInformation } from '../components/PregnancyInformation'
import { Checkbox, Field, Screen, Section, Select } from '../components/ui'
import { dataChanged } from '../state/analysis'
import { PREGNANCY_MODE } from '../state/config'
import { db } from '../state/database'
import { todayHere as today } from '../state/today'
import { CONTEXT_NAMES, contextText } from '../text/context'
import { ILLNESS_ADVICE } from '../text/insights'

type NewContext = HealthContext extends infer C ? (C extends HealthContext ? Omit<C, 'id'> : never) : never

async function saveContext(context: HealthContext): Promise<void> {
  await db.contexts.put(context)
  dataChanged()
}

const addContext = (context: NewContext): Promise<void> =>
  saveContext({ ...context, id: crypto.randomUUID() } as HealthContext)

const isPregnancyRelated = (c: HealthContext): boolean => c.kind === 'pregnancy' || c.kind === 'afterBirth'

export function HealthContextScreen() {
  const contexts = useLiveQuery(() => db.contexts.toArray(), [])
  if (contexts === undefined) return null
  const visible = contexts
    .filter((c) => PREGNANCY_MODE || !isPregnancyRelated(c))
    .sort((a, b) => b.startDay - a.startDay)
  const active = visible.filter((c) => c.endDay === null)
  const isActive = (kind: HealthContext['kind']): boolean => active.some((c) => c.kind === kind)
  const pregnancy = active.find((c) => c.kind === 'pregnancy')
  return (
    <Screen title="Health context" intro="Some things change how your data should be read. Everything here is optional and stays in this browser.">
      {pregnancy !== undefined && <PregnancyInformation week={pregnancyWeek(pregnancy.dueDay, today())} />}
      {visible.length > 0 && (
        <Section title="Saved">
          <ul className="items">{visible.map((c) => <ContextItem key={c.id} context={c} />)}</ul>
        </Section>
      )}
      {!isActive('slowAbsorption') && <SlowAbsorptionForm />}
      {!isActive('illness') && (
        <Section title="Illness">
          <p>Days with illness are left out of insights, because insulin needs are different then.</p>
          <p>{ILLNESS_ADVICE}</p>
          <div>
            <button type="button" onClick={() => void addContext({ kind: 'illness', startDay: today(), endDay: null })}>I am ill now</button>
          </div>
        </Section>
      )}
      {PREGNANCY_MODE && pregnancy === undefined && <PregnancyForm />}
      {PREGNANCY_MODE && pregnancy !== undefined && (
        <Section title="After birth">
          <p>Insulin needs usually fall at once after birth. This ends pregnancy targets and starts a new comparison period.</p>
          <ConfirmButton
            label="The baby is born"
            question="Pregnancy targets and the check for falling insulin needs end today. Earlier data is no longer used for insights."
            confirmLabel="End pregnancy mode"
            onConfirm={() => void saveContext({ ...pregnancy, endDay: today() - 1 })
              .then(() => addContext({ kind: 'afterBirth', startDay: today(), endDay: null }))}
          />
        </Section>
      )}
    </Screen>
  )
}

function ContextItem({ context }: { readonly context: HealthContext }) {
  return (
    <li className="stack">
      <p><strong>{CONTEXT_NAMES[context.kind]}</strong><br /><span className="muted">{contextText(context)}</span></p>
      <div className="columns">
        <DateField
          label="First day" value={context.startDay} max={context.endDay ?? today()}
          onChange={(startDay) => void saveContext({ ...context, startDay })}
        />
        <DateField
          label="Last day" hint="Empty while it lasts" value={context.endDay} min={context.startDay}
          onChange={(endDay) => void saveContext({ ...context, endDay })}
          onClear={() => void saveContext({ ...context, endDay: null })}
        />
      </div>
      <div className="row">
        {context.endDay === null && (
          <button type="button" onClick={() => void saveContext({ ...context, endDay: Math.max(context.startDay, today()) })}>It ended today</button>
        )}
        <ConfirmButton
          label="Delete"
          question="This entry is deleted, and past days are analysed without it."
          confirmLabel="Delete entry"
          onConfirm={() => void db.contexts.delete(context.id).then(dataChanged)}
        />
      </div>
    </li>
  )
}

const HOURS = [3, 4, 5, 6, 7, 8, 9, 10].map((h) => ({ value: String(h), label: `${h} hours` }))

function SlowAbsorptionForm() {
  const [hours, setHours] = useState('6')
  return (
    <Section title="Slow food absorption">
      <p>
        For example gastroparesis, or medicines that slow the stomach. Meals are then followed for longer, and
        checks that assume normal absorption are turned off. Single slow meals can be marked in the day view.
      </p>
      <Select label="Follow each meal for" value={hours} options={HOURS} onChange={setHours} />
      <div>
        <button
          type="button"
          onClick={() => void addContext({ kind: 'slowAbsorption', windowHours: Number(hours), startDay: today(), endDay: null })}
        >
          Turn on
        </button>
      </div>
    </Section>
  )
}

const DIABETES_TYPES: readonly { readonly value: DiabetesType; readonly label: string }[] = [
  { value: 'type1', label: 'Type 1' },
  { value: 'type2', label: 'Type 2' },
  { value: 'gestational', label: 'Gestational' },
]
const PREGNANCY_DAYS = 280

function PregnancyForm() {
  const [diabetesType, setDiabetesType] = useState<DiabetesType>('type1')
  const [due, setDue] = useState('')
  const [chosenStart, setChosenStart] = useState<DayNumber | null>(null)
  const [isConfirmed, setIsConfirmed] = useState(false)
  const day = dayFromIso(due)
  const isValid = Number.isFinite(day) && day > today() - 21 && day <= today() + PREGNANCY_DAYS
  const startDay = chosenStart ?? (isValid ? Math.min(today(), day - PREGNANCY_DAYS) : today())
  const start = (): void => {
    void addContext({
      kind: 'pregnancy', diabetesType,
      dueDay: isValid ? day : null,
      startDay,
      endDay: null,
    })
  }
  return (
    <Section title="Pregnancy">
      <p>Uses pregnancy targets, shorter periods, and an extra check for falling insulin needs.</p>
      <Select label="Type of diabetes" value={diabetesType} options={DIABETES_TYPES} onChange={setDiabetesType} />
      <Field label="Due date" hint="Optional. Used to show the week, and to apply pregnancy targets from the start.">
        {(ids) => <input {...ids} type="date" min={dayToIso(today() - 21)} max={dayToIso(today() + PREGNANCY_DAYS)} value={due} onChange={(e) => setDue(e.target.value)} />}
      </Field>
      <DateField
        label="Use pregnancy targets from" hint="Days before this keep your other targets."
        value={startDay} min={today() - PREGNANCY_DAYS - 21} onChange={setChosenStart}
      />
      <Checkbox checked={isConfirmed} onChange={setIsConfirmed}>
        My pregnancy care team knows that I use AAPS. I understand that this app does not monitor me, and
        that no message does not mean that all is well.
      </Checkbox>
      <div><button type="button" disabled={!isConfirmed || (due !== '' && !isValid)} onClick={start}>Turn on</button></div>
    </Section>
  )
}
