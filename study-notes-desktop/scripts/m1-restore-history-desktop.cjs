// Complements real-crash tests with deliberately malformed historical metadata.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { fixture } = require('./m1-restore-process-helper.cjs')
const { writeRestoreAudit } = require('../electron/restore-audit')
const { RULE_VERSION } = require('../electron/learning-guards')
const { digest } = require('./m1-fixtures.cjs')
const { captureTestPage } = require('./background-capture.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app, report, reportPath
async function close() { if (app) { await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {}); await app.close().catch(() => {}); app = null } }
async function pair(folder, committed, time) {
  const id = randomUUID(), summary = { diaries: 31, todos: 20, checkins: 20, tasks: 20, conversionVersion: 'restore-candidate/1', ruleVersion: RULE_VERSION, backupCreatedAt: null }
  await writeRestoreAudit(folder, id, 'request', { summary, sourceFingerprint: 'a'.repeat(64), identityFingerprint: 'b'.repeat(64) })
  await writeRestoreAudit(folder, id, 'result', { committed, status: committed ? 'committed' : 'cancelled', reloadRequired: true })
  if (time) for (const stage of ['request', 'result']) { const file = path.join(folder, 'restore-history', id + '.' + stage + '.json'), record = JSON.parse(await fs.readFile(file)); record.time = time; await fs.writeFile(file, JSON.stringify(record)) }
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-history-desktop-')); reportPath = path.join(directory, 'report.json')
  report = { protocol: 'm1-restore-history-desktop/1', scope: 'Hidden actual main/preload/renderer, synthetic historical audit states; not additional crash/native/foreground/ASAR acceptance', testedAt: new Date().toISOString(), expectedCases: 5, completed: false, passed: false, m1Passed: false, cases: [], sourceHashes: {} }
  const sources = ['electron/main.js', 'electron/preload.js', 'electron/document-session.js', 'electron/restore-flow.js', 'electron/restore-history.js', 'electron/restore-audit.js', 'electron/data-coordinator.js', 'electron/local-store.js', 'electron/learning.js', 'src/components/RestorePanel.vue', 'src/views/LocalSettings.vue', 'src/components/AISettings.vue', 'src/api/restore.js', 'scripts/electron-test-entry.cjs', 'scripts/m1-restore-history-desktop.cjs', 'scripts/m1-restore-process-helper.cjs', 'scripts/m1-fixtures.cjs', 'scripts/background-capture.cjs', 'dist/index.html']
  for (const file of await fs.readdir(path.join(root, 'dist/assets'))) if (/\.(js|css)$/.test(file)) sources.push('dist/assets/' + file)
  for (const file of sources) report.sourceHashes[file] = digest(await fs.readFile(path.join(root, file), 'utf8'))
  for (const mode of ['malformed', 'multiple-clock-rollback', 'success-with-current-bad-pointer', 'junction', 'known-not-committed']) {
    const bad = mode === 'success-with-current-bad-pointer', f = await fixture({ scale: 'small', bad })
    let outside
    if (mode === 'malformed') { await fs.mkdir(path.join(f.root, 'restore-history')); await fs.writeFile(path.join(f.root, 'restore-history', 'PRIVATE-NAME.json'), '{PRIVATE-LOG-CONTENT') }
    else if (mode === 'multiple-clock-rollback') { await pair(f.root, true, '2027-10-17T00:00:00.000Z'); await pair(f.root, false, '2025-10-17T00:00:00.000Z') }
    else if (mode === 'junction') { outside = path.join(f.folder, 'outside-history'); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'private.json'), 'PRIVATE-OUTSIDE-CONTENT'); await fs.symlink(outside, path.join(f.root, 'restore-history'), process.platform === 'win32' ? 'junction' : 'dir') }
    else await pair(f.root, mode !== 'known-not-committed')
    const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: f.folder }; delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
    app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env }); await app.context().setOffline(true)
    const page = await app.firstWindow(), errors = [], network = []; page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message)); app.context().on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()) })
    await page.getByRole('link', { name: '设置', exact: true }).click(); await page.locator('.restore-history').waitFor()
    const status = (await page.evaluate(() => window.electronAPI.restore.status())).data, text = await page.locator('.restore-history').innerText()
    if (mode === 'malformed' || mode === 'junction') { assert.equal(status.lastOutcome.status, 'history-unconfirmed'); assert.match(text, /未确认的恢复记录/) }
    else if (mode === 'multiple-clock-rollback') { assert.equal(status.lastOutcome.status, 'history-multiple'); assert.match(text, /多次已有结果/); assert.equal(text.includes('中断'), false) }
    else if (bad) { assert.equal(status.lastOutcome.committed, true); assert.match(text, /历史记录为已提交/); assert.equal(text.includes('当前页面已重新读取'), false) }
    else { assert.equal(status.lastOutcome.committed, false); assert.match(text, /历史记录为未提交/) }
    const read = await page.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/diary/list', params: { page: 1, size: 1 } }))
    const name = page.getByLabel('怎么称呼你', { exact: true })
    if (bad) { assert.equal(read.code, 'STORAGE_UNAVAILABLE'); assert.equal(await name.isDisabled(), true) }
    else {
      assert.equal(read.ok, true); assert.equal(read.data.total, 31)
      await name.fill('辅助审计不阻断普通保存')
      await page.getByRole('button', { name: '保存昵称', exact: true }).click()
      await page.getByText('昵称已保存', { exact: true }).waitFor()
      const saved = await page.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/local/settings' }))
      assert.equal(saved.data.nickname, '辅助审计不阻断普通保存')
    }
    const body = await page.locator('body').innerText(); assert.equal(body.includes('PRIVATE-'), false); assert.equal(JSON.stringify(status).includes('PRIVATE-'), false)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600))
    await page.locator('.restore-history').scrollIntoViewIfNeeded()
    assert.equal(await page.locator('.page-container').evaluate(element => element.scrollWidth > element.clientWidth + 1), false)
    await captureTestPage(app, page, path.join(f.folder, 'restore-history.png'))
    if (outside) assert.equal(await fs.readFile(path.join(outside, 'private.json'), 'utf8'), 'PRIVATE-OUTSIDE-CONTENT')
    const hidden = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())); assert.equal(hidden, true); assert.deepEqual(errors, []); assert.deepEqual(network, [])
    assert.deepEqual(await app.evaluate(() => __m1BackgroundEvents), [])
    report.cases.push({ mode, profile: f.folder, historyStatus: status.lastOutcome.status, historyCommitted: status.lastOutcome.committed, ordinarySaveWorks: !bad, corruptCurrentNotClaimedReadable: bad, privateTextNotExposed: true, narrowLayoutNoOverflow: true, hidden }); await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); await close()
  }
  report.completed = true; report.passed = report.cases.length === report.expectedCases; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: report.passed, cases: report.cases.length }))
}
main().catch(async error => { console.error(error); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } }).finally(close)
