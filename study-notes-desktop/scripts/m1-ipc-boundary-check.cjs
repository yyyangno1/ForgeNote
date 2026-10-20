// Adversarial diagnostic: only a fresh synthetic profile and loopback test HTML.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const { pathToFileURL } = require('node:url')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app, server
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const profile = await fs.mkdtemp(path.join(artifacts, 'm1-ipc-boundary-'))
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env })
  const page = await app.firstWindow()
  await page.waitForFunction(() => window.electronAPI?.local)
  const save = await page.evaluate(() => window.electronAPI.local.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-17', title: 'BOUNDARY-SYNTHETIC-ONLY', content: '这里只是隔离合成内容。', summary: '' } }))
  assert.equal(save.ok, true)
  const trusted = await page.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/diary/list' }))
  assert.equal(trusted.ok, true); assert.equal(trusted.data.total, 1)
  const notesPath = path.join(profile, 'personal/notes.json')
  const originalBytes = await fs.readFile(notesPath)
  const trustedUrl = page.url().split('#')[0]
  const cases = []
  const validStamp = await app.evaluate(() => globalThis.__m1TestDocuments.snapshot())
  await app.evaluate(({ BrowserWindow }, filePath) => BrowserWindow.getAllWindows()[0].webContents.session.registerPreloadScript({ type: 'frame', filePath }), path.join(__dirname, 'm1-raw-ipc-preload.cjs'))
  async function rawCalls(targetPage) {
    return targetPage.evaluate(async session => {
      const probe = window.__m1RawIpcProbe
      if (!probe || probe.channels.length !== 24) throw Error('All 24 raw IPC channels must be probed, including restore, not skipped by failed session bootstrap')
      return Promise.all(probe.channels.map(async channel => ({ channel, ...(await probe.invoke(channel, { session, value: {} })) })))
    }, validStamp)
  }
  async function checkDenied(name, target) {
    // Deliberately bypass UI navigation interception to test final IPC authorization.
    await app.evaluate(async ({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url), target)
    await page.waitForLoadState('domcontentloaded')
    const outcomes = await rawCalls(page)
    cases.push({ name, channels: outcomes.map(({ channel, ok }) => ({ channel, allowed: ok })) })
    assert.ok(outcomes.every(reply => reply.ok === false && reply.error === '无法访问本机数据。'), name + ' must fail final origin authorization, not session/schema validation')
  }
  server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><title>Untrusted loopback fixture</title><p>Not a trusted app page</p>') })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  await checkDenied('loopback_same_window', url)
  const foreignFile = path.join(profile, 'foreign.html')
  await fs.writeFile(foreignFile, '<!doctype html><title>Untrusted file fixture</title>Not the app')
  await checkDenied('other_local_file', pathToFileURL(foreignFile).href)
  await checkDenied('app_entry_with_query', trustedUrl + '?unexpected=1')
  await app.evaluate(async ({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url), trustedUrl + '#/settings')
  await page.waitForLoadState('domcontentloaded')
  assert.equal((await page.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/diary/list' }))).ok, true)
  cases.push({ name: 'trusted_hash_route', allowed: true })
  await page.evaluate(url => { location.href = url }, pathToFileURL(foreignFile).href)
  await page.waitForTimeout(150)
  assert.equal(page.url(), trustedUrl + '#/settings')
  cases.push({ name: 'renderer_local_navigation_blocked', blocked: true })
  await page.evaluate(url => window.open(url, '_blank') === null, pathToFileURL(foreignFile).href)
  await page.waitForTimeout(150)
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  cases.push({ name: 'renderer_new_window_blocked', blocked: true })
  // A second privileged-preload window still fails sender identity, even with the entry URL.
  const secondPagePromise = app.waitForEvent('window')
  await app.evaluate(async ({ BrowserWindow }, { entry, preload }) => {
    const foreign = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: { preload, contextIsolation: true, nodeIntegration: false } })
    await foreign.loadURL(entry)
  }, { entry: trustedUrl, preload: path.join(root, 'electron/preload.js') })
  const secondPage = await secondPagePromise
  await secondPage.waitForLoadState('domcontentloaded')
  const secondResult = await secondPage.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/diary/list' }))
  assert.equal(secondResult.ok, false); cases.push({ name: 'other_window_same_entry', allowed: false })
  const secondRaw = await rawCalls(secondPage)
  assert.ok(secondRaw.every(reply => reply.ok === false && reply.error === '无法访问本机数据。'))
  cases.push({ name: 'other_window_raw_channels', channels: secondRaw.map(({ channel, ok }) => ({ channel, allowed: ok })) })
  // Child frames must have no preload bridge under the production webPreferences.
  await page.evaluate(() => {
    window.__m1FrameBlocks = 0
    document.addEventListener('securitypolicyviolation', event => { if (event.effectiveDirective === 'frame-src') window.__m1FrameBlocks++ })
    const frame = document.createElement('iframe'); frame.id = 'test-frame'; frame.srcdoc = '<title>Child</title>'; document.body.append(frame)
  })
  await page.waitForTimeout(200)
  const childFrames = page.frames().filter(frame => frame.parentFrame() === page.mainFrame())
  const cspFrameBlocks = await page.evaluate(() => window.__m1FrameBlocks)
  assert.ok(childFrames.length > 0 || cspFrameBlocks > 0, 'must observe a frame or enforced CSP block, not a vacuous pass')
  for (const frame of childFrames) {
    const childBridge = await frame.evaluate(() => typeof window.electronAPI !== 'undefined').catch(error => {
      if (cspFrameBlocks > 0) return false
      throw error
    })
    assert.equal(childBridge, false)
  }
  cases.push({ name: 'child_frame_no_bridge', bridgeAvailable: false, cspFrameBlocks, observedChildFrames: childFrames.length })
  const finalBytes = await fs.readFile(notesPath)
  assert.deepEqual(finalBytes, originalBytes, 'unauthorized operations must not mutate synthetic notes')
  const before = JSON.parse(finalBytes.toString('utf8'))
  assert.equal(before.diaries.length, 1); assert.equal(before.diaries[0].title, 'BOUNDARY-SYNTHETIC-ONLY')
  const hidden = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused()))
  assert.equal(hidden, true)
  const report = { testedAt: new Date().toISOString(), scope: 'Hidden fresh synthetic profile; raw test-only preload sends all 24 channels with a valid synthetic document stamp to exercise final origin authorization; no real notes, keys or remote network', profile, hidden, trustedAllowed: trusted.ok, foreignOriginAllowed: false, syntheticRowsReturned: 0, cases, sourceHashes: Object.fromEntries(await Promise.all(['electron/main.js', 'electron/preload.js', 'electron/document-session.js', 'electron/restore-flow.js', 'electron/restore-audit.js', 'electron/data-coordinator.js', 'electron/generation-store.js', 'electron/raw-preservation.js', 'electron/restore-input.js', 'electron/restore-running.js', 'electron/restore-controller.js', 'electron/restore-process.js', 'electron/restore-host.js', 'electron/restore-worker.js', 'electron/restore-candidate.js', 'electron/local-store.js', 'electron/learning.js', 'electron/learning-policy.js', 'electron/learning-guards.js', 'electron/atomic-file.js', 'electron/navigation-policy.js', 'scripts/electron-test-entry.cjs', 'scripts/m1-ipc-boundary-check.cjs', 'scripts/m1-raw-ipc-preload.cjs'].map(async file => [file, crypto.createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex')]))), passed: true }
  report.sourceHashes['electron/restore-history.js'] = crypto.createHash('sha256').update(await fs.readFile(path.join(root, 'electron/restore-history.js'))).digest('hex')
  await fs.writeFile(path.join(profile, 'report.json'), JSON.stringify(report, null, 2))
  await fs.writeFile(path.join(artifacts, 'm1-ipc-boundary.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => {
  if (app) { await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {}); await app.close().catch(() => {}) }
  if (server) { server.closeAllConnections(); server.close() }
})
