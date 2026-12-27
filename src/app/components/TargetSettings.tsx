import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { createTargetLookup, TARGETS, VERY_LOW } from '../../analysis/targets'
import type { StoredTarget } from '../../data/db'
import { dataChanged } from '../state/analysis'
import { db, useFormatter } from '../state/database'
import { ALL_DATES } from '../state/targets'
import { todayHere } from '../state/today'
import { formatShortDay } from '../text/format'
import { TARGET_NAMES, targetRange } from '../text/targets'
import { TargetForm } from './TargetForm'
import { Section } from './ui'

/** What counts as in range, and the goals. Targets can start on a date, so that old results keep theirs. */
export function TargetSettings() {
  const f = useFormatter()
  const [isSaved, setIsSaved] = useState(false)
  const saved = useLiveQuery(() => db.targets.toArray(), [])
  if (saved === undefined) return null
  const sorted = [...saved].sort((a, b) => b.startDay - a.startDay)
  const current = createTargetLookup(saved, [])(todayHere())
  const changed = (): void => {
    dataChanged()
    setIsSaved(true)
  }
  const remove = (target: StoredTarget): void => {
    setIsSaved(false)
    void db.targets.delete(target.id).then(dataChanged)
  }
  return (
    <Section title="Glucose targets">
      <p>
        Choose which glucose values count as in range. The figures, charts and patterns follow your choice.
      </p>
      {sorted.length === 0 ? (
        <p>{TARGET_NAMES.general}, {targetRange(TARGETS.general, f)}</p>
      ) : (
        <ul className="items">
          {sorted.map((t) => {
            const dates = t.startDay === ALL_DATES ? 'for all dates' : `from ${formatShortDay(t.startDay)}`
            return (
              <li key={t.id} className="row">
                <span>{TARGET_NAMES[t.targets.kind]}, {targetRange(t.targets, f)}, {dates}</span>
                <button type="button" className="plain" onClick={() => remove(t)}>
                  Remove<span className="visually-hidden"> targets {dates}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {/* Limits typed in one unit mean something else in the other. */}
      <TargetForm
        key={f.unit}
        current={current}
        dated={saved.filter((t) => t.startDay !== ALL_DATES).length}
        f={f}
        onEdit={() => setIsSaved(false)}
        onSaved={changed}
      />
      <p role="status">{isSaved && 'Targets saved.'}</p>
      <p className="small muted">
        Below {f.glucose(VERY_LOW)} always counts as very low. The tight range and the Glycemia Risk Index
        keep their fixed limits, so that they can be compared with other reports.
      </p>
    </Section>
  )
}
