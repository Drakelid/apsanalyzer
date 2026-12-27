import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { z } from 'zod'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { prepareAnalysis } from './state/analysis'
import './styles.css'
import './controls.css'
import './content.css'
import './charts.css'
import './print.css'

// Without this, zod tries to compile code, which the content security policy blocks.
z.config({ jitless: true })

prepareAnalysis()

const root = document.getElementById('root')
if (root === null) throw new Error('The page has no root element')

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
