import { useEffect, useMemo, useSyncExternalStore } from 'react'

function subscribe(listener: () => void): () => void {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return ''
  }
}

/** The parts of the address after '#/'. */
export function useRoute(): readonly string[] {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash)
  return useMemo(() => hash.replace(/^#\/?/, '').split('/').map(safeDecode), [hash])
}

export function pathTo(...parts: readonly string[]): string {
  return `#/${parts.map(encodeURIComponent).join('/')}`
}

export function navigate(...parts: readonly string[]): void {
  window.location.hash = pathTo(...parts)
}

/** Screens with a control that changes the address. Focus must stay on that control. */
const CHANGES_IN_PLACE = ['reports', 'day']

/** Moves focus and scroll to the new screen, as a full page load would. */
export function useScreenFocus(route: readonly string[]): void {
  const [name = ''] = route
  const screen = CHANGES_IN_PLACE.includes(name) ? name : route.join('/')
  useEffect(() => {
    window.scrollTo(0, 0)
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
  }, [screen])
}
