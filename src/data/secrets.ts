import type { AppDatabase } from './db'

/**
 * Tokens are encrypted with a key that the browser will not export. This protects a copied database
 * file. It does not protect against someone using the unlocked phone, or malicious code in the page.
 */

const ALGORITHM = { name: 'AES-GCM', length: 256 } as const
const IV_BYTES = 12

/** Tokens the user chose not to save. They are gone when the app is closed. */
const sessionTokens = new Map<string, string>()

async function mainKey(db: AppDatabase): Promise<CryptoKey> {
  const existing = await db.keys.get('main')
  if (existing !== undefined) return existing.key
  const key = await crypto.subtle.generateKey(ALGORITHM, false, ['encrypt', 'decrypt'])
  // Another tab may have created one in the meantime. The first one wins.
  return db.transaction('rw', db.keys, async () => {
    const other = await db.keys.get('main')
    if (other !== undefined) return other.key
    await db.keys.put({ id: 'main', key })
    return key
  })
}

export async function saveToken(
  db: AppDatabase,
  connectionId: string,
  token: string,
  persist: boolean,
): Promise<void> {
  if (!persist) {
    sessionTokens.set(connectionId, token)
    await db.secrets.delete(connectionId)
    return
  }
  const key = await mainKey(db)
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const data = await crypto.subtle.encrypt(
    { name: ALGORITHM.name, iv },
    key,
    new TextEncoder().encode(token),
  )
  await db.secrets.put({ id: connectionId, iv, data })
  sessionTokens.delete(connectionId)
}

/** Null when no token is stored, or when it can no longer be read. */
export async function readToken(db: AppDatabase, connectionId: string): Promise<string | null> {
  const session = sessionTokens.get(connectionId)
  if (session !== undefined) return session
  const row = await db.secrets.get(connectionId)
  if (row === undefined) return null
  try {
    const key = await mainKey(db)
    const data = await crypto.subtle.decrypt({ name: ALGORITHM.name, iv: row.iv }, key, row.data)
    return new TextDecoder().decode(data)
  } catch {
    // The key is gone or the data is damaged. The user is asked for the token again.
    return null
  }
}

export async function deleteToken(db: AppDatabase, connectionId: string): Promise<void> {
  sessionTokens.delete(connectionId)
  await db.secrets.delete(connectionId)
}
