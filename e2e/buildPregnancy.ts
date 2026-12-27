import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')

/** Pregnancy mode is not part of the ordinary build, so its tests need one of their own. */
export default function buildPregnancy(): void {
  const vite = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js')
  execFileSync(process.execPath, [vite, 'build', '--outDir', 'dist-pregnancy'], {
    cwd: ROOT,
    env: { ...process.env, VITE_PREGNANCY_MODE: 'on' },
    stdio: 'pipe',
  })
}
