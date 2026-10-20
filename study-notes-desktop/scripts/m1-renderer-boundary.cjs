const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { digest } = require('./m1-fixtures.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app, server, report
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const profile = await fs.mkdtemp(path.join(artifacts, 'm1-renderer-boundary-'))
  report = { testedAt: new Date().toISOString(), profile, scope: 'Hidden real renderer CSP enforcement and loopback main-process transport only; no external network or real data', passed: false, m1Passed: false, hits: [], blockedExternalRequests: [] }
  server = http.createServer(async (req, res) => {
    report.hits.push({ path: req.url, method: req.method })
    for await (const part of req) { /* No private body logging. */ }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }], usage: { total_tokens: 1 } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env })
  await app.context().route('**/*', route => {
    const url = route.request().url()
    if (/^https?:/.test(url) && !url.startsWith(base + '/')) { report.blockedExternalRequests.push(url); return route.abort() }
    return route.continue()
  })
  const page = await app.firstWindow(); page.setDefaultTimeout(10000)
  await page.getByRole('heading', { name: '今天，也有新的收获。' }).waitFor()
  report.policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  assert.match(report.policy, /connect-src 'none'/)
  report.observed = await page.evaluate(async base => {
    const violations = []
    document.addEventListener('securitypolicyviolation', event => violations.push({ directive: event.effectiveDirective, disposition: event.disposition }))
    window.__m1InlineRan = false
    const holder = document.createElement('div'); document.body.append(holder)
    const positive = document.createElement('img'); holder.append(positive)
    const dataImageLoaded = await new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 3000)
      positive.onload = () => { clearTimeout(timer); resolve(positive.naturalWidth === 1) }
      positive.onerror = () => { clearTimeout(timer); resolve(false) }
      positive.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
    })
    const script = document.createElement('script'); script.textContent = 'window.__m1InlineRan=true'; holder.append(script)
    const remote = document.createElement('img'); remote.src = base + '/image'; holder.append(remote)
    const frame = document.createElement('iframe'); frame.src = base + '/frame'; holder.append(frame)
    const object = document.createElement('object'); object.type = 'text/html'; object.data = base + '/object'; holder.append(object)
    const fetchBlocked = await fetch(base + '/fetch').then(() => false, () => true)
    await new Promise(resolve => setTimeout(resolve, 250))
    const observed = { dataImageLoaded, inlineRan: window.__m1InlineRan, fetchBlocked, violations }
    holder.remove(); return observed
  }, base)
  assert.equal(report.observed.dataImageLoaded, true)
  assert.equal(report.observed.inlineRan, false); assert.equal(report.observed.fetchBlocked, true)
  for (const directive of ['img-src', 'frame-src', 'object-src', 'connect-src']) assert.ok(report.observed.violations.some(event => event.directive === directive && event.disposition === 'enforce'), directive + ' must be enforced')
  assert.ok(report.observed.violations.some(event => event.directive.startsWith('script-src') && event.disposition === 'enforce'))
  assert.deepEqual(report.hits, [], 'No renderer request may reach even the loopback fixture')
  const config = await page.evaluate(config => window.electronAPI.learning.saveConfig(config), { baseUrl: base + '/v1', model: 'synthetic-local', apiKey: '', maxTokens: 1024, temperature: 0.2, timeoutMs: 15000 })
  assert.equal(config.ok, true)
  const connection = await page.evaluate(() => window.electronAPI.learning.testConnection())
  assert.equal(connection.ok, true, connection.error)
  assert.deepEqual(report.hits, [{ path: '/v1/chat/completions', method: 'POST' }])
  assert.deepEqual(report.blockedExternalRequests, [])
  report.mainProcessTransportPreserved = true
  report.sourceHashes = Object.fromEntries(await Promise.all(['dist/index.html', 'build/personal-csp.cjs', 'vite.config.mjs', 'electron/main.js', 'package-lock.json'].map(async file => [file, digest(await fs.readFile(path.join(root, file), 'utf8'))])))
  report.passed = true
}
main().catch(error => { if (report) report.error = error.message; console.error(error); process.exitCode = 1 }).finally(async () => {
  if (report) { const reportPath = path.join(report.profile, 'report.json'); await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, ...report }, null, 2)) }
  if (app) { await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {}); await app.close().catch(() => {}) }
  if (server) { server.closeAllConnections(); server.close() }
})
