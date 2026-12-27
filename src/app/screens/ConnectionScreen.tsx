import { useState } from 'react'
import { addConnection, DEFAULT_IMPORT_DAYS, editConnection, isSameSite, type ConnectionDraft, type OldData } from '../../data/connections'
import { getConnector } from '../../data/connectors/registry'
import type { TestReport } from '../../data/connectors/types'
import type { Connection } from '../../data/db'
import { normalizeUrl } from '../../data/nightscout/client'
import { isRelayed } from '../../data/nightscout/relay'
import { readToken } from '../../data/secrets'
import { summarizeConnection } from '../../data/store'
import { removeConnection } from '../../data/sync'
import { ConfirmButton } from '../components/ConfirmButton'
import { CorsHelp, TestResult } from '../components/ConnectionTest'
import { Checkbox, Field, Notice, Screen, Section, Select } from '../components/ui'
import { dataChanged } from '../state/analysis'
import { db, useConnections } from '../state/database'
import { navigate } from '../state/router'
import { syncNow, useSyncStatus } from '../state/sync'
import { statusText } from '../text/connections'

interface ConnectionScreenProps {
  /** Null for a new connection. */
  readonly id: string | null
}

export function ConnectionScreen({ id }: ConnectionScreenProps) {
  const connections = useConnections()
  if (connections === undefined) return null
  if (id === null) {
    return <Screen title="Connect Nightscout"><NightscoutForm connection={null} /></Screen>
  }
  const connection = connections.find((c) => c.id === id)
  if (connection === undefined) {
    return <Screen title="Connection not found"><p><a href="#/connections">Back to Connections</a></p></Screen>
  }
  return <ExistingConnection connection={connection} />
}

function ExistingConnection({ connection }: { readonly connection: Connection }) {
  const { needsToken, progress } = useSyncStatus()
  const isSyncing = progress[connection.id] !== undefined
  const canSync = connection.connectorId !== 'file' && !connection.isDraft
  const togglePause = async (): Promise<void> => {
    await db.connections.update(connection.id, { isPaused: !connection.isPaused })
    // A paused connection comes last when the main source is chosen.
    dataChanged()
    if (connection.isPaused) void syncNow({ ...connection, isPaused: false })
  }
  const remove = async (keepData: boolean): Promise<void> => {
    await removeConnection(db, connection.id, keepData)
    dataChanged()
    navigate('connections')
  }
  return (
    <Screen title={connection.name} intro={statusText(connection, Date.now())}>
      {needsToken.includes(connection.id) && (
        <Notice kind="note"><p>The access token is not stored in this browser. Enter it again below.</p></Notice>
      )}
      {connection.skipped > 0 && (
        <p className="small muted">{connection.skipped} records could not be read and were left out.</p>
      )}
      {canSync && (
        <div className="row">
          {!connection.isPaused && (
            <button type="button" disabled={isSyncing} onClick={() => void syncNow(connection)}>
              {isSyncing ? 'Syncing…' : 'Sync now'}
            </button>
          )}
          {(!connection.isPaused || connection.connectorId === 'demo' || connection.url !== '') && (
            <button type="button" onClick={() => void togglePause()}>{connection.isPaused ? 'Resume' : 'Pause'}</button>
          )}
        </div>
      )}
      {connection.connectorId === 'nightscout' && <NightscoutForm connection={connection} />}
      {connection.connectorId === 'file' && <p><a href="#/connections/file">Import another file</a></p>}
      <Section title="Name"><RenameForm connection={connection} /></Section>
      <Section title="Remove">
        {connection.connectorId === 'nightscout' && (
          <div className="stack">
            <p>You can remove the address and token and keep the data that has been imported.</p>
            <ConfirmButton
              label="Remove access, keep data"
              question="The address and access token are deleted from this browser. The data stays, but is no longer updated."
              confirmLabel="Remove access"
              onConfirm={() => void remove(true)}
            />
          </div>
        )}
        <ConfirmButton
          label="Remove connection and its data"
          question={`All data from ${connection.name} is deleted from this browser. The source itself is not changed.`}
          confirmLabel="Delete"
          onConfirm={() => void remove(false)}
        />
      </Section>
    </Screen>
  )
}

const MAX_NAME = 60

/** A name says nothing about the source, so it can be changed without a new test. */
function RenameForm({ connection }: { readonly connection: Connection }) {
  const [name, setName] = useState(connection.name)
  const trimmed = name.trim()
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void db.connections.update(connection.id, { name: trimmed }) }}>
      <Field label="Name of this connection">
        {(ids) => <input {...ids} type="text" maxLength={MAX_NAME} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      <div><button type="submit" disabled={trimmed === '' || trimmed === connection.name}>Save name</button></div>
    </form>
  )
}

const IMPORT_OPTIONS = [30, 90, 180, 365].map((days) => ({ value: String(days), label: `${days} days` }))

interface SaveButtonsProps {
  readonly passed: boolean
  /** The connection holds data that came from another address. */
  readonly hasOldData: boolean
  /** Saving deletes the saved token, which cannot be read back. */
  readonly removesToken: boolean
  readonly isBusy: boolean
  readonly onSave: (oldData: OldData) => void
}

function SaveButtons({ passed, hasOldData, removesToken, isBusy, onSave }: SaveButtonsProps) {
  if (!passed && removesToken) {
    return <p>Nothing has been changed. The saved token is only removed when the test passes without it.</p>
  }
  if (!hasOldData) {
    return (
      <div className="row">
        <button type="button" className={passed ? 'primary' : undefined} disabled={isBusy} onClick={() => onSave('keep')}>
          {passed ? 'Save and sync' : 'Save without syncing'}
        </button>
      </div>
    )
  }
  if (!passed) {
    return (
      <p>
        Nothing has been changed. This connection holds data from another address, so the new address
        can only be saved when the test passes.
      </p>
    )
  }
  return (
    <Notice kind="note">
      <p>
        <strong>Is this the same site?</strong> The data in this connection came from another address.
        Keep it only if your site has moved. With two different sites, their insulin and carbs would
        be added together.
      </p>
      <div className="row">
        <button type="button" disabled={isBusy} onClick={() => onSave('keep')}>My site has moved, keep the data</button>
        <button type="button" disabled={isBusy} onClick={() => onSave('delete')}>Another site, delete the old data</button>
      </div>
    </Notice>
  )
}

interface NightscoutFormProps {
  readonly connection: Connection | null
}

function NightscoutForm({ connection }: NightscoutFormProps) {
  const [name, setName] = useState('Nightscout')
  const [url, setUrl] = useState(connection?.url ?? '')
  const [token, setToken] = useState('')
  const [removesToken, setRemovesToken] = useState(false)
  const [savesToken, setSavesToken] = useState(connection?.savesToken ?? true)
  const [importDays, setImportDays] = useState(String(connection?.importDays ?? DEFAULT_IMPORT_DAYS))
  const [isBusy, setIsBusy] = useState(false)
  const [report, setReport] = useState<TestReport | null>(null)
  const [hasOldData, setHasOldData] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** A test says nothing about values that were changed after it. */
  const change = <T,>(set: (value: T) => void) => (value: T): void => {
    set(value)
    setReport(null)
    setError(null)
  }

  /** The saved token is only ever sent to the site it was entered for. */
  const hasToken = connection !== null && connection.usesToken !== false && isSameSite(url, connection.url)
  const keepsToken = hasToken && !removesToken

  const draft = (isDraft: boolean): ConnectionDraft => ({
    connectorId: 'nightscout',
    name: connection?.name ?? (name.trim() || 'Nightscout'),
    url, token, savesToken, isDraft,
    removesToken: hasToken && removesToken,
    importDays: Number(importDays),
  })

  const save = async (isDraft: boolean, oldData: OldData): Promise<void> => {
    const now = Date.now()
    let saved = connection
    if (connection === null) saved = await addConnection(db, draft(isDraft), now)
    else await editConnection(db, connection, draft(isDraft), oldData)
    dataChanged()
    navigate('connections')
    const current = saved === null ? undefined : await db.connections.get(saved.id)
    if (!isDraft && current !== undefined) void syncNow(current)
  }

  /** One thing at a time, and a failure is always shown. */
  const attempt = async (action: () => Promise<void>): Promise<void> => {
    setError(null)
    setIsBusy(true)
    try {
      await action()
    } catch {
      setError('The connection could not be tested or saved. Try again.')
    } finally {
      setIsBusy(false)
    }
  }

  const runTest = async (): Promise<void> => {
    setReport(null)
    if (normalizeUrl(url) === null) {
      setError('Enter the full address of your site. It must start with https://.')
      return
    }
    const used = token.trim() === '' && keepsToken ? await readToken(db, connection.id) : token.trim()
    if (used === null) {
      setError('Enter an access token.')
      return
    }
    const result = await getConnector('nightscout').test({ url: normalizeUrl(url) ?? '', token: used }, Date.now())
    const isMoved = connection !== null && normalizeUrl(url) !== connection.url
    setHasOldData(isMoved && (await summarizeConnection(db, connection.id)).records > 0)
    setReport(result)
  }

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void attempt(runTest) }}>
      <Field label="Address of your Nightscout site" hint="For example https://my-site.example.com, or a link someone has shared with you">
        {(ids) => <input {...ids} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" disabled={isBusy} value={url} onChange={(e) => change(setUrl)(e.target.value)} />}
      </Field>
      {isRelayed(normalizeUrl(url) ?? '') && (
        <Notice kind="info">
          <p>
            T1Pal does not let this app read its sites directly, so the data passes through the server
            that hosts this app, and so does your token if you enter one. Nothing is stored there.
          </p>
        </Notice>
      )}
      <Field
        label="Access token"
        hint={connection === null || connection.usesToken === false
          ? 'Leave empty for a shared link that opens without one, such as a T1Pal guest link. Otherwise, open Admin Tools in Nightscout and add a subject with the role “readable”. Copy its access token. Never enter your API_SECRET here, because it gives full control.'
          : 'Leave empty to keep the one you have. Another site needs its own token, unless it opens without one.'}
      >
        {(ids) => <input {...ids} type="password" autoComplete="off" disabled={isBusy || (hasToken && removesToken)} value={token} onChange={(e) => change(setToken)(e.target.value)} />}
      </Field>
      {hasToken && (
        <Checkbox checked={removesToken} onChange={(isChecked) => { change(setRemovesToken)(isChecked); setToken('') }}>
          Remove the saved token. This site opens without one, such as a T1Pal guest link.
        </Checkbox>
      )}
      <Checkbox checked={savesToken} onChange={setSavesToken}>
        Remember the token in this browser. It is encrypted, but anyone who can use your unlocked phone
        can open this app. If you turn this off, you enter it each time the app starts.
      </Checkbox>
      <Select label="History to import" value={importDays} options={IMPORT_OPTIONS} onChange={setImportDays} />
      {connection === null && (
        <Field label="Name of this connection">
          {(ids) => <input {...ids} type="text" maxLength={MAX_NAME} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
      )}
      <div><button type="submit" className="primary" disabled={isBusy}>{isBusy ? 'Testing…' : 'Test the connection'}</button></div>
      {error !== null && <Notice kind="alert" live><p>{error}</p></Notice>}
      {report !== null && (
        <>
          <TestResult report={report} />
          <SaveButtons
            passed={report.passed}
            hasOldData={hasOldData}
            removesToken={hasToken && removesToken}
            isBusy={isBusy}
            onSave={(oldData) => void attempt(() => save(!report.passed, oldData))}
          />
        </>
      )}
      <CorsHelp isOpen={report?.checks.some((c) => c.id === 'reachable' && c.result === 'failed') ?? false} />
    </form>
  )
}
