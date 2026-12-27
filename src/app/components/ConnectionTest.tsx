import type { TestReport } from '../../data/connectors/types'
import { CHECK_ADVICE, CHECK_NAMES, checkDetail, RESULT_NAMES } from '../text/connections'
import { Notice } from './ui'

const MARKS = { ok: '✓', warning: '!', failed: '✕' } as const

export function TestResult({ report }: { readonly report: TestReport }) {
  const now = Date.now()
  const isClean = report.checks.every((c) => c.result === 'ok')
  return (
    <Notice kind={isClean ? 'info' : report.passed ? 'note' : 'alert'} live>
      <h2>{isClean ? 'The connection works' : report.passed ? 'The connection works, with notes' : 'The connection does not work yet'}</h2>
      <ul className="items">
        {report.checks.map((check) => {
          const detail = checkDetail(check, now)
          return (
            <li key={check.id}>
              <span aria-hidden="true">{MARKS[check.result]}</span>{' '}
              <strong>{CHECK_NAMES[check.id]}</strong>: {RESULT_NAMES[check.result]}{detail !== null && `, ${detail}`}
              {check.result !== 'ok' && <p className="small">{CHECK_ADVICE[check.id]}</p>}
            </li>
          )
        })}
      </ul>
    </Notice>
  )
}

/** The browser hides why a request was blocked, so the user gets the steps for each likely cause. */
export function CorsHelp({ isOpen }: { readonly isOpen: boolean }) {
  return (
    <details open={isOpen}>
      <summary>If the site cannot be reached</summary>
      <div className="stack">
        <ol>
          <li>Open the address in a new tab. If that fails, the address is wrong or the site is down.</li>
          <li>
            If the site opens, it probably does not allow this app to read it. Whoever runs your Nightscout
            site can allow it with these two settings, followed by a restart:
          </li>
        </ol>
        <div className="table-wrap">
          <table>
            <tbody>
              <tr><th scope="row">ENABLE</th><td>Add the word <code>cors</code> to the words already there</td></tr>
              <tr><th scope="row">CORS_ALLOW_ORIGIN</th><td><code>{window.location.origin}</code></td></tr>
            </tbody>
          </table>
        </div>
        <p className="small muted">
          If your site is hosted by a service that does not offer these settings, ask the service, or import a file instead.
        </p>
        <p className="small muted">
          A T1Pal site needs no settings, but only works when this app is hosted with its own Docker
          image, which passes the requests on.
        </p>
      </div>
    </details>
  )
}
