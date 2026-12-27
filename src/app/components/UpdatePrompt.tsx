import { useEffect, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { HOUR } from '../../analysis/types'
import { Notice } from './ui'

/**
 * Browsers look for a new version when a page loads. An app on the home screen can stay open for
 * weeks without that, so it also looks when it comes back to the front, at most once an hour.
 */
function useUpdateChecks(registration: ServiceWorkerRegistration | undefined): void {
  useEffect(() => {
    if (registration === undefined) return
    let lastCheck = Date.now()
    const check = (): void => {
      if (document.visibilityState !== 'visible' || Date.now() - lastCheck < HOUR) return
      lastCheck = Date.now()
      // Fails without a network, and is then tried again later.
      registration.update().catch(() => undefined)
    }
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [registration])
}

export function UpdatePrompt() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>()
  const { needRefresh: [needRefresh, setNeedRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW: (_address, registered) => setRegistration(registered),
  })
  useUpdateChecks(registration)
  if (!needRefresh) return null
  return (
    <div className="no-print">
      <Notice live>
        <p>A new version of the app is ready.</p>
        <div className="row">
          <button type="button" className="primary" onClick={() => void updateServiceWorker(true)}>Update now</button>
          <button type="button" onClick={() => setNeedRefresh(false)}>Later</button>
        </div>
      </Notice>
    </div>
  )
}
