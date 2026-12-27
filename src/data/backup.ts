import { z } from 'zod'
import { TARGET_LIMITS } from '../analysis/targets'
import { DEMO_CONNECTION_ID } from './connections'
import { readPreferences, updatePreferences, type AppDatabase, type Connection } from './db'
import { normalizeUrl } from './nightscout/client'
import { readToken, saveToken } from './secrets'

/**
 * Backs up what exists only in this browser. Glucose and treatments are left out, because they can
 * be imported again from their source.
 */

const FORMAT = 'aps-analyzer-backup'
/** The number OWASP recommends for PBKDF2 with SHA-256. */
const ITERATIONS = 600_000
/** An upper limit, so that a prepared file cannot freeze the app. */
const MAX_ITERATIONS = 5_000_000
export const MIN_PASSWORD_LENGTH = 10

const day = z.number().int().min(-100_000).max(100_000)
const minuteOfDay = z.number().int().min(0).max(1439)
const id = z.string().min(1).max(200)
const goal = z.number().min(0).max(100).nullable()

const targetsSchema = z
  .object({
    kind: z.enum(['general', 'pregnancyType1', 'pregnancyOther', 'highRisk', 'custom']),
    lower: z.number().min(TARGET_LIMITS.lower[0]).max(TARGET_LIMITS.lower[1]),
    upper: z.number().min(TARGET_LIMITS.upper[0]).max(TARGET_LIMITS.upper[1]),
    veryHigh: z.number().min(TARGET_LIMITS.veryHigh[0]).max(TARGET_LIMITS.veryHigh[1]).nullable(),
    goals: z.object({ inRange: goal, below: goal, veryLow: goal, above: goal, veryHigh: goal }),
  })
  .refine((t) => t.lower < t.upper)

const contextBase = { id, startDay: day, endDay: day.nullable() }
const contextSchema = z.discriminatedUnion('kind', [
  z.object({
    ...contextBase,
    kind: z.literal('pregnancy'),
    diabetesType: z.enum(['type1', 'type2', 'gestational']),
    dueDay: day.nullable(),
  }),
  z.object({ ...contextBase, kind: z.literal('afterBirth') }),
  z.object({
    ...contextBase,
    kind: z.literal('slowAbsorption'),
    windowHours: z.number().min(3).max(10),
  }),
  z.object({ ...contextBase, kind: z.literal('illness') }),
])

const connectionSchema = z.object({
  id,
  connectorId: z.enum(['nightscout', 'file', 'demo']),
  name: z.string().max(200),
  url: z.string().max(2000),
  importDays: z.number().int().min(1).max(3650),
  isPaused: z.boolean(),
  isDraft: z.boolean(),
  savesToken: z.boolean(),
  usesToken: z.boolean().optional(),
  createdAt: z.number(),
  token: z.string().max(500).nullable(),
})

const preferencesSchema = z
  .object({
    unit: z.enum(['mmol', 'mgdl']),
    absorptionHours: z.number().min(3).max(10),
    timeZone: z.enum(['records', 'device']),
    mainSource: z.partialRecord(z.enum(['glucose', 'insulin', 'carbs', 'profiles', 'loop']), id),
    theme: z.enum(['system', 'light', 'dark']),
    mealStarts: z.object({
      breakfast: minuteOfDay,
      lunch: minuteOfDay,
      dinner: minuteOfDay,
      night: minuteOfDay,
    }),
    blockStarts: z.object({
      night: minuteOfDay,
      morning: minuteOfDay,
      afternoon: minuteOfDay,
      evening: minuteOfDay,
    }),
  })
  .partial()

const contentSchema = z.object({
  connections: z.array(connectionSchema).max(100),
  targets: z.array(
    z.object({ id, startDay: day, endDay: day.nullable(), targets: targetsSchema }),
  ),
  contexts: z.array(contextSchema),
  tags: z.array(
    z.object({
      id,
      kind: z.enum(['slowMeal', 'nausea', 'exercise', 'poorSleep', 'ignoreLow']),
      time: z.number(),
    }),
  ),
  dismissals: z.array(
    z.object({
      key: id,
      dismissedAt: z.number(),
      impactMinutes: z.number(),
      lowest: z.number().nullable().optional(),
      safetyNotes: z.array(z.string().max(40)).max(10).optional(),
      alsoHigh: z.boolean().optional(),
      notUseful: z.boolean(),
    }),
  ),
  preferences: preferencesSchema,
})

type BackupContent = z.infer<typeof contentSchema>

const fileSchema = z.object({
  format: z.literal(FORMAT),
  version: z.literal(1),
  iterations: z.number().int().min(1).max(MAX_ITERATIONS),
  salt: z.string(),
  iv: z.string(),
  data: z.string(),
})

function toBase64(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text)
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}

async function passwordKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function collect(db: AppDatabase, includeTokens: boolean): Promise<BackupContent> {
  const connections = await db.connections.toArray()
  const withTokens = await Promise.all(
    connections.map(async (c) => ({
      ...c,
      token: includeTokens ? await readToken(db, c.id) : null,
    })),
  )
  // Parsing drops fields that describe the state of this browser, such as the last sync.
  return contentSchema.parse({
    connections: withTokens,
    targets: await db.targets.toArray(),
    contexts: await db.contexts.toArray(),
    tags: await db.tags.toArray(),
    dismissals: await db.dismissals.toArray(),
    preferences: await readPreferences(db),
  })
}

export interface BackupOptions {
  readonly password: string
  readonly includeTokens: boolean
  readonly now: number
}

export async function createBackup(db: AppDatabase, options: BackupOptions): Promise<string> {
  const content = await collect(db, options.includeTokens)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await passwordKey(options.password, salt, ITERATIONS)
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(content)),
  )
  await updatePreferences(db, { lastBackup: options.now })
  return JSON.stringify({
    format: FORMAT,
    version: 1,
    iterations: ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
    data: toBase64(new Uint8Array(data)),
  })
}

export type RestoreResult =
  | { readonly kind: 'restored'; readonly missingTokens: number }
  | { readonly kind: 'notABackup' }
  | { readonly kind: 'wrongPassword' }

async function decrypt(
  file: z.infer<typeof fileSchema>,
  password: string,
): Promise<BackupContent | null> {
  try {
    const key = await passwordKey(password, fromBase64(file.salt), file.iterations)
    const data = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(file.iv) },
      key,
      fromBase64(file.data),
    )
    return contentSchema.parse(JSON.parse(new TextDecoder().decode(data)))
  } catch {
    // A wrong password and a damaged file cannot be told apart.
    return null
  }
}

function toConnection(saved: BackupContent['connections'][number]): Connection {
  const isWebSource = saved.connectorId === 'nightscout'
  return {
    id: saved.id,
    connectorId: saved.connectorId,
    name: saved.name,
    url: saved.url,
    importDays: saved.importDays,
    isPaused: saved.isPaused,
    isDraft: saved.isDraft || (isWebSource && normalizeUrl(saved.url) === null),
    savesToken: saved.savesToken,
    usesToken: saved.usesToken,
    createdAt: saved.createdAt,
    lastSuccess: null,
    lastFailure: null,
    skipped: 0,
  }
}

/** Replaces the local information with that of the backup. Imported data is not touched. */
export async function restoreBackup(
  db: AppDatabase,
  text: string,
  password: string,
): Promise<RestoreResult> {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { kind: 'notABackup' }
  }
  const file = fileSchema.safeParse(json)
  if (!file.success) return { kind: 'notABackup' }
  const content = await decrypt(file.data, password)
  if (content === null) return { kind: 'wrongPassword' }

  const known = new Set(await db.connections.toCollection().primaryKeys())
  // Connections that exist keep their own address and token, which can be newer than the backup.
  const hasReal = [...known, ...content.connections.map((c) => c.id)].some((c) => c !== DEMO_CONNECTION_ID)
  // Made-up data never comes back next to real sources.
  const added = content.connections.filter(
    (c) => !known.has(c.id) && (c.id !== DEMO_CONNECTION_ID || !hasReal),
  )
  await db.transaction(
    'rw',
    [db.connections, db.targets, db.contexts, db.tags, db.dismissals, db.preferences],
    async () => {
      await Promise.all([db.targets.clear(), db.contexts.clear(), db.tags.clear(), db.dismissals.clear()])
      await db.connections.bulkPut(added.map(toConnection))
      await db.targets.bulkPut(content.targets)
      await db.contexts.bulkPut(content.contexts)
      await db.tags.bulkPut(content.tags)
      await db.dismissals.bulkPut(content.dismissals)
      await updatePreferences(db, { ...content.preferences, onboarded: true })
    },
  )
  for (const { id: connectionId, token, savesToken } of added) {
    // A token that was not to be remembered is only used until the app is closed.
    if (token !== null && token !== '') await saveToken(db, connectionId, token, savesToken)
  }
  const web = content.connections.filter((c) => c.connectorId === 'nightscout' && c.usesToken !== false)
  const tokens = await Promise.all(web.map((c) => readToken(db, c.id)))
  return { kind: 'restored', missingTokens: tokens.filter((t) => t === null).length }
}
