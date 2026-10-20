// Real hidden Electron main termination/relaunch. Native selection is a stub;
// excluded utility/worker bootstraps only add awaited existing checkpoints.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { fixture, originalBytes } = require('./m1-restore-process-helper.cjs')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const { prepareRestoreCandidate } = require('../electron/restore-candidate')
const { validateBackupStates } = require('../electron/restore-input')
const { createGenerationRepository } = require('../electron/generation-store')
const { POINTS } = require('./m1-restore-crash-hook.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app, report, reportPath, ownedUtilityPid = null
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
function alive(pid) { try { process.kill(pid, 0); return true } catch (error) { if (error.code === 'ESRCH') return false; throw error } }
async function waitUntil(probe, ms, label) {
  const deadline = Date.now() + ms
  do { const value = await probe(); if (value) return value; await delay(25) } while (Date.now() < deadline)
  throw Error('Timed out: ' + label)
}
async function close() {
  if (app) {
    await app.evaluate(async ({ app, BrowserWindow }) => { await globalThis.__m1TestMainRestoreController?.dispose().catch(() => {}); for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
    await app.close().catch(() => {}); app = null
  }
  // Only the exact utility PID retained from this test's own transport. This is
  // failure cleanup, never evidence that the production watchdog converged.
  if (ownedUtilityPid && alive(ownedUtilityPid)) process.kill(ownedUtilityPid, 'SIGKILL')
  ownedUtilityPid = null
}
async function launch(profile, instrumented) {
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, instrumented ? 'electron-restore-crash-entry.cjs' : 'electron-test-entry.cjs')], env })
  await app.context().setOffline(true)
  const page = await app.firstWindow(); page.setDefaultTimeout(20000)
  const errors = [], network = []
  page.on('pageerror', error => errors.push(error.message)); app.context().on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()) })
  await page.waitForFunction(() => Boolean(window.electronAPI?.restore))
  await page.getByRole('link', { name: '设置', exact: true }).click(); await page.getByRole('heading', { name: '从备份恢复', exact: true }).waitFor()
  return { page, errors, network }
}
async function checkHidden() { assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true) }
async function rawCopies(rootPath, expectComplete, expectExists) {
  const folders = (await fs.readdir(path.join(rootPath, 'backups'))).filter(name => /^restore-before-[a-f0-9-]{36}$/.test(name))
  assert.equal(folders.length, expectExists ? 1 : 0)
  let verified = 0
  for (const folder of folders) {
    let manifest
    try { manifest = JSON.parse(await fs.readFile(path.join(rootPath, 'backups', folder, 'raw-manifest.json'), 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (!expectComplete) { assert.equal(manifest, undefined); continue }
    assert.equal(manifest.complete, true)
    for (const entry of manifest.layout.files.filter(row => row.exists)) {
      assert.match(entry.path, /^(?:active\.json|restore-running\.json|(?:generations\/[a-f0-9-]{36}\/)?(?:ready\.json|notes(?:\.previous)?\.json|learning\/learning\.json(?:\.previous|\.v1-backup)?))$/)
      const bytes = await fs.readFile(path.join(rootPath, 'backups', folder, ...entry.path.split('/')))
      assert.equal(bytes.length, entry.bytes); assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), entry.sha256); verified++
    }
  }
  return verified
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-restore-main-crash-')); reportPath = path.join(directory, 'report.json')
  const quick = process.argv.includes('--quick')
  const groups = quick ? [['small', 202, false]] : [['empty', 101, false], ['small', 202, false], ['long', 101, false], ['target', 101, false], ['target', 202, false], ['target', 303, false], ['small', 404, true], ['small', 505, 'notes']]
  const points = quick ? ['audit-request-synced'] : POINTS
  report = { protocol: 'm1-restore-main-crash/1', scope: 'Actual hidden Electron UI→trusted restore IPC→real utility/limited thread→main SIGKILL→new Electron process; test-only awaited checkpoint wrappers and native selection stub, no foreground/native/ASAR or hardware power-loss acceptance', testedAt: new Date().toISOString(), quick, expectedCases: groups.length * points.length, completed: false, passed: false, m1Passed: false, sourceHashes: {}, cases: [] }
  const sources = ['electron/main.js', 'electron/preload.js', 'electron/document-session.js', 'electron/restore-flow.js', 'electron/restore-audit.js', 'electron/data-coordinator.js', 'electron/generation-store.js', 'electron/raw-preservation.js', 'electron/restore-controller.js', 'electron/restore-process.js', 'electron/restore-host.js', 'electron/restore-worker.js', 'electron/restore-running.js', 'electron/restore-input.js', 'electron/restore-candidate.js', 'electron/local-store.js', 'electron/learning.js', 'electron/learning-policy.js', 'electron/learning-guards.js', 'electron/atomic-file.js', 'scripts/electron-test-entry.cjs', 'scripts/electron-restore-crash-entry.cjs', 'scripts/m1-restore-crash-hook.cjs', 'scripts/m1-restore-crash-host.cjs', 'scripts/m1-restore-crash-worker.cjs', 'scripts/m1-restore-main-crash.cjs', 'scripts/m1-restore-process-helper.cjs', 'scripts/m1-fixtures.cjs', 'src/components/RestorePanel.vue', 'src/views/LocalSettings.vue', 'src/components/AISettings.vue', 'src/api/restore.js', 'dist/index.html']
  sources.push('electron/restore-history.js')
  for (const file of await fs.readdir(path.join(root, 'dist/assets'))) if (/\.(js|css)$/.test(file)) sources.push('dist/assets/' + file)
  for (const file of sources) report.sourceHashes[file] = digest(await fs.readFile(path.join(root, file), 'utf8'))
  for (const [scale, seed, bad] of groups) for (const point of points) {
    const f = await fixture({ scale, seed, bad: bad === true, change: input => { input.notes.settings.nickname = '恢复样本' + seed; input.learning.revision = 0; Object.assign(input.learning.config, { model: 'PRIVATE-MODEL', encryptedKey: 'PRIVATE-KEY' }) } })
    const old = makeCorpus({ scale, seed: 909 }); old.notes.settings.nickname = '旧资料909'
    await fs.writeFile(path.join(f.root, 'notes.json'), bad === 'notes' ? '{BAD-NOTES' : JSON.stringify(old.notes)); await fs.writeFile(path.join(f.root, 'learning/learning.json'), JSON.stringify(old.learning))
    await fs.mkdir(path.join(f.root, 'backups')); const independent = path.join(f.root, 'backups', 'user-independent.txt'); await fs.writeFile(independent, 'SYNTHETIC-INDEPENDENT-BACKUP')
    await fs.writeFile(path.join(f.folder, 'crash-control.json'), JSON.stringify({ version: 1, point }))
    const originals = await originalBytes(f.root), pointerBefore = await fs.readFile(path.join(f.root, 'active.json')).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    report.inFlight = { scale, seed, bad: bad || false, point, profile: f.folder }; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    const initial = await launch(f.folder, true); await checkHidden()
    await app.evaluate((_, file) => { globalThis.__m1TestOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, f.manifestPath)
    await initial.page.getByRole('button', { name: '选择备份', exact: true }).click(); await initial.page.getByLabel('恢复备份预览', { exact: true }).waitFor()
    await initial.page.getByRole('checkbox', { name: '我已了解：这会整体替换本机资料，原件将另行保留。', exact: true }).check()
    await initial.page.getByRole('button', { name: '恢复这份备份', exact: true }).click()
    const gate = await waitUntil(async () => { try { return JSON.parse(await fs.readFile(path.join(f.folder, 'crash-gate.json'), 'utf8')) } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error } }, 30000, 'awaited checkpoint ' + point)
    assert.equal(gate.point, point); assert.equal(gate.version, 1)
    const launcherPid = app.process().pid, mainPid = await app.evaluate(() => process.pid), utilityPid = await app.evaluate(() => __m1CrashUtilityPid())
    report.inFlight = { ...report.inFlight, gate, launcherPid, mainPid, utilityPid }; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    assert.equal(Number.isSafeInteger(utilityPid), true); assert.notEqual(mainPid, utilityPid)
    assert.equal(gate.processPid, point.startsWith('audit-') ? mainPid : utilityPid); ownedUtilityPid = utilityPid
    await checkHidden(); assert.deepEqual(initial.errors, []); assert.deepEqual(initial.network, [])
    const nativeEvents = await app.evaluate(() => __m1BackgroundEvents)
    assert.equal(nativeEvents.includes('native-open-stubbed'), true)
    assert.equal(nativeEvents.some(value => /external-|native-message|test-reload-discard/.test(value)), false)
    const doomed = app, child = app.process(), terminated = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
    process.kill(mainPid, 'SIGKILL')
    await waitUntil(() => !alive(mainPid), 10000, 'actual Electron main exit')
    let exitTimer, exit
    try { exit = await Promise.race([terminated, new Promise((_, reject) => { exitTimer = setTimeout(() => reject(Error('Test launcher did not exit with its main')), 10000) })]) }
    finally { clearTimeout(exitTimer) }
    assert.notEqual(exit.code, 0); app = null; await doomed.close().catch(() => {})
    await waitUntil(() => !alive(utilityPid), 15000, 'production utility parent-loss exit'); ownedUtilityPid = null
    const fresh = await launch(f.folder, false), newMainPid = await app.evaluate(() => process.pid)
    assert.notEqual(newMainPid, mainPid); await checkHidden()
    const switched = ['switched', 'verified', 'audit-result-synced'].includes(point), expectedPhase = !switched && bad ? 'recovery' : 'ready'
    const observed = await app.evaluate(() => __m1TestCoordinator.status())
    assert.equal(observed.phase, expectedPhase)
    let actualPair
    if (expectedPhase === 'ready') {
      const active = await createGenerationRepository(f.root).readActive()
      actualPair = active.kind === 'legacy' ? validateBackupStates(JSON.parse(await fs.readFile(path.join(f.root, 'notes.json'), 'utf8')), JSON.parse(await fs.readFile(path.join(f.root, 'learning/learning.json'), 'utf8'))) : active
      const expected = switched ? prepareRestoreCandidate(f.input) : validateBackupStates(old.notes, old.learning)
      assert.equal(digest(actualPair.notes), digest(expected.notes)); assert.equal(digest(actualPair.learning), digest(expected.learning))
      await fresh.page.waitForFunction(name => document.getElementById('personal-name')?.value === name, switched ? '恢复样本' + seed : '旧资料909')
      const state = await fresh.page.evaluate(() => window.electronAPI.learning.getState())
      assert.equal(state.ok, true)
      if (switched) { assert.equal(state.data.revision, 0); assert.equal(state.data.config.ready, false); assert.equal(state.data.config.hasKey, false) }
      else assert.equal(observed.epoch, 'legacy')
    } else {
      assert.equal((await fresh.page.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/diary/list' }))).code, 'STORAGE_UNAVAILABLE')
      if (bad === true) assert.deepEqual(await fs.readFile(path.join(f.root, 'active.json')), pointerBefore)
    }
    assert.deepEqual(await originalBytes(f.root), originals); assert.equal(await fs.readFile(independent, 'utf8'), 'SYNTHETIC-INDEPENDENT-BACKUP')
    const rawCount = await rawCopies(f.root, POINTS.indexOf(point) >= 2, point !== 'audit-request-synced')
    const auditFiles = await fs.readdir(path.join(f.root, 'restore-history')); assert.equal(auditFiles.length, point === 'audit-result-synced' ? 2 : 1)
    const audit = (await Promise.all(auditFiles.map(file => fs.readFile(path.join(f.root, 'restore-history', file), 'utf8')))).join('')
    for (const value of ['PRIVATE-', f.root, f.manifestPath, '"token"', 'documentId', 'leaseId']) assert.equal(audit.includes(value), false)
    const status = await fresh.page.evaluate(() => window.electronAPI.restore.status())
    assert.equal(status.ok, true)
    assert.equal(status.data.lastOutcome?.committed, point === 'audit-result-synced' ? true : 'unknown', 'Restart must not silently lose an interrupted confirmation or guess its outcome')
    await fresh.page.locator('.restore-history').waitFor()
    assert.deepEqual(fresh.errors, []); assert.deepEqual(fresh.network, [])
    report.cases.push({ scale, seed, bad: bad || false, point, profile: f.folder, gate, mainPid, utilityPid, newMainPid, mainExit: exit, utilityExitedWithoutTestKill: true, expected: switched ? 'new' : 'old', phase: observed.phase, notesHash: actualPair ? digest(actualPair.notes) : null, learningHash: actualPair ? digest(actualPair.learning) : null, originalBytesPreserved: true, independentBackupPreserved: true, rawCopiesVerified: rawCount, wholeBatch: true, restartOutcome: status.data.lastOutcome.committed, hidden: true, nativeSelectionStub: true })
    delete report.inFlight; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ reportPath, completedCases: report.cases.length, expectedCases: report.expectedCases, scale, seed, point })); await close()
  }
  report.completed = true; report.passed = report.cases.length === report.expectedCases
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completed: true, passed: report.passed }))
}
main().catch(async error => { console.error(error); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } }).finally(close)
