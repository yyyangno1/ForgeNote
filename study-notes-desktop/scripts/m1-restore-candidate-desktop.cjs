// Hidden integration of the real conversion + maintenance + UI. No public restore
// endpoint, chooser, worker or native interaction is claimed by this test.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { makeCorpus, digest, anchor } = require('./m1-fixtures.cjs')
const policy = require('../electron/learning-policy')
const { captureTestPage } = require('./background-capture.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app, report, reportPath
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const profile = await fs.mkdtemp(path.join(artifacts, 'm1-candidate-desktop-')); reportPath = path.join(profile, 'report.json')
  report = { scope: 'Hidden source Electron; actual private candidate conversion and maintenance, not end-user restore UI/chooser/worker or native acceptance', testedAt: new Date().toISOString(), completed: false, passed: false, m1Passed: false, sourceHashes: {} }
  const files = ['electron/main.js', 'electron/preload.js', 'electron/restore-candidate.js', 'electron/restore-input.js', 'electron/generation-store.js', 'electron/raw-preservation.js', 'electron/data-coordinator.js', 'electron/local-store.js', 'electron/learning.js', 'electron/learning-policy.js', 'electron/learning-guards.js', 'electron/atomic-file.js', 'src/views/LearningList.vue', 'scripts/electron-test-entry.cjs', 'scripts/m1-restore-candidate-desktop.cjs', 'scripts/background-capture.cjs', 'dist/index.html']
  for (const name of await fs.readdir(path.join(root, 'dist/assets'))) if (/\.(js|css)$/.test(name)) files.push('dist/assets/' + name)
  for (const file of files) report.sourceHashes[file] = digest(await fs.readFile(path.join(root, file), 'utf8'))
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env })
  await app.context().setOffline(true)
  const page = await app.firstWindow(); page.setDefaultTimeout(10000)
  const errors = [], remote = []; page.on('pageerror', error => errors.push(error.message)); app.context().on('request', req => { if (/^https?:/.test(req.url())) remote.push(req.url()) })
  await page.getByRole('heading', { name: '今天，也有新的收获。' }).waitFor()
  const pair = makeCorpus({ scale: 'small' }), row = pair.notes.diaries.find(row => row.diaryDate === anchor)
  row.content = '今天学习30分钟。小王明天学习Vue。'
  const source = { kind: 'diary', id: row.id, date: anchor, title: row.title, content: row.title + '\n' + row.content + '\n' + row.summary, revision: policy.sourceRevision(row, 'diary'), truncated: false }
  pair.learning.tasks.push({ id: 'unverified-restored', title: '学习Vue', minutes: null, date: anchor, startTime: null, endTime: null, deadline: '2026-10-20', priority: 2, completed: false, edited: false, manualTask: false, actionVerified: true, fields: { title: policy.field('record'), deadline: policy.field('record'), minutes: policy.field('unknown', 'unknown') }, userFields: [], sources: [policy.reference(source, '小王明天学习Vue。')], sourceTodoId: null, taskRevision: 9, origin: 'ai' })
  pair.learning.analysis = { id: 'restored-analysis', facts: [{ text: 'FORGED-ANALYSIS-SENTINEL', minutes: 900, sources: [policy.reference(source, '今天学习30分钟。')] }], observations: [], inputSources: [source], from: anchor, to: anchor, review: 'FORGED-REVIEW-SENTINEL', suggestion: 'FORGED-SUGGESTION-SENTINEL', supplement: 'USER-SUPPLEMENT-SENTINEL', recordedDuration: { days: 9, minutes: 900 }, fingerprint: 'fake' }
  Object.assign(pair.learning.config, { baseUrl: 'https://must-not-call.invalid/v1', model: 'FORGED-MODEL-SENTINEL', encryptedKey: 'FORGED-KEY-SENTINEL', credentialOrigin: 'https://must-not-call.invalid' })
  pair.learning.runs = [{ id: 'historic-running', status: 'running', stage: 'planning', time: '2026-10-16T04:00:00.000Z', durationMs: 0, tokens: null, calls: 1, model: 'historical-model' }]
  const result = await app.evaluate(async (_, pair) => {
    const candidate = globalThis.__m1TestPrepareRestoreCandidate(pair), c = globalThis.__m1TestCoordinator
    await c.withMaintenance(c.session(), async ({ repository, assertCurrent }) => {
      const permit = await repository.preserveForRestore({ assertCurrent }), stage = await repository.stageRecovery(candidate, permit.token)
      return repository.commit(stage.token, { assertCurrent })
    })
    return { summary: candidate.summary, phase: c.status().phase }
  }, pair)
  assert.equal(result.phase, 'ready'); await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('link', { name: '学习清单', exact: true }).click()
  await page.getByText('这是从备份恢复的历史分析，尚未重新分析，不会自动续跑或生成新计划。', { exact: true }).waitFor()
  await page.getByText('历史时间未知', { exact: true }).waitFor()
  await page.getByText('本次 1 天有明确时长记录，中位时长 30 分钟。未记录的日期不计入。', { exact: true }).waitFor()
  const task = page.locator('.learning-task').filter({ has: page.getByRole('button', { name: '编辑任务：学习Vue', exact: true }) })
  await task.getByText('建议待核验，不自动安排', { exact: true }).waitFor()
  assert.equal(await task.getByRole('button', { name: '加入待办：学习Vue', exact: true }).isDisabled(), true)
  assert.equal(await page.getByRole('button', { name: '重新生成复盘与计划', exact: true }).isDisabled(), true)
  assert.equal(await page.locator('#analysis-supplement').inputValue(), 'USER-SUPPLEMENT-SENTINEL')
  const state = (await page.evaluate(() => window.electronAPI.learning.getState())).data
  assert.equal(state.config.ready, false); assert.equal(state.config.hasKey, false); assert.equal(state.pending, null); assert.equal(state.runs[0].status, 'interrupted')
  assert.equal(state.tasks.filter(task => task.completed).length, pair.learning.tasks.filter(task => task.completed).length)
  assert.equal(state.tasks.find(task => task.id === 'unverified-restored').taskRevision, 9)
  assert.equal((await page.locator('body').innerText()).includes('FORGED-'), false)
  const hidden = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused()))
  assert.equal(hidden, true); assert.deepEqual(errors, []); assert.deepEqual(remote, [])
  assert.equal(await page.locator('.page-container').evaluate(element => element.scrollWidth > element.clientWidth + 1), false)
  await page.locator('.analysis-panel').scrollIntoViewIfNeeded(); await captureTestPage(app, page, path.join(profile, 'history.png'))
  Object.assign(report, { completed: true, passed: true, profile, hidden, sourceCandidateAccepted: true, historicalStale: true, preservedCompletedCount: state.tasks.filter(task => task.completed).length, actualDuration: 30, unknownTimeNotFabricated: true, supplementPreserved: true, automaticImportAndReplanDisabled: true, oldForgedTextAbsent: true, rendererErrors: errors, rendererRemote: remote, summary: result.summary })
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completed: true, passed: true, hidden }))
}
main().catch(async error => { console.error(error); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } }).finally(async () => {
  if (app) { await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {}); await app.close().catch(() => {}) }
})
