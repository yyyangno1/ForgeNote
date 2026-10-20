// Storage diagnostic, NOT an Electron cold-start or whole-application RSS acceptance test.
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { performance, monitorEventLoopDelay } = require('node:perf_hooks')
const assert = require('node:assert/strict')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService } = require('../electron/learning')
const { backupPersonal } = require('../electron/backup')
const { makeCorpus, digest, anchor, editPayload } = require('./m1-fixtures.cjs')
const { serviceSamplesComplete } = require('./m1-report-contract.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const quick = !process.argv.includes('--full')
const seeds = process.argv.includes('--multi') ? [101, 202, 303] : [101]
const now = () => new Date(anchor + 'T04:00:00Z')
const percentile = (values, fraction) => values.slice().sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * fraction) - 1)] ?? null
const summary = values => ({ count: values.length, p50Ms: percentile(values, .5), p95Ms: percentile(values, .95), maxMs: Math.max(...values), samplesMs: values })
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const free = await fs.statfs(artifacts)
  if (free.bavail * free.bsize < 2.5 * 2 ** 30) throw Error('基准需要至少2.5GiB可用空间；未写入语料')
  const folder = await fs.mkdtemp(path.join(artifacts, 'm1-performance-'))
  const sourceFiles = ['electron/local-store.js', 'electron/atomic-file.js', 'electron/learning.js', 'electron/learning-policy.js', 'electron/learning-guards.js', 'electron/backup.js', 'scripts/m1-fixtures.cjs', 'scripts/m1-benchmark.cjs', 'scripts/m1-report-contract.cjs', 'package-lock.json']
  const sourceHashes = Object.fromEntries(await Promise.all(sourceFiles.map(async file => [file, digest(await fs.readFile(path.join(root, file), 'utf8'))])))
  const report = { version: 2, savePayloadMode: 'preserve_original_body_each_sample', testedAt: new Date().toISOString(), scope: 'Synthetic isolated Node service diagnostic only; no Electron startup/total RSS/30-minute stability acceptance', networkCalls: 0, quick, sourceHashes, environment: { node: process.version, platform: process.platform, release: os.release(), cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, totalMemoryBytes: os.totalmem(), freeDiskBytes: free.bavail * free.bsize }, cases: [], acceptance: { m1Passed: false, electronStartup: 'not_measured', totalElectronRss: 'not_measured', thirtyMinuteMemory: 'not_measured', feedbackEvents: 'not_implemented', sampleCountsComplete: !quick } }
  const writeReport = async () => {
    report.acceptance.sampleCountsComplete = serviceSamplesComplete(report)
    await fs.writeFile(path.join(folder, 'report.json'), JSON.stringify(report, null, 2))
  }
  try {
    for (const scale of ['empty', 'small', 'long', 'target']) for (const seed of scale === 'target' ? seeds : [101]) {
      const data = makeCorpus({ seed, scale }), personal = path.join(folder, scale + '-' + seed, 'personal')
      await fs.mkdir(path.join(personal, 'learning'), { recursive: true })
      await fs.writeFile(path.join(personal, 'notes.json'), JSON.stringify(data.notes, null, 2))
      await fs.writeFile(path.join(personal, 'learning/learning.json'), JSON.stringify(data.learning, null, 2))
      const result = { spec: data.spec, fingerprint: data.fingerprint, operations: {}, correct: false, eventLoop: null, nodeRssBytes: null }
      report.cases.push(result)
      let networkCalls = 0
      const store = createLocalStore(personal, { now })
      const learning = createLearningService(path.join(personal, 'learning'), { store, now, secureStorage: {}, fetchImpl: async () => { networkCalls++; throw Error('基准禁止联网') } })
      const delay = monitorEventLoopDelay({ resolution: 10 }); delay.enable()
      const measure = async (name, count, operation) => {
        const values = []
        for (let i = 0; i < count; i++) { const start = performance.now(); await operation(i); values.push(performance.now() - start) }
        result.operations[name] = summary(values)
      }
      const reads = quick ? 5 : 100, saves = quick ? 3 : 100
      await measure('homeServiceBatch', quick ? 2 : 20, async () => {
        const rows = await Promise.all([store.request({ method: 'GET', url: '/checkin/stats' }), store.request({ method: 'GET', url: '/todo/today' }), store.request({ method: 'GET', url: '/diary/' + anchor }), store.request({ method: 'GET', url: '/diary/list', params: { page: 1, size: 1 } }), store.request({ method: 'GET', url: '/checkin/calendar', params: { year: 2026, month: 10 } })])
        assert.equal(rows[3].total, data.notes.diaries.length)
      })
      await measure('diaryListService', reads, async i => { const value = await store.request({ method: 'GET', url: '/diary/list', params: { page: i % 5 + 1, size: 20 } }); assert.equal(value.total, data.notes.diaries.length) })
      const expectedDates = data.notes.diaries.filter(row => row.diaryDate.startsWith('2026-10')).map(row => row.diaryDate).sort()
      await measure('diaryCalendarService', reads, async () => assert.deepEqual(await store.request({ method: 'GET', url: '/diary/calendar', params: { year: 2026, month: 10 } }), expectedDates))
      await measure('learningStateService', quick ? 2 : 10, async () => { const value = await learning.getState(); assert.equal(value.tasks.length, data.learning.tasks.length); assert.equal(value.config.hasKey, false) })
      const originalCount = data.notes.diaries.length
      await measure('diarySaveDurableService', saves, async i => {
        await store.request({ method: 'POST', url: '/diary', data: editPayload(data, i) })
      })
      const reopened = createLocalStore(personal, { now }), snapshot = await reopened.snapshot()
      assert.equal(snapshot.diaries.length, originalCount || 1)
      assert.equal(snapshot.diaries.find(row => row.diaryDate === anchor).title, '合成保存 ' + (saves - 1))
      assert.equal(snapshot.diaries.find(row => row.diaryDate === anchor).content, editPayload(data, saves - 1).content)
      const untouched = data.notes.diaries.filter(row => row.diaryDate !== anchor)
      assert.equal(digest(snapshot.diaries.filter(row => row.diaryDate !== anchor)), digest(untouched))
      await measure('consistentBackupService', 1, async () => {
        const output = await backupPersonal(store, learning, now), manifest = JSON.parse(await fs.readFile(output.manifestPath, 'utf8'))
        for (const file of manifest.files) assert.equal(digest(JSON.parse(await fs.readFile(path.join(path.dirname(output.manifestPath), file.name), 'utf8'))), file.sha256)
      })
      await new Promise(resolve => setTimeout(resolve, 25)); delay.disable()
      result.eventLoop = { p95Ms: delay.percentile(95) / 1e6, maxMs: delay.max / 1e6 }
      result.nodeRssBytes = process.memoryUsage().rss; result.correct = true
      report.networkCalls += networkCalls
      assert.equal(networkCalls, 0)
      await writeReport()
      console.log(JSON.stringify({ scale, seed, operations: Object.fromEntries(Object.entries(result.operations).map(([key, value]) => [key, { count: value.count, p95Ms: Math.round(value.p95Ms) }])), eventLoopMaxMs: Math.round(result.eventLoop.maxMs), correct: true }))
    }
    report.serviceThresholds = report.cases.filter(row => row.spec.scale === 'target').map(row => ({ seed: row.spec.seed, diarySave: row.operations.diarySaveDurableService.p95Ms <= 1000, list: row.operations.diaryListService.p95Ms <= 500, calendar: row.operations.diaryCalendarService.p95Ms <= 500, loopBlocking: row.eventLoop.maxMs < 1000 }))
    report.completed = true
  } catch (error) { report.completed = false; report.error = error.message; throw error }
  finally { await writeReport(); console.log(JSON.stringify({ reportPath: path.join(folder, 'report.json'), completed: report.completed, m1Passed: false })) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
