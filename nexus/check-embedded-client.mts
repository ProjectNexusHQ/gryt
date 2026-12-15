import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { RequestListener } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { extname, relative, resolve, sep } from 'node:path'

const [clientSource, distPath, executablePath] = process.argv.slice(2)
const dist = resolve(distPath)
const { chromium } = createRequire(resolve(clientSource, 'package.json'))('playwright')
const mime = new Map([
  ['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'],
  ['.json', 'application/json'], ['.wasm', 'application/wasm'], ['.svg', 'image/svg+xml'],
  ['.woff2', 'font/woff2'],
])

declare global {
  interface Window {
    setPartyAppearance(mode: 'dark' | 'light', base: string, accent: string): void
  }
}

async function serve(handler: RequestListener) {
  const server = createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(undefined))
  })
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

const client = await serve(async (request, response) => {
  try {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    const file = resolve(dist, `.${pathname === '/' ? '/index.html' : pathname}`)
    const child = relative(dist, file)
    if (child === '..' || child.startsWith(`..${sep}`)) throw new Error('Outside preview')
    const contents = await readFile(file)
    response.writeHead(200, { 'Content-Type': mime.get(extname(file)) ?? 'application/octet-stream' })
    response.end(contents)
  } catch {
    response.writeHead(404).end()
  }
})
const host = await serve((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><html lang="en"><body>
    <iframe id="party" title="Party Chat" src="${client.origin}/?embed=nexus-os"
      sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" style="width:100%;height:80vh"></iframe>
    <script>
      const frame = document.getElementById('party');
      const origin = ${JSON.stringify(client.origin)};
      window.setPartyAppearance = (mode, base, accent) => frame.contentWindow.postMessage({
        type: 'nexus-os:party-chat:theme', mode, colors: {base, accent}
      }, origin);
      window.addEventListener('message', event => {
        if (event.origin === origin && event.source === frame.contentWindow && event.data === 'nexus-os:party-chat:ready') {
          document.documentElement.dataset.partyReady = 'true';
          window.setPartyAppearance('dark', '#0f1217', '#4a84fe');
        }
      });
      frame.addEventListener('load', () => frame.contentWindow.postMessage('nexus-os:party-chat:ping', origin));
    </script></body></html>`)
})

let browser
try {
  browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  const page = await browser.newPage({ viewport: { width: 1024, height: 720 } })
  const errors: string[] = []
  page.on('pageerror', (error: Error) => errors.push(error.message))
  const allowed = new Set([host.origin, client.origin])
  type BrowserRoute = { request(): { url(): string }; continue(): Promise<void>; abort(): Promise<void> }
  await page.route('**/*', (route: BrowserRoute) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort())
  await page.goto(host.origin, { waitUntil: 'commit' })
  await page.locator('html[data-party-ready="true"]').waitFor({ timeout: 45_000 })
  const embedded = page.frameLocator('#party')
  await embedded.locator('html[data-nos-party-chat].dark').waitFor()
  const accent = () => embedded.locator('html').evaluate((node: HTMLElement) => getComputedStyle(node).getPropertyValue('--color-gryt-accent').trim())
  assert.equal(await accent(), '#4a84fe')
  assert.equal(await embedded.getByText('Gryt Cloud', { exact: true }).count(), 0)
  await page.evaluate(() => window.setPartyAppearance('light', '#fffdf7', '#79561d'))
  await embedded.locator('html[data-nos-party-chat].light').waitFor()
  assert.equal(await accent(), '#79561d')
  assert.deepEqual(errors, [])
  console.log('Embedded Gryt rendered with the Nexus OS dark and light palettes.')
} finally {
  await browser?.close()
  host.server.close()
  client.server.close()
}
