const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { digest } = require('./m1-fixtures.cjs')
const { fixture, originalBytes } = require('./m1-restore-process-helper.cjs')
const { prepareRestoreCandidate } = require('../electron/restore-candidate')
const { captureTestPage } = require('./background-capture.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app, report, reportPath
async function close() {
  if (!app) return
  await app.evaluate(async ({ app, BrowserWindow }) => { await globalThis.__m1ProcessController?.dispose().catch(() => {}); if (globalThis.__m1Pulse) clearInterval(globalThis.__m1Pulse); for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
  await app.close().catch(() => {}); app = null
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const folder = await fs.mkdtemp(path.join(artifacts, 'm1-restore-process-desktop-')); reportPath = path.join(folder, 'report.json')
  const quick = process.argv.includes('--quick'), groups = quick ? [['empty', 101, false]] : [['empty', 101, false], ['small', 101, false], ['long', 101, false], ['target', 101, false], ['target', 202, false], ['target', 303, false], ['small', 404, true], ['target', 404, false, true]]
  report = { protocol: 'm1-restore-process-desktop/1', scope: 'Hidden actual Electron utilityProcess; private controller, not public chooser/draft flow/native acceptance or final foreground performance', quick, testedAt: new Date().toISOString(), completed: false, passed: false, m1Passed: false, expectedCases: groups.length, cases: [], sourceHashes: {} }
  const sources = ['electron/main.js', 'electron/preload.js', 'electron/data-coordinator.js', 'electron/restore-controller.js', 'electron/restore-process.js', 'electron/restore-host.js', 'electron/restore-worker.js', 'electron/restore-running.js', 'electron/restore-input.js', 'electron/restore-candidate.js', 'electron/generation-store.js', 'electron/raw-preservation.js', 'electron/local-store.js', 'electron/learning.js', 'electron/learning-policy.js', 'electron/learning-guards.js', 'electron/atomic-file.js', 'scripts/electron-test-entry.cjs', 'scripts/m1-restore-process-desktop.cjs', 'scripts/m1-restore-process-helper.cjs', 'scripts/m1-fixtures.cjs', 'scripts/background-capture.cjs', 'dist/index.html']
  for (const name of await fs.readdir(path.join(root, 'dist/assets'))) if (/\.(js|css)$/.test(name)) sources.push('dist/assets/' + name)
  for (const file of sources) report.sourceHashes[file] = digest(await fs.readFile(path.join(root, file), 'utf8'))
  for (const [scale, seed, bad, oom = false] of groups) {
    const f = await fixture({ scale, seed, bad }), original = await originalBytes(f.root), beforeListing = await fs.readdir(f.root)
    const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: f.folder }
    delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
    app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env })
    await app.context().setOffline(true)
    const page = await app.firstWindow(); page.setDefaultTimeout(10000)
    const errors = [], requests = []; page.on('pageerror', error => errors.push(error.message)); app.context().on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
    await page.waitForFunction(() => Boolean(window.electronAPI))
    await app.evaluate((_, { root, oom }) => {
      globalThis.__m1ProcessStats = { peakRss: 0, peakOsRss: 0, heapLimit: null, maxPreviewPulseMs: 0, maxAllPulseMs: 0, phase: 'preview', points: [] }
      let previous = performance.now()
      globalThis.__m1Pulse = setInterval(() => { const now = performance.now(), delay = now - previous; previous = now; __m1ProcessStats.maxAllPulseMs = Math.max(__m1ProcessStats.maxAllPulseMs, delay); if (__m1ProcessStats.phase === 'preview') __m1ProcessStats.maxPreviewPulseMs = Math.max(__m1ProcessStats.maxPreviewPulseMs, delay) }, 10)
      globalThis.__m1ProcessController = __m1TestCreateRestoreController(root, __m1TestCoordinator, { ...(oom ? { limits: { heapMiB: 16 } } : {}), onMetrics: value => {
        __m1ProcessStats.peakRss = Math.max(__m1ProcessStats.peakRss, value.rss || 0, value.maxRss || 0)
        __m1ProcessStats.peakOsRss = Math.max(__m1ProcessStats.peakOsRss, value.parentSampledRss || 0)
        if (value.heapLimit) __m1ProcessStats.heapLimit = value.heapLimit
      }, onEvent: event => { if (__m1ProcessStats.points.length < 100) __m1ProcessStats.points.push(event) } })
      globalThis.__m1ProcessOwner = __m1TestCoordinator.session()
    }, { root: f.root, oom })
    const preview = await app.evaluate(async (_, file) => {
      try { globalThis.__m1ProcessPreview = await __m1ProcessController.preview(__m1ProcessOwner, file); return { ok: true, preview: __m1ProcessPreview } }
      catch (error) { return { ok: false, code: error.code, message: error.message } }
    }, f.manifestPath)
    assert.deepEqual(await originalBytes(f.root), original); assert.deepEqual(await fs.readdir(f.root), beforeListing)
    if (oom) {
      assert.equal(preview.ok, false); assert.ok(['BACKGROUND_EXIT', 'RESOURCE_LIMIT'].includes(preview.code))
      const info = await page.evaluate(() => window.electronAPI.local.info()); assert.equal(info.ok, true)
      assert.equal(await app.evaluate(() => __m1TestCoordinator.status().phase), 'ready')
    } else {
      assert.equal(preview.ok, true, JSON.stringify(preview)); assert.equal(preview.preview.summary.diaries, f.input.notes.diaries.length)
      await app.evaluate(() => { __m1ProcessStats.phase = 'confirm' })
      const confirmed = await app.evaluate(() => __m1ProcessController.confirm(__m1ProcessOwner, __m1ProcessPreview.token))
      assert.equal(confirmed.committed, true, JSON.stringify(confirmed)); assert.equal(confirmed.status, 'committed'); assert.equal(confirmed.reloadRequired, true)
      assert.equal((await page.evaluate(() => window.electronAPI.local.info())).code, 'STALE_SESSION')
      await page.reload({ waitUntil: 'domcontentloaded' })
      const learning = (await page.evaluate(() => window.electronAPI.learning.getState())).data
      const expected = prepareRestoreCandidate(f.input)
      assert.equal(digest(learning.tasks.map(task => [task.id, task.completed, task.minutes])), digest(expected.learning.tasks.map(task => [task.id, task.completed, task.minutes])))
      assert.equal(learning.config.ready, false); assert.equal(learning.config.hasKey, false)
      if (scale === 'small' && !bad) {
        await page.getByRole('link', { name: '学习清单', exact: true }).click()
        await page.getByRole('button', { name: '编辑任务：合成学习任务 1', exact: true }).waitFor()
        await captureTestPage(app, page, path.join(f.folder, 'restored-list.png'))
      }
    }
    const stats = await app.evaluate(({ BrowserWindow }) => ({ ...__m1ProcessStats, hidden: BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused()), workerStatus: __m1ProcessController.status().phase, runtime: { electron: process.versions.electron, node: process.versions.node } }))
    report.currentAttempt = { scale, seed, bad, oom, stats }; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    assert.equal(stats.hidden, true); assert.equal(stats.workerStatus, 'idle'); assert.deepEqual(errors, []); assert.deepEqual(requests, [])
    assert.ok(stats.heapLimit > 0 && stats.heapLimit <= (oom ? 128 : 512) * 1024 * 1024, 'Actual utility heap flag must be effective')
    if (!oom) { assert.ok(stats.peakOsRss > 0); assert.ok(stats.peakOsRss <= 768 * 1024 * 1024); assert.ok(stats.maxPreviewPulseMs < 1000, 'Preview work must not freeze the main event loop') }
    assert.deepEqual(await originalBytes(f.root), original)
    report.cases.push({ scale, seed, badPointer: bad, forcedHeapLimit: oom, profile: f.folder, previewReadOnly: true, confirmed: !oom, originalDataUnchanged: true, rendererErrors: errors, rendererRequests: requests, ...stats })
    delete report.currentAttempt
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completedCases: report.cases.length, expectedCases: report.expectedCases, scale, oom, peakOsRss: stats.peakOsRss, heapLimit: stats.heapLimit }))
    await close()
  }
  report.completed = true; report.passed = report.cases.length === report.expectedCases
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completed: true, passed: report.passed }))
}
main().catch(async error => { console.error(error); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } }).finally(close)
