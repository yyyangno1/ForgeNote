// Actual ASAR handlers, raw test-only preload, hidden fresh synthetic profile.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const { pathToFileURL, fileURLToPath } = require('node:url')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
let app, server, report, reportPath
async function businessFileState(file, profile) {
  assert.ok(path.isAbsolute(file) && file.startsWith(profile + path.sep))
  try {
    const stat = await fs.lstat(file); assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1); assert.equal(await fs.realpath(file), file)
    return { exists: true, sha256: sha(await fs.readFile(file)) }
  } catch (error) { if (error.code === 'ENOENT') return { exists: false }; throw error }
}
async function close() {
  if (app) {
    await app.evaluate(async ({ app, BrowserWindow }) => { await globalThis.__m1ASARController?.dispose().catch(() => {}); for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
    await app.close().catch(() => {}); app = null
  }
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); server = null }
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true }); const profile = await fs.mkdtemp(path.join(artifacts, 'm1-asar-ipc-')); reportPath = path.join(profile, 'report.json')
  const selected = await loadCandidate(process.argv.slice(2), false), { staticPath, staticBytes, candidate } = selected
  assert.equal(candidate.passed, true); assert.equal(sha(await fs.readFile(candidate.asar.path)), candidate.asar.sha256)
  report = { protocol: 'm1-asar-ipc/1', testedAt: new Date().toISOString(), driverPid: process.pid, scope: 'Hidden dev Electron loads actual ASAR; app.isPackaged=false; excluded raw preload bypasses cached session wrapper to probe all 24 final origin guards; synthetic profile/loopback only, not exe/native/foreground/M1 acceptance', profile, staticPath, staticReportHash: sha(staticBytes), asar: candidate.asar, passed: false, completed: false, m1Passed: false, cases: [], sourceHashAlgorithm: 'sha256-bytes', provenance: selected.provenance, sourceHashes: { ...selected.currentSourceHashes } }
  for (const file of ['scripts/m1-asar-ipc-boundary.cjs', 'scripts/m1-asar-test-entry.cjs', 'scripts/m1-raw-ipc-preload.cjs']) report.sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  for (const [file, expected] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), expected, file)
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  server = http.createServer((request, response) => { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end('<!doctype html><title>Untrusted synthetic loopback</title><p>Not the app</p>') })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const loopback = 'http://127.0.0.1:' + server.address().port + '/'
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile, STUDY_NOTES_ASAR_REPORT: staticPath }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'm1-asar-test-entry.cjs')], env, timeout: 20000 })
  const requests = []
  await app.context().route('**/*', route => {
    const url = route.request().url()
    if (/^https?:/.test(url)) { requests.push(url); return url === loopback ? route.continue() : route.abort() }
    return route.continue()
  })
  const page = await app.firstWindow(); page.setDefaultTimeout(15000); await page.waitForFunction(() => window.electronAPI?.local)
  const saved = await page.evaluate(() => window.electronAPI.local.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-17', title: 'ASAR-BOUNDARY-SYNTHETIC', content: '隔离合成授权检查', summary: '' } }))
  assert.equal(saved.ok, true)
  const trusted = await page.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/diary/list' }))
  assert.equal(trusted.ok, true); assert.equal(trusted.data.total, 1)
  const info = (await page.evaluate(() => window.electronAPI.local.info())).data, learning = (await page.evaluate(() => window.electronAPI.learning.getState())).data
  const paths = [info.dataPath, learning.statePath]
  const before = await Promise.all(paths.map(file => businessFileState(file, profile)))
  assert.equal(before[0].exists, true)
  const trustedUrl = page.url().split('#')[0], stamp = await app.evaluate(() => __m1ASARDocuments.snapshot())
  assert.equal(fileURLToPath(trustedUrl), path.join(candidate.asar.path, 'dist/index.html'))
  const cdp = await app.context().newCDPSession(page), scripts = []
  cdp.on('Debugger.scriptParsed', value => { assert.ok(scripts.length < 2000); scripts.push(value) })
  try {
    await cdp.send('Debugger.enable')
    const matches = scripts.filter(value => {
      try { return (value.url.startsWith('file:') ? fileURLToPath(value.url) : path.normalize(value.url)) === path.join(candidate.asar.path, 'electron/preload.js') } catch { return false }
    })
    assert.ok(matches.length > 0); report.preloadScripts = []
    for (const value of matches) { const source = await cdp.send('Debugger.getScriptSource', { scriptId: value.scriptId }); assert.equal(sha(source.scriptSource), report.sourceHashes['electron/preload.js']); report.preloadScripts.push({ url: value.url, sha256: sha(source.scriptSource) }) }
  } finally { await cdp.detach() }
  await app.evaluate(({ BrowserWindow }, filePath) => BrowserWindow.getAllWindows()[0].webContents.session.registerPreloadScript({ type: 'frame', filePath }), path.join(__dirname, 'm1-raw-ipc-preload.cjs'))
  async function rawCalls(target) {
    return target.evaluate(async session => {
      const probe = window.__m1RawIpcProbe
      if (!probe || probe.channels.length !== 24) throw Error('All 24 raw final-origin channels are required')
      return Promise.all(probe.channels.map(async channel => ({ channel, ...await probe.invoke(channel, { session, value: {} }) })))
    }, stamp)
  }
  function denied(name, outcomes) {
    assert.equal(outcomes.length, 24)
    for (const result of outcomes) { assert.equal(result.ok, false); assert.equal(result.error, '无法访问本机数据。', name + ' must reach the final origin guard'); assert.ok(result.data === undefined || result.data === null) }
    report.cases.push({ name, channels: outcomes.map(value => ({ channel: value.channel, allowed: value.ok, finalOriginDenied: value.error === '无法访问本机数据。', dataAbsent: value.data == null })) })
  }
  async function visitDenied(name, url) {
    // Trusted test driver bypasses UI interception so the last IPC guard is exercised.
    await app.evaluate(async ({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].loadURL(value), url)
    await page.waitForLoadState('domcontentloaded'); denied(name, await rawCalls(page))
  }
  await visitDenied('loopback_same_window', loopback)
  const foreignFile = path.join(profile, 'foreign.html'); await fs.writeFile(foreignFile, '<!doctype html><title>Untrusted synthetic file</title>Not the app')
  await visitDenied('other_local_file', pathToFileURL(foreignFile).href)
  await visitDenied('asar_entry_with_query', trustedUrl + '?unexpected=1')
  await app.evaluate(async ({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].loadURL(value), trustedUrl + '#/settings')
  await page.waitForLoadState('domcontentloaded')
  assert.equal((await page.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/diary/list' }))).ok, true)
  assert.equal((await page.evaluate(() => window.electronAPI.learning.getState())).ok, true)
  report.cases.push({ name: 'trusted_asar_hash_route', allowed: true })
  await page.evaluate(value => { location.href = value }, pathToFileURL(foreignFile).href); await page.waitForTimeout(150)
  assert.equal(page.url(), trustedUrl + '#/settings'); report.cases.push({ name: 'renderer_navigation_blocked', blocked: true })
  await page.evaluate(value => window.open(value, '_blank'), pathToFileURL(foreignFile).href); await page.waitForTimeout(150)
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1); report.cases.push({ name: 'renderer_new_window_blocked', blocked: true })
  const secondPromise = app.waitForEvent('window')
  await app.evaluate(async ({ BrowserWindow }, { entry, preload }) => {
    const second = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: { preload, contextIsolation: true, nodeIntegration: false } }); await second.loadURL(entry)
  }, { entry: trustedUrl, preload: path.join(candidate.asar.path, 'electron/preload.js') })
  const secondPage = await secondPromise; await secondPage.waitForLoadState('domcontentloaded')
  assert.equal((await secondPage.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/diary/list' }))).ok, false)
  report.cases.push({ name: 'other_window_same_asar_entry', allowed: false }); denied('other_window_raw_channels', await rawCalls(secondPage))
  await page.evaluate(() => {
    window.__m1FrameBlocks = 0; document.addEventListener('securitypolicyviolation', event => { if (event.effectiveDirective === 'frame-src') window.__m1FrameBlocks++ })
    const frame = document.createElement('iframe'); frame.srcdoc = '<title>Synthetic child</title>'; document.body.append(frame)
  }); await page.waitForTimeout(200)
  const frames = page.frames().filter(frame => frame.parentFrame() === page.mainFrame()), blocked = await page.evaluate(() => window.__m1FrameBlocks)
  assert.ok(frames.length > 0 || blocked > 0)
  for (const frame of frames) { const bridge = await frame.evaluate(() => typeof window.electronAPI !== 'undefined').catch(error => { if (blocked > 0) return false; throw error }); assert.equal(bridge, false) }
  report.cases.push({ name: 'child_frame_no_bridge', observedFrames: frames.length, actualCspBlocks: blocked })
  assert.deepEqual(await Promise.all(paths.map(file => businessFileState(file, profile))), before)
  report.businessFilesBefore = before
  report.runtime = await app.evaluate(({ BrowserWindow }) => ({ ...__m1ASAR, hidden: BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused()), modules: __m1ASARLoadedModules() }))
  assert.equal(report.runtime.hidden, true); assert.equal(report.runtime.isPackaged, false); assert.equal(report.runtime.runtime.electron, '44.8.0'); assert.equal(report.runtime.fetchCalls, 0); assert.equal(report.runtime.utility.length, 0)
  assert.ok(report.runtime.modules.includes(path.join(candidate.asar.path, 'electron/main.js'))); assert.equal(report.runtime.modules.some(file => file.startsWith(path.join(root, 'electron') + path.sep)), false)
  assert.ok(requests.every(url => url === loopback)); report.rendererRequests = requests; report.businessBytesUnchanged = true
  for (const [file, expected] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), expected, file)
  assert.equal(sha(await fs.readFile(candidate.asar.path)), candidate.asar.sha256); assert.equal(sha(await fs.readFile(staticPath)), report.staticReportHash)
  const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar'), stat = await fs.stat(formal)
  assert.equal(sha(await fs.readFile(formal)), candidate.formalBefore.sha256); assert.equal(stat.size, candidate.formalBefore.size); assert.equal(stat.mtimeMs, candidate.formalBefore.mtimeMs)
  assert.equal(report.cases.filter(value => value.channels).length, 4); assert.equal(report.cases.length, 9)
  report.passed = true; report.completed = true; report.formalUnchanged = true
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: true, cases: report.cases.length, rawGroups: 4, channelsPerGroup: 24 }))
}
main().catch(async error => { console.error(error.message); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } }).finally(close)
