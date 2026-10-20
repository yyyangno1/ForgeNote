const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { fixture, originalBytes } = require('./m1-restore-process-helper.cjs')
const { digest } = require('./m1-fixtures.cjs')
const { captureTestPage } = require('./background-capture.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app, report, reportPath
async function close() {
  if (!app) return
  await app.evaluate(async ({ app, BrowserWindow }) => { await globalThis.__m1TestMainRestoreController?.dispose().catch(() => {}); for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
  await app.close().catch(() => {}); app = null
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-restore-ui-')); reportPath = path.join(directory, 'report.json')
  const quick = process.argv.includes('--quick'), groups = quick ? [['small', 202, false]] : [['empty', 101, false], ['small', 202, false], ['long', 101, false], ['target', 101, false], ['target', 202, false], ['target', 303, false], ['small', 404, true], ['small', 505, 'notes']]
  report = { protocol: 'm1-restore-ui/1', scope: 'Hidden actual renderer click→trusted IPC→native chooser selection stub→utility restore→normal full reload; not real native dialog/foreground or package acceptance', testedAt: new Date().toISOString(), quick, expectedCases: groups.length, completed: false, passed: false, m1Passed: false, cases: [], sourceHashes: {} }
  const files = ['electron/main.js', 'electron/preload.js', 'electron/document-session.js', 'electron/restore-flow.js', 'electron/restore-audit.js', 'electron/data-coordinator.js', 'electron/restore-controller.js', 'electron/restore-process.js', 'electron/restore-host.js', 'electron/restore-worker.js', 'electron/restore-running.js', 'electron/restore-input.js', 'electron/restore-candidate.js', 'electron/generation-store.js', 'electron/raw-preservation.js', 'electron/local-store.js', 'electron/learning.js', 'electron/learning-policy.js', 'electron/learning-guards.js', 'electron/atomic-file.js', 'src/components/RestorePanel.vue', 'src/components/AISettings.vue', 'src/views/LocalSettings.vue', 'src/api/restore.js', 'src/api/local.js', 'src/api/learning.js', 'src/store/user.js', 'scripts/electron-test-entry.cjs', 'scripts/m1-restore-ui-desktop.cjs', 'scripts/m1-restore-process-helper.cjs', 'scripts/m1-fixtures.cjs', 'scripts/background-capture.cjs', 'dist/index.html']
  files.push('electron/restore-history.js')
  for (const name of await fs.readdir(path.join(root, 'dist/assets'))) if (/\.(js|css)$/.test(name)) files.push('dist/assets/' + name)
  for (const file of files) report.sourceHashes[file] = digest(await fs.readFile(path.join(root, file), 'utf8'))
  for (const [scale, seed, bad] of groups) {
    const f = await fixture({ scale, seed, bad: bad === true, change: input => { input.notes.settings.nickname = '恢复样本' + seed; input.learning.revision = 0; Object.assign(input.learning.config, { model: 'PRIVATE-MODEL-SENTINEL', encryptedKey: 'PRIVATE-KEY-SENTINEL' }) } })
    if (bad === 'notes') await fs.writeFile(path.join(f.root, 'notes.json'), '{BAD-NOTES')
    const original = await originalBytes(f.root), listing = await fs.readdir(f.root)
    const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: f.folder }
    delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
    app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env })
    await app.context().setOffline(true)
    const page = await app.firstWindow(); page.setDefaultTimeout(15000)
    const errors = [], network = []; page.on('pageerror', error => errors.push(error.message)); app.context().on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()) })
    await page.waitForFunction(() => Boolean(window.electronAPI?.restore))
    await page.getByRole('link', { name: '设置', exact: true }).click()
    await page.getByRole('heading', { name: '从备份恢复', exact: true }).waitFor()
    await app.evaluate((_, file) => { globalThis.__m1TestOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, f.manifestPath)
    await page.getByRole('button', { name: '选择备份', exact: true }).click()
    await page.getByLabel('恢复备份预览', { exact: true }).waitFor()
    assert.equal(await page.locator('.restore-counts dd').first().innerText(), String(f.input.notes.diaries.length))
    assert.deepEqual(await originalBytes(f.root), original); assert.deepEqual(await fs.readdir(f.root), listing)
    if (scale === 'small' && !bad) {
      await page.getByLabel('怎么称呼你', { exact: true }).fill('未保存昵称')
      await page.getByRole('checkbox', { name: '我已了解：这会整体替换本机资料，原件将另行保留。', exact: true }).check()
      assert.equal(await page.getByRole('button', { name: '恢复这份备份', exact: true }).isDisabled(), true)
      await page.getByRole('button', { name: '取消预览', exact: true }).click()
      assert.equal(await page.getByLabel('怎么称呼你', { exact: true }).inputValue(), '未保存昵称')
      await page.getByRole('button', { name: '撤销修改', exact: true }).click()
      await page.getByLabel('API Key', { exact: true }).fill('PRIVATE-UNSAVED-KEY')
      await page.getByRole('button', { name: '选择备份', exact: true }).click(); await page.getByLabel('恢复备份预览', { exact: true }).waitFor()
      await page.getByRole('checkbox', { name: '我已了解：这会整体替换本机资料，原件将另行保留。', exact: true }).check()
      assert.equal(await page.getByRole('button', { name: '恢复这份备份', exact: true }).isDisabled(), true)
      assert.equal(await page.getByLabel('API Key', { exact: true }).inputValue(), 'PRIVATE-UNSAVED-KEY')
      await page.getByRole('button', { name: '撤销未保存配置', exact: true }).click()
      assert.equal(await page.getByLabel('API Key', { exact: true }).inputValue(), '')
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600))
      await page.locator('.restore-preview').scrollIntoViewIfNeeded(); await captureTestPage(app, page, path.join(f.folder, 'restore-preview.png'))
      assert.equal(await page.locator('.page-container').evaluate(element => element.scrollWidth > element.clientWidth + 1), false)
    }
    const before = await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents, original = contents.reload.bind(contents)
      globalThis.__m1ReleaseReload = () => { contents.reload = original; original() }
      globalThis.__m1ReloadRequested = false; contents.reload = () => { globalThis.__m1ReloadRequested = true }
      return __m1TestDocuments.snapshot()
    })
    await page.getByRole('checkbox', { name: '我已了解：这会整体替换本机资料，原件将另行保留。', exact: true }).check()
    await page.getByRole('button', { name: '恢复这份备份', exact: true }).click()
    const until = Date.now() + 25000
    while (!(await app.evaluate(() => globalThis.__m1ReloadRequested)) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(await app.evaluate(() => globalThis.__m1ReloadRequested), true, await page.locator('.restore-panel').innerText())
    const stale = await page.evaluate(() => window.electronAPI.local.request({ method: 'PUT', url: '/local/settings', data: { nickname: '不应保存的旧页面' } }))
    assert.equal(stale.ok, false); assert.equal(stale.code, 'STALE_SESSION')
    const files = await fs.readdir(path.join(f.root, 'restore-history')); assert.equal(files.length, 2)
    const audit = (await Promise.all(files.map(file => fs.readFile(path.join(f.root, 'restore-history', file), 'utf8')))).join('')
    for (const secret of ['PRIVATE-', before.documentId, before.leaseId, f.root, f.manifestPath, '"token"']) assert.equal(audit.includes(secret), false)
    await app.evaluate(() => globalThis.__m1ReleaseReload())
    await page.getByRole('heading', { name: '设置', exact: true }).waitFor()
    await page.waitForFunction(name => document.getElementById('personal-name')?.value === name, '恢复样本' + seed)
    const after = await app.evaluate(() => __m1TestDocuments.snapshot())
    assert.notEqual(after.documentId, before.documentId); assert.notEqual(after.leaseId, before.leaseId)
    const state = (await page.evaluate(() => window.electronAPI.learning.getState())).data
    assert.equal(state.revision, 0); assert.equal(state.config.ready, false); assert.equal(state.config.hasKey, false)
    assert.equal(digest(state.tasks.map(task => [task.id, task.completed])), digest(f.input.learning.tasks.map(task => [task.id, task.completed])))
    await page.getByText('上次恢复已切换资料，当前页面已重新读取。', { exact: true }).waitFor()
    assert.deepEqual(await originalBytes(f.root), original)
    const hidden = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused()))
    assert.equal(hidden, true); assert.deepEqual(errors, []); assert.deepEqual(network, [])
    report.cases.push({ scale, seed, bad: bad || false, profile: f.folder, previewReadOnly: true, clickedRestoreThroughIPC: true, selectorStubOnly: true, staleOldWriteRejected: true, fullReload: true, lowRevisionAccepted: true, unsavedNicknameAndKeyProtected: scale === 'small' && !bad, auditRedacted: true, originalBytesPreserved: true, hidden, rendererErrors: errors, rendererRequests: network })
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completedCases: report.cases.length, expectedCases: report.expectedCases, scale, bad: bad || false }))
    await close()
  }
  report.completed = true; report.passed = report.cases.length === report.expectedCases
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completed: true, passed: true }))
}
main().catch(async error => { console.error(error); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } }).finally(close)
