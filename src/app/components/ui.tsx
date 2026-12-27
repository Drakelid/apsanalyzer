import { useId, type ReactNode } from 'react'

interface ScreenProps {
  readonly title: string
  readonly intro?: ReactNode
  readonly children: ReactNode
}

export function Screen({ title, intro, children }: ScreenProps) {
  return (
    <main>
      <header className="head">
        <h1 tabIndex={-1}>{title}</h1>
        {intro !== undefined && <div className="muted">{intro}</div>}
      </header>
      {children}
    </main>
  )
}

interface SectionProps {
  readonly title: string
  readonly children: ReactNode
}

export function Section({ title, children }: SectionProps) {
  const id = useId()
  return (
    <section className="section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  )
}

interface NoticeProps {
  readonly kind?: 'info' | 'note' | 'alert'
  readonly children: ReactNode
  /** Announced by screen readers when it appears. */
  readonly live?: boolean
}

export function Notice({ kind = 'info', children, live = false }: NoticeProps) {
  return <div className={`notice ${kind}`} role={live ? 'status' : undefined}>{children}</div>
}

interface FieldProps {
  readonly label: string
  readonly hint?: ReactNode
  readonly children: (ids: { readonly id: string; readonly 'aria-describedby': string | undefined }) => ReactNode
}

export function Field({ label, hint, children }: FieldProps) {
  const id = useId()
  const hintId = `${id}-hint`
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint !== undefined && <span id={hintId} className="small muted">{hint}</span>}
      {children({ id, 'aria-describedby': hint === undefined ? undefined : hintId })}
    </div>
  )
}

interface CheckboxProps {
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
  readonly children: ReactNode
}

export function Checkbox({ checked, onChange, children }: CheckboxProps) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  )
}

export interface Option<T> {
  readonly value: T
  readonly label: string
  /** Read aloud instead of a shortened label. */
  readonly spokenLabel?: string
}

interface SegmentsProps<T> {
  readonly label: string
  readonly options: readonly Option<T>[]
  readonly value: T | null
  readonly onChange: (value: T) => void
}

/** A row of buttons where one is active. */
export function Segments<T extends string | number>({ label, options, value, onChange }: SegmentsProps<T>) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-label={o.spokenLabel} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

interface SelectProps<T extends string> {
  readonly label: string
  readonly hint?: ReactNode
  readonly value: T
  readonly options: readonly Option<T>[]
  readonly onChange: (value: T) => void
}

export function Select<T extends string>({ label, hint, value, options, onChange }: SelectProps<T>) {
  return (
    <Field label={label} hint={hint}>
      {(ids) => (
        <select {...ids} value={value} onChange={(e) => onChange(e.target.value as T)}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
    </Field>
  )
}

interface LoadingProps {
  readonly text?: string
}

export function Loading({ text = 'Working out the results…' }: LoadingProps) {
  return <p className="muted" role="status">{text}</p>
}

export function LoadFailed() {
  return (
    <Notice kind="alert" live>
      <p>The analysis could not be finished. Your data has not been changed.</p>
      <div><button type="button" onClick={() => window.location.reload()}>Try again</button></div>
    </Notice>
  )
}

interface NoDataProps {
  readonly children?: ReactNode
}

export function NoData({ children }: NoDataProps) {
  return (
    <Notice>
      <p>{children ?? 'There is no data for this period yet.'}</p>
      <p><a href="#/connections">Go to Connections</a></p>
    </Notice>
  )
}
