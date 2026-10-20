// Actual main/preload cached-document sessions; maintenance invoked only by the
// excluded main-process test entry, not a production renderer restore endpoint.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { digest, anchor, makeCorpus } = require('./m1-fixtures.cjs')
const { captureTestPage } = require('./background-capture.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app, report, reportPath
async function close() { if (app) { await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {}); await app.close().catch(() => {}); app = null } }
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-session-desktop-'))
  reportPath = path.join(directory, 'report.json')
  report = { testedAt: new Date().toISOString(), scope: 'Hidden actual main/preload IPC sessions; synthetic maintenance via test-only main hook, native-dialog cancellation stubs; assert reload-discard stub is not used; not end-user restore UI or native-dialog acceptance', cases: [], sourceHashes: {}, completed: false, passed: false, m1Passed: false }
  for (const file of ['electron/main.js', 'electron/preload.js', 'electron/document-session.js', 'electron/restore-flow.js', 'electron/restore-audit.js', 'electron/data-coordinator.js', 'electron/generation-store.js', 'electron/raw-preservation.js', 'electron/restore-input.js', 'electron/restore-running.js', 'electron/restore-controller.js', 'electron/restore-process.js', 'electron/restore-host.js', 'electron/restore-worker.js', 'electron/restore-candidate.js', 'electron/learning-policy.js', 'electron/learning-guards.js', 'electron/atomic-file.js', 'electron/local-store.js', 'electron/learning.js', 'electron/backup.js', 'src/components/AISettings.vue', 'src/components/RestorePanel.vue', 'src/views/LocalSettings.vue', 'src/api/restore.js', 'src/api/local.js', 'src/api/learning.js', 'src/store/user.js', 'dist/index.html', 'scripts/electron-test-entry.cjs', 'scripts/background-capture.cjs', 'scripts/m1-session-desktop.cjs']) report.sourceHashes[file] = digest(await fs.readFile(path.join(root, file), 'utf8'))
  report.sourceHashes['electron/restore-history.js'] = digest(await fs.readFile(path.join(root, 'electron/restore-history.js'), 'utf8'))
  for (const mode of ['commit', 'failure', 'corrupt-pointer']) {
    const profile = path.join(directory, mode); await fs.mkdir(profile)
    const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }
    delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
    app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env })
    await app.context().setOffline(true)
    const remote = [], errors = []
    app.context().on('request', req => { if (/^https?:/.test(req.url())) remote.push(req.url()) })
    const page = await app.firstWindow(); page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message))
    const reloadDialogEvents = []
    page.on('dialog', dialog => {
      if (dialog.type() !== 'beforeunload') { errors.push('Unexpected dialog: ' + dialog.type()); return dialog.dismiss().catch(error => errors.push(error.message)) }
      return dialog.accept().catch(error => {
        if (error.message.includes('No dialog is showing')) reloadDialogEvents.push('Already handled by Electron test discard stub')
        else errors.push(error.message)
      })
    })
    await page.getByRole('heading', { name: '今天，也有新的收获。' }).waitFor()
    const saved = await page.evaluate(date => window.electronAPI.local.request({ method: 'POST', url: '/diary', data: { diaryDate: date, title: '切换前合成日记', content: '保留旧原件', summary: '' } }), anchor)
    assert.equal(saved.ok, true)
    for (let i = 0; i < 3; i++) assert.equal((await page.evaluate(index => window.electronAPI.learning.saveTask({ title: '切换前任务' + index, priority: 2, minutes: 30, date: null, startTime: null, deadline: null }), i)).ok, true)
    await page.getByRole('link', { name: '学习清单', exact: true }).click()
    await page.getByRole('button', { name: '编辑任务：切换前任务0', exact: true }).waitFor()
    const original = await fs.readFile(path.join(profile, 'personal/notes.json'))
    const before = await app.evaluate(() => globalThis.__m1TestCoordinator.session())
    // Positive control for the preload latch: the backend lease stays valid.
    await app.evaluate(({ BrowserWindow }, stamp) => BrowserWindow.getAllWindows()[0].webContents.send('personal:session-invalidated', stamp), before)
    assert.equal((await page.evaluate(() => window.electronAPI.local.info())).code, 'STALE_SESSION')
    assert.equal(await app.evaluate(() => globalThis.__m1TestCoordinator.status().phase), 'ready')
    await app.evaluate(({ BrowserWindow }) => { for (let i = 0; i < 20; i++) BrowserWindow.getAllWindows()[0].webContents.send('personal:session-invalidated', { leaseId: 'synthetic-other-' + i }) })
    assert.equal((await page.evaluate(() => window.electronAPI.local.info())).code, 'STALE_SESSION', 'Bounded event history cannot re-enable an already revoked document')
    await page.reload({ waitUntil: 'domcontentloaded' })
    assert.equal((await page.evaluate(() => window.electronAPI.local.info())).ok, true)
    const pair = makeCorpus({ scale: 'small', seed: 202 }); pair.learning.revision = 0
    const maintenance = await app.evaluate(async (_, { mode, pair, pointerPath }) => {
      const c = globalThis.__m1TestCoordinator
      try {
        const result = await c.withMaintenance(c.session(), async ({ repository, assertCurrent }) => {
          if (mode === 'failure') throw Error('Synthetic pre-commit failure')
          if (mode === 'corrupt-pointer') {
            await globalThis.__m1TestIO.writeFile(pointerPath, '{SYNTHETIC-CORRUPT')
            throw Error('Synthetic metadata failure')
          }
          const expected = await repository.initializeLegacy()
          const stage = await repository.stage(pair)
          return repository.commit(stage.token, { expected, assertCurrent })
        })
        return { result, current: c.session() }
      } catch (error) { return { error: error.code, message: error.message, syntheticCause: error.cause?.message, committed: error.committed, current: c.session() } }
    }, { mode, pair, pointerPath: path.join(profile, 'personal/active.json') })
    report.maintenanceAttempts ??= []
    report.maintenanceAttempts.push({ mode, maintenance })
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    assert.notEqual(maintenance.current.leaseId, before.leaseId)
    assert.equal(maintenance.current.epoch === before.epoch, mode === 'failure')
    const staleInfo = await page.evaluate(() => window.electronAPI.local.info())
    assert.equal(staleInfo.ok, false); assert.equal(staleInfo.code, 'STALE_SESSION')
    const staleWrite = await page.evaluate(date => window.electronAPI.local.request({ method: 'POST', url: '/diary', data: { diaryDate: date, title: '不应写入的旧草稿', content: '', summary: '' } }), anchor)
    assert.equal(staleWrite.code, 'STALE_SESSION')
    await page.evaluate(() => { location.hash = '#/settings' })
    assert.equal((await page.evaluate(() => window.electronAPI.local.info())).code, 'STALE_SESSION', 'Hash navigation/info cannot renew the private stamp')
    await page.getByRole('heading', { name: '设置', exact: true }).waitFor()
    await page.locator('.ai-error').waitFor()
    const unloadBlocked = () => page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented })
    const reopen = page.getByRole('button', { name: '重新打开', exact: true })
    await reopen.waitFor()
    assert.equal(await page.locator('.ai-form input').nth(1).isDisabled(), true, 'A stale document cannot start a fresh draft')
    await Promise.all([page.waitForEvent('domcontentloaded'), reopen.click()])
    const freshInfo = await page.evaluate(() => window.electronAPI.local.info())
    assert.equal(freshInfo.ok, true)
    const current = await page.evaluate(date => window.electronAPI.local.request({ method: 'GET', url: '/diary/' + date }), anchor)
    if (mode === 'corrupt-pointer') {
      assert.equal(current.code, 'STORAGE_UNAVAILABLE')
      assert.equal(freshInfo.data.dataPath, null, 'Must not label a stale legacy copy as the active data file')
      assert.equal(freshInfo.data.dataRoot, path.join(profile, 'personal'))
      assert.equal(await page.locator('.ai-form').count(), 0)
      assert.equal(await page.getByLabel('怎么称呼你', { exact: true }).isDisabled(), true)
      assert.equal(await unloadBlocked(), false, 'Unreadable configuration is not an editable or dirty draft')
      await page.locator('.path-row code').getByText('当前数据文件不可读；数据目录：' + freshInfo.data.dataRoot, { exact: true }).waitFor()
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600))
      assert.equal(await page.locator('.page-container').evaluate(element => element.scrollWidth > element.clientWidth + 1), false)
      await captureTestPage(app, page, path.join(profile, 'recovery-settings.png'))
      assert.equal(await fs.readFile(path.join(profile, 'personal/active.json'), 'utf8'), '{SYNTHETIC-CORRUPT')
    } else {
      assert.equal(current.ok, true)
      const model = page.locator('.ai-form input').nth(1)
      await model.waitFor()
      const originalModel = await model.inputValue()
      assert.equal(await unloadBlocked(), false)
      await model.fill('synthetic-unsaved-draft'); assert.equal(await unloadBlocked(), true)
      await model.fill(originalModel); assert.equal(await unloadBlocked(), false)
      assert.equal(current.data.title, mode === 'commit' ? '合成日记 31' : '切换前合成日记')
      await page.getByRole('link', { name: '学习清单', exact: true }).click()
      await page.getByRole('button', { name: mode === 'commit' ? '编辑任务：合成学习任务 1' : '编辑任务：切换前任务0', exact: true }).waitFor()
      if (mode === 'commit') assert.equal((await page.evaluate(() => window.electronAPI.learning.getState())).data.revision, 0)
    }
    assert.deepEqual(await fs.readFile(path.join(profile, 'personal/notes.json')), original)
    const hidden = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused()))
    assert.equal(hidden, true); assert.deepEqual(remote, []); assert.deepEqual(errors, [])
    const discardEvents = await app.evaluate(() => globalThis.__m1BackgroundEvents.filter(event => event === 'test-reload-discard-approved'))
    assert.deepEqual(discardEvents, [], 'No untouched/cleared draft should require bypassing a reload prompt')
    report.cases.push({ mode, profile, oldStampRejected: true, preloadInvalidationPositiveControl: true, infoCannotRenew: true, fullReloadObtainsNewStamp: true, oldOriginalUnchanged: true, lowRevisionAccepted: mode === 'commit', independentInfoInRecovery: mode === 'corrupt-pointer', failedLoadNotDirty: true, realDraftProtected: mode !== 'corrupt-pointer', unreadableConfigCannotEdit: mode === 'corrupt-pointer', reloadDialogEvents, hidden, rendererRemote: remote, rendererErrors: errors })
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); await close()
  }
  report.completed = true; report.passed = report.cases.length === 3
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, ...report }, null, 2))
}
main().catch(async error => { console.error(error); process.exitCode = 1; if (report) { report.error = error.message; report.passed = false; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, error: report.error })) } }).finally(close)
