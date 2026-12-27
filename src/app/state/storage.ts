const USED_KEY = 'aps-analyzer-used'

/** Remembers, outside the database, that the app has been set up. */
export function markUsed(): void {
  try {
    localStorage.setItem(USED_KEY, '1')
  } catch {
    // Storage can be blocked. Then a lost database cannot be recognised, which is not critical.
  }
}

export function wasUsed(): boolean {
  try {
    return localStorage.getItem(USED_KEY) !== null
  } catch {
    return false
  }
}

export function clearUsed(): void {
  try {
    localStorage.removeItem(USED_KEY)
  } catch {
    // Nothing was stored, so there is nothing to remove.
  }
}

/** Whether the app was opened from the home screen instead of in a browser tab. */
export function isInstalled(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches
}

export async function isStoragePersistent(): Promise<boolean> {
  return (await navigator.storage?.persisted?.()) ?? false
}

/** Asks the browser not to delete the data on its own. The browser may refuse. */
export async function requestPersistentStorage(): Promise<boolean> {
  return (await navigator.storage?.persist?.()) ?? false
}

/** Removes the stored copy of the app itself. */
export async function clearCaches(): Promise<void> {
  const registrations = (await navigator.serviceWorker?.getRegistrations?.()) ?? []
  await Promise.all(registrations.map((r) => r.unregister()))
  if (!('caches' in window)) return
  const names = await caches.keys()
  await Promise.all(names.map((name) => caches.delete(name)))
}

export function downloadText(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  // Safari starts the download after the click has been handled.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
