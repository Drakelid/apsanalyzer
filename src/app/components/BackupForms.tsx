import { useState } from 'react'
import { createBackup, MIN_PASSWORD_LENGTH, restoreBackup } from '../../data/backup'
import { dataChanged } from '../state/analysis'
import { db } from '../state/database'
import { downloadText } from '../state/storage'
import { syncAll } from '../state/sync'
import { Checkbox, Field, Notice } from './ui'

type Message = { readonly kind: 'info' | 'alert'; readonly text: string } | null

export function BackupForm() {
  const [password, setPassword] = useState('')
  const [includeTokens, setIncludeTokens] = useState(false)
  const [isBusy, setIsBusy] = useState(false)
  const [message, setMessage] = useState<Message>(null)

  const save = async (): Promise<void> => {
    if (password.length < MIN_PASSWORD_LENGTH) {
      setMessage({ kind: 'alert', text: `Use at least ${MIN_PASSWORD_LENGTH} characters in the password.` })
      return
    }
    setIsBusy(true)
    try {
      const text = await createBackup(db, { password, includeTokens, now: Date.now() })
      downloadText(text, `aps-analyzer-backup-${new Date().toISOString().slice(0, 10)}.json`)
      setPassword('')
      setMessage({ kind: 'info', text: 'Backup saved. Keep the password, because it cannot be recovered.' })
    } catch {
      setMessage({ kind: 'alert', text: 'The backup could not be made.' })
    } finally {
      setIsBusy(false)
    }
  }

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <p>
        The file holds your connections, targets, health context, tags and settings. Glucose and
        treatments are not included, because they can be imported again. A shared address that works
        without a token is always included, so keep the file and its password safe.
      </p>
      <Field label="Password for the backup" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
        {(ids) => <input {...ids} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
      </Field>
      <Checkbox checked={includeTokens} onChange={setIncludeTokens}>
        Include access tokens. Anyone with the file and its password can then read your Nightscout data.
      </Checkbox>
      <div><button type="submit" disabled={isBusy}>{isBusy ? 'Saving…' : 'Save backup file'}</button></div>
      {message !== null && <Notice kind={message.kind} live><p>{message.text}</p></Notice>}
    </form>
  )
}

interface RestoreFormProps {
  readonly onRestored: () => void
}

/** Larger files cannot be backups made by this app. */
const MAX_BACKUP_BYTES = 20_000_000

export function RestoreForm({ onRestored }: RestoreFormProps) {
  const [file, setFile] = useState<File | null>(null)
  const [password, setPassword] = useState('')
  const [isBusy, setIsBusy] = useState(false)
  const [message, setMessage] = useState<Message>(null)

  const restore = async (): Promise<void> => {
    if (file === null) return
    setIsBusy(true)
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('Too large')
      const result = await restoreBackup(db, await file.text(), password)
      if (result.kind === 'restored') {
        dataChanged()
        void syncAll(true)
        onRestored()
        setMessage({
          kind: 'info',
          text: result.missingTokens === 0
            ? 'Backup restored.'
            : 'Backup restored. Open your connection and enter its access token again.',
        })
      } else {
        setMessage({
          kind: 'alert',
          text: result.kind === 'wrongPassword'
            ? 'The password is wrong, or the file is damaged. Nothing was changed.'
            : 'This is not a backup from this app. Nothing was changed.',
        })
      }
    } catch {
      setMessage({ kind: 'alert', text: 'The file could not be read.' })
    } finally {
      setIsBusy(false)
    }
  }

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void restore() }}>
      <Field label="Backup file" hint="Replaces your targets, health context, tags and settings.">
        {(ids) => <input {...ids} type="file" accept=".json,application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
      </Field>
      <Field label="Password of the backup">
        {(ids) => <input {...ids} type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />}
      </Field>
      <div><button type="submit" disabled={isBusy || file === null || password === ''}>{isBusy ? 'Restoring…' : 'Restore'}</button></div>
      {message !== null && <Notice kind={message.kind} live><p>{message.text}</p></Notice>}
    </form>
  )
}
