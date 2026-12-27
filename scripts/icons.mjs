// Draws the PNG icons from public/icon.svg. Run with `pnpm icons` after changing the drawing.
import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const ICONS = [
  { file: 'icon-192.png', size: 192, scale: 1, background: 'transparent' },
  { file: 'icon-512.png', size: 512, scale: 1, background: 'transparent' },
  // Phones cut maskable icons to a circle, so the drawing keeps clear of the edges.
  { file: 'icon-maskable-512.png', size: 512, scale: 0.8, background: '#1f5fbf' },
  { file: 'apple-touch-icon.png', size: 180, scale: 1, background: '#1f5fbf' },
]

const svg = await readFile(new URL('../public/icon.svg', import.meta.url), 'utf8')
const source = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
const browser = await chromium.launch()
try {
  for (const { file, size, scale, background } of ICONS) {
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    const inner = Math.round(size * scale)
    await page.setContent(
      `<body style="margin:0;height:100vh;display:grid;place-items:center;background:${background}">` +
        `<img src="${source}" width="${inner}" height="${inner}" style="display:block"></body>`,
    )
    await page.locator('img').evaluate((image) => image.decode())
    await page.screenshot({ path: `public/${file}`, omitBackground: true })
    await page.close()
  }
} finally {
  await browser.close()
}
