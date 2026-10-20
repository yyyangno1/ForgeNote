// Real Electron UI-ready cold process starts and IPC measurements; isolated/no external services.
// IPC list/calendar timings do NOT claim complete rendered-page latency; memory is a snapshot only.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { performance } = require('node:perf_hooks')
const assert = require('node:assert/strict')
const { makeCorpus, digest, anchor, editPayload } = require('./m1-fixtures.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const full = process.argv.includes('--full'), multi = process.argv.includes('--multi')
const starts = full ? 20 : 3, samples = full ? 100 : 5
const percentile = values => values.slice().sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1]
const summarize = samplesMs => ({ count: samplesMs.length, p95Ms: percentile(samplesMs), samplesMs })
let app
async function close() {
  if (!app) return
  await app.evaluate(({ app, BrowserWindow }) => { app.isQuiting = true; for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
  await app.close().catch(() => {}); app = null
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const folder = await fs.mkdtemp(path.join(artifacts, 'm1-electron-'))
  const background = process.env.STUDY_NOTES_TEST_VISIBLE !== '1'
  const report = { version: 2, windowMode: background ? 'hidden-no-tray-background-throttling-disabled' : 'visible', savePayloadMode: 'preserve_original_body_each_sample', testedAt: new Date().toISOString(), scope: 'Real Electron process/DOM-ready start and IPC roundtrip; hidden mode is NOT visible foreground cold-start acceptance; launch instrumentation included; OS disk cache not flushed; no full render or 30-minute RSS claim', full, startsPerProfile: starts, samplesPerOperation: samples, packaged: process.env.STUDY_NOTES_TEST_PACKAGED || 'source-main-with-dist-renderer', sourceHashes: {}, environment: { node: process.version, os: os.release(), cpu: os.cpus()[0]?.model }, cases: [], m1Passed: false }
  for (const file of ['electron/main.js', 'electron/window-mode.js', 'electron/navigation-policy.js', 'electron/local-store.js', 'electron/atomic-file.js', 'electron/learning.js', 'electron/learning-guards.js', 'dist/index.html', 'scripts/electron-test-entry.cjs', 'scripts/m1-electron-benchmark.cjs']) report.sourceHashes[file] = digest(await fs.readFile(path.join(root, file), 'utf8'))
  const persist = () => fs.writeFile(path.join(folder, 'report.json'), JSON.stringify(report, null, 2))
  const profiles = multi ? [['empty', 101], ['small', 101], ['long', 101], ['target', 101], ['target', 202], ['target', 303]] : [['target', 101]]
  try {
    for (const [scale, seed] of profiles) {
      const data = makeCorpus({ scale, seed }), profile = path.join(folder, scale + '-' + seed)
      await fs.mkdir(path.join(profile, 'personal/learning'), { recursive: true })
      await fs.writeFile(path.join(profile, 'personal/notes.json'), JSON.stringify(data.notes, null, 2))
      await fs.writeFile(path.join(profile, 'personal/learning/learning.json'), JSON.stringify(data.learning, null, 2))
      const result = { scale, seed, fingerprint: data.fingerprint, startup: null, operations: {}, memorySnapshotKiB: null, rendererErrors: [], remoteRequests: [], checks: [] }
      report.cases.push(result)
      const startup = []
      let page
      for (let i = 0; i < starts; i++) {
        const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }; delete env.ELECTRON_RUN_AS_NODE
        const start = performance.now()
        app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env, timeout: 30000 })
        if (background) assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isVisible() || window.isFocused())), false, 'background benchmark must stay hidden')
        const context = app.context()
        await context.setOffline(true); context.on('request', req => { if (/^https?:/.test(req.url())) result.remoteRequests.push(req.url()) })
        page = await app.firstWindow(); page.setDefaultTimeout(20000)
        page.on('pageerror', error => result.rendererErrors.push(error.message))
        await page.waitForFunction(() => document.querySelector('.today-grid') && !document.querySelector('.today-page .empty-state') && !document.querySelector('.today-page .error-banner'))
        startup.push(performance.now() - start)
        assert.ok((await page.locator('.overview').innerText()).includes(String(data.notes.diaries.length)))
        if (i !== starts - 1) await close()
        if ((i + 1) % 5 === 0) console.log(JSON.stringify({ scale, seed, startupSamples: i + 1 }))
      }
      result.startup = summarize(startup)
      result.operations = await page.evaluate(async ({ samples, anchor, originalContent }) => {
        const result = {}
        for (const [name, method, url, params] of [['listIpc', 'GET', '/diary/list', { page: 1, size: 20 }], ['calendarIpc', 'GET', '/diary/calendar', { year: 2026, month: 10 }], ['saveIpc', 'POST', '/diary', null]]) {
          const values = []
          for (let i = 0; i < samples; i++) {
            const request = { method, url, params, ...(method === 'POST' ? { data: { diaryDate: anchor, title: '桌面合成保存 ' + i, content: originalContent + '\n合成保存标识 ' + i, summary: '' } } : {}) }
            const start = performance.now(), reply = await window.electronAPI.local.request(request)
            if (!reply.ok) throw Error(reply.error)
            values.push(performance.now() - start)
          }
          result[name] = values
        }
        return result
      }, { samples, anchor, originalContent: data.notes.diaries.find(row => row.diaryDate === anchor)?.content || '新建合成日记。' })
      result.operations = Object.fromEntries(Object.entries(result.operations).map(([name, values]) => [name, summarize(values)]))
      const metrics = await app.evaluate(({ app }) => ({ version: process.versions.electron, metrics: app.getAppMetrics().map(item => ({ type: item.type, workingSetSize: item.memory.workingSetSize })) }))
      report.environment.electron = metrics.version
      result.memorySnapshotKiB = metrics.metrics.reduce((total, item) => total + (item.workingSetSize || 0), 0)
      result.memoryMetrics = metrics.metrics
      const persisted = JSON.parse(await fs.readFile(path.join(profile, 'personal/notes.json'), 'utf8'))
      assert.equal(persisted.diaries.length, data.notes.diaries.length || 1)
      assert.equal(persisted.diaries.find(row => row.diaryDate === anchor).title, '桌面合成保存 ' + (samples - 1))
      assert.equal(persisted.diaries.find(row => row.diaryDate === anchor).content, editPayload(data, samples - 1, '桌面合成保存').content)
      assert.equal(digest(persisted.diaries.filter(row => row.diaryDate !== anchor)), digest(data.notes.diaries.filter(row => row.diaryDate !== anchor)))
      assert.deepEqual(result.rendererErrors, []); assert.deepEqual(result.remoteRequests, [])
      result.checks.push('ready_ui_count', 'durable_save_and_untouched_rows', 'no_renderer_errors', 'no_renderer_network')
      await close(); await persist()
      console.log(JSON.stringify({ scale, seed, startupP95Ms: Math.round(result.startup.p95Ms), operations: Object.fromEntries(Object.entries(result.operations).map(([name, value]) => [name, Math.round(value.p95Ms)])), memorySnapshotMiB: Math.round(result.memorySnapshotKiB / 1024), checks: result.checks.length }))
    }
    report.completed = true
  } catch (error) { report.completed = false; report.error = error.message; throw error }
  finally { await close(); await persist(); console.log(JSON.stringify({ reportPath: path.join(folder, 'report.json'), completed: report.completed, m1Passed: false })) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
