import { isInstalled } from '../state/storage'
import { Section } from './ui'

/** Not shown when the app was opened from the home screen. */
export function InstallHint() {
  if (isInstalled()) return null
  return (
    <Section title="Add it to your home screen">
      <p>The app then opens like any other, and the browser is less likely to delete its data.</p>
      <ul>
        <li>
          <strong>iPhone and iPad:</strong> in Safari, touch Share and then Add to Home Screen. Do this before
          you connect a source, because the app on the home screen does not share data with Safari.
        </li>
        <li><strong>Android:</strong> open the browser menu and touch Add to Home screen or Install app.</li>
      </ul>
    </Section>
  )
}
