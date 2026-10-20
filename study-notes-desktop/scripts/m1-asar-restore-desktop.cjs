const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const { fixture, originalBytes } = require('./m1-restore-process-helper.cjs')
const { digest } = require('./m1-fixtures.cjs')
const { createGenerationRepository } = require('../electron/generation-store')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
let app, report, reportPath
async function close() {
  if (!app) return
  const pid = await app.evaluate(() => __m1ASAR.pid).catch(() => null)
  await app.evaluate(async ({ app, BrowserWindow }) => { await globalThis.__m1ASARController?.dispose().catch(() => {}); for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
  await app.close().catch(() => {})
  if (pid) {
    const until = Date.now() + 5000
    for (;;) {
      try { process.kill(pid, 0) } catch (error) { if (error.code === 'ESRCH') break; throw error }
      assert.ok(Date.now() < until, 'Previous actual Electron main PID has not exited')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }
  app = null
}
async function launch(profile, staticPath) {
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile, STUDY_NOTES_ASAR_REPORT: staticPath }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'm1-asar-test-entry.cjs')], env, timeout: 20000 })
  await app.context().setOffline(true)
  const page = await app.firstWindow(); page.setDefaultTimeout(15000)
  const errors = [], network = []; page.on('pageerror', error => errors.push(error.message)); app.context().on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()) })
  await page.waitForFunction(() => Boolean(window.electronAPI?.restore))
  return { page, errors, network }
}
async function inspect(asar, page) {
  const value = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    return { ...__m1ASAR, hidden: BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused()), url: window.webContents.getURL(), loadedModules: __m1ASARLoadedModules() }
  })
  const cdp = await app.context().newCDPSession(page), scripts = []
  cdp.on('Debugger.scriptParsed', script => { assert.ok(scripts.length < 2000); scripts.push(script) })
  try {
    await cdp.send('Debugger.enable')
    const expected = path.join(asar, 'electron/preload.js'), matches = scripts.filter(script => {
      try { return (script.url.startsWith('file:') ? fileURLToPath(script.url) : path.isAbsolute(script.url) ? path.normalize(script.url) : null) === expected } catch { return false }
    })
    value.preloadScripts = []
    for (const script of matches) {
      const source = await cdp.send('Debugger.getScriptSource', { scriptId: script.scriptId })
      value.preloadScripts.push({ url: script.url, sourceHash: sha(source.scriptSource) })
    }
    report.lastInspection = value
    assert.ok(matches.length > 0, 'No actual candidate preload script observed by CDP')
    for (const script of value.preloadScripts) assert.equal(script.sourceHash, report.sourceHashes['electron/preload.js'], 'Executed preload source differs from candidate')
  } finally { await cdp.detach() }
  assert.equal(value.hidden, true); assert.equal(value.isPackaged, false); assert.equal(value.runtime.electron, '44.8.0'); assert.equal(value.fetchCalls, 0)
  assert.equal(value.asar, asar)
  assert.equal(fileURLToPath(value.url).split('#')[0], path.join(asar, 'dist/index.html'))
  assert.ok(value.loadedModules.includes(path.join(asar, 'electron/main.js')))
  assert.equal(value.loadedModules.some(file => file.startsWith(path.join(root, 'electron') + path.sep)), false, 'No source business module fallback')
  return value
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-asar-restore-')); reportPath = path.join(directory, 'report.json')
  const selected = await loadCandidate(process.argv.slice(2)), { staticPath, staticBytes, candidate } = selected
  assert.equal(candidate.passed, true); assert.equal(sha(await fs.readFile(candidate.asar.path)), candidate.asar.sha256)
  const quick = selected.quick, groups = quick ? [['small', 202, false]] : [['empty', 101, false], ['small', 202, false], ['long', 101, false], ['target', 101, false], ['target', 202, false], ['target', 303, false], ['small', 404, true], ['small', 505, 'notes']]
  report = { protocol: 'm1-asar-restore/1', testedAt: new Date().toISOString(), driverPid: process.pid, scope: 'Hidden development Electron loads validated ASAR main/preload/page/utility and fixed worker path; app.isPackaged=false; native selection/fetch stubs; not exe/native/foreground or M1 acceptance', quick, staticPath, staticReportHash: sha(staticBytes), asar: candidate.asar, expectedCases: groups.length, passed: false, completed: false, m1Passed: false, cases: [], sourceHashAlgorithm: 'sha256-bytes', provenance: selected.provenance, sourceHashes: { ...selected.currentSourceHashes } }
  for (const file of ['scripts/m1-asar-test-entry.cjs', 'scripts/m1-asar-restore-desktop.cjs', 'scripts/m1-restore-process-helper.cjs', 'scripts/m1-fixtures.cjs']) report.sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  for (const [file, expected] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), expected, file)
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  for (const [scale, seed, bad] of groups) {
    const f = await fixture({ scale, seed, bad: bad === true, change: input => { input.notes.settings.nickname = 'ASAR恢复样本' + seed; input.learning.revision = 0; Object.assign(input.learning.config, { model: 'PRIVATE-ASAR-MODEL', encryptedKey: 'PRIVATE-ASAR-KEY' }) } })
    if (bad === 'notes') await fs.writeFile(path.join(f.root, 'notes.json'), '{BAD-NOTES')
    const original = await originalBytes(f.root), listing = await fs.readdir(f.root)
    const backupPaths = [f.manifestPath, f.notesPath, f.learningPath], backupHashes = await Promise.all(backupPaths.map(async file => sha(await fs.readFile(file))))
    report.currentAttempt = { scale, seed, bad: bad || false, profile: f.folder }; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    const { page, errors, network } = await launch(f.folder, staticPath)
    await page.getByRole('link', { name: '设置', exact: true }).click(); await page.getByRole('heading', { name: '从备份恢复', exact: true }).waitFor()
    await inspect(candidate.asar.path, page)
    await app.evaluate((_, file) => { globalThis.__m1TestOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, f.manifestPath)
    await page.getByRole('button', { name: '选择备份', exact: true }).click()
    await page.getByLabel('恢复备份预览', { exact: true }).waitFor()
    assert.equal(await page.locator('.restore-counts dd').first().innerText(), String(f.input.notes.diaries.length))
    assert.deepEqual(await originalBytes(f.root), original); assert.deepEqual(await fs.readdir(f.root), listing)
    const before = await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents, reload = contents.reload.bind(contents)
      globalThis.__m1ASARReleaseReload = () => { contents.reload = reload; reload() }; globalThis.__m1ASARReloadRequested = false; contents.reload = () => { globalThis.__m1ASARReloadRequested = true }
      return __m1ASARDocuments.snapshot()
    })
    await page.getByRole('checkbox', { name: '我已了解：这会整体替换本机资料，原件将另行保留。', exact: true }).check()
    await page.getByRole('button', { name: '恢复这份备份', exact: true }).click()
    const until = Date.now() + 25000
    while (!(await app.evaluate(() => globalThis.__m1ASARReloadRequested)) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(await app.evaluate(() => globalThis.__m1ASARReloadRequested), true, await page.locator('.restore-panel').innerText())
    const stale = await page.evaluate(() => window.electronAPI.local.request({ method: 'PUT', url: '/local/settings', data: { nickname: '不应保存的旧页面' } }))
    assert.equal(stale.ok, false); assert.equal(stale.code, 'STALE_SESSION')
    const auditNames = await fs.readdir(path.join(f.root, 'restore-history')); assert.equal(auditNames.length, 2)
    const rawFolders = (await fs.readdir(path.join(f.root, 'backups'))).filter(name => /^restore-before-[a-f0-9-]{36}$/.test(name)); assert.equal(rawFolders.length, 1)
    const rawManifest = JSON.parse(await fs.readFile(path.join(f.root, 'backups', rawFolders[0], 'raw-manifest.json')))
    assert.equal(rawManifest.version, 2); assert.equal(rawManifest.identityVersion, 'exact-stat/1'); assert.match(rawManifest.layout.rootIdentity.ino, /^\d+$/)
    const audit = (await Promise.all(auditNames.map(file => fs.readFile(path.join(f.root, 'restore-history', file), 'utf8')))).join('')
    for (const secret of ['PRIVATE-', before.documentId, before.leaseId, f.root, f.manifestPath, '"token"']) assert.equal(audit.includes(secret), false)
    await app.evaluate(() => globalThis.__m1ASARReleaseReload())
    await page.getByRole('heading', { name: '设置', exact: true }).waitFor(); await page.waitForFunction(name => document.getElementById('personal-name')?.value === name, 'ASAR恢复样本' + seed)
    const state = (await page.evaluate(() => window.electronAPI.learning.getState())).data
    assert.equal(state.revision, 0); assert.equal(state.config.ready, false); assert.equal(state.config.hasKey, false)
    assert.equal(digest(state.tasks.map(task => [task.id, task.completed])), digest(f.input.learning.tasks.map(task => [task.id, task.completed])))
    const stored = await createGenerationRepository(f.root).readActive()
    assert.equal(stored.kind, 'generation'); assert.equal(digest(stored.notes), digest(f.input.notes), 'Restored notes differ from the complete backup')
    assert.equal(digest(stored.learning.tasks), digest(f.input.learning.tasks), 'Manual task fields or historical states changed')
    assert.equal(stored.learning.config.encryptedKey, ''); assert.equal(stored.learning.pending, null)
    const after = await app.evaluate(() => __m1ASARDocuments.snapshot()); assert.notEqual(after.documentId, before.documentId); assert.notEqual(after.leaseId, before.leaseId)
    const runtime = await inspect(candidate.asar.path, page)
    assert.ok(runtime.utility.length > 0); assert.ok(runtime.utility.every(child => child.pid > 0 && child.exited && child.file === path.join(candidate.asar.path, 'electron/restore-host.js')))
    assert.deepEqual(errors, []); assert.deepEqual(network, []); assert.deepEqual(await originalBytes(f.root), original)
    assert.deepEqual(await Promise.all(backupPaths.map(async file => sha(await fs.readFile(file)))), backupHashes)
    await close()
    const restarted = await launch(f.folder, staticPath); await restarted.page.getByRole('link', { name: '设置', exact: true }).click()
    await restarted.page.waitForFunction(name => document.getElementById('personal-name')?.value === name, 'ASAR恢复样本' + seed)
    const readback = (await restarted.page.evaluate(() => window.electronAPI.learning.getState())).data
    assert.equal(digest(readback.tasks), digest(state.tasks)); assert.equal(readback.config.ready, false); assert.equal(readback.config.hasKey, false)
    const restartRuntime = await inspect(candidate.asar.path, restarted.page); assert.equal(restartRuntime.utility.length, 0); assert.deepEqual(restarted.errors, []); assert.deepEqual(restarted.network, [])
    assert.notEqual(restartRuntime.pid, runtime.pid)
    const reloaded = await createGenerationRepository(f.root).readActive()
    assert.equal(digest(reloaded.notes), digest(f.input.notes)); assert.equal(digest(reloaded.learning.tasks), digest(f.input.learning.tasks))
    assert.deepEqual(await Promise.all(backupPaths.map(async file => sha(await fs.readFile(file)))), backupHashes)
    assert.deepEqual(await originalBytes(f.root), original)
    report.cases.push({ scale, seed, bad: bad || false, profile: f.folder, inputFingerprint: digest([f.input.notes, f.input.learning]), previewReadOnly: true, oldOriginalsPreserved: true, independentBackupsUnchanged: true, allNotesAndManualTaskFieldsMatch: true, staleSessionRejected: true, auditRedacted: true, userIPCRestore: true, fullReload: true, freshProcessReadback: true, oldMainPIDExitedBeforeRestart: true, runtime, restartRuntime, rendererErrors: errors, rendererRequests: network })
    delete report.lastInspection
    delete report.currentAttempt; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completedCases: report.cases.length, expectedCases: groups.length, scale, bad: bad || false }))
    await close()
  }
  for (const [file, expected] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), expected, file)
  assert.equal(sha(await fs.readFile(candidate.asar.path)), candidate.asar.sha256); assert.equal(sha(await fs.readFile(staticPath)), report.staticReportHash)
  const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar'), formalStat = await fs.stat(formal)
  assert.equal(sha(await fs.readFile(formal)), candidate.formalBefore.sha256); assert.equal(formalStat.size, candidate.formalBefore.size); assert.equal(formalStat.mtimeMs, candidate.formalBefore.mtimeMs)
  report.completed = true; report.passed = report.cases.length === groups.length; report.formalUnchanged = true
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: report.passed, completedCases: report.cases.length }))
}
main().catch(async error => {
  console.error(error.message); process.exitCode = 1
  if (report) { report.error = error.message; if (app) report.failureRuntime = await app.evaluate(() => globalThis.__m1ASAR).catch(() => null); await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) }
}).finally(close)
