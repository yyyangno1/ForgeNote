// Hidden real-main termination with excluded gates around actual ASAR business.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { createHash } = require('node:crypto'), { fileURLToPath } = require('node:url')
const { fixture, originalBytes } = require('./m1-restore-process-helper.cjs')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const { prepareRestoreCandidate } = require('../electron/restore-candidate')
const { validateBackupStates } = require('../electron/restore-input')
const { createGenerationRepository } = require('../electron/generation-store')
const { POINTS } = require('./m1-restore-crash-hook.cjs')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex'), delay = ms => new Promise(resolve => setTimeout(resolve, ms))
let app, report, reportPath
function alive(pid) { try { process.kill(pid, 0); return true } catch (error) { if (error.code === 'ESRCH') return false; throw error } }
async function wait(probe, ms, label) {
  const end = Date.now() + ms
  do { const value = await probe(); if (value) return value; await delay(25) } while (Date.now() < end)
  throw Error('Timed out: ' + label)
}
async function close() {
  if (!app) return
  const pid = await app.evaluate(() => process.pid).catch(() => null)
  await app.evaluate(async ({ app, BrowserWindow }) => { await globalThis.__m1ASARController?.dispose().catch(() => {}); for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
  await app.close().catch(() => {}); app = null
  if (pid) await wait(() => !alive(pid), 5000, 'owned main cleanup exit')
}
async function launch(profile, instrumented, staticPath) {
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile, STUDY_NOTES_ASAR_REPORT: staticPath }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, instrumented ? 'm1-asar-crash-entry.cjs' : 'm1-asar-test-entry.cjs')], env, timeout: 20000 })
  await app.context().setOffline(true)
  const page = await app.firstWindow(); page.setDefaultTimeout(20000)
  const errors = [], network = []
  page.on('pageerror', error => errors.push(error.message)); app.context().on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()) })
  await page.waitForFunction(() => Boolean(window.electronAPI?.restore))
  await page.getByRole('link', { name: '设置', exact: true }).click(); await page.getByRole('heading', { name: '从备份恢复', exact: true }).waitFor()
  return { page, errors, network }
}
function moduleScope(value, asar) {
  assert.equal(value.asar, asar); assert.equal(value.asarHash, report.asar.sha256)
  assert.equal(value.reportHash, report.staticReportHash)
  assert.equal(value.loadedBusiness.some(file => file.startsWith(path.join(root, 'electron') + path.sep)), false)
}
async function inspect(page) {
  const runtime = await app.evaluate(({ BrowserWindow }) => ({ ...__m1ASAR, loadedBusiness: __m1ASARLoadedModules(), hidden: BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused()), url: BrowserWindow.getAllWindows()[0].webContents.getURL(), crash: globalThis.__m1ASARCrash || null }))
  moduleScope(runtime, report.asar.path)
  assert.ok(runtime.loadedBusiness.includes(path.join(report.asar.path, 'electron/main.js')))
  assert.equal(runtime.hidden, true); assert.equal(runtime.isPackaged, false); assert.equal(runtime.runtime.electron, '44.8.0'); assert.equal(runtime.fetchCalls, 0)
  assert.equal(fileURLToPath(runtime.url).split('#')[0], path.join(report.asar.path, 'dist/index.html'))
  const cdp = await app.context().newCDPSession(page), scripts = []
  cdp.on('Debugger.scriptParsed', value => { assert.ok(scripts.length < 2000); scripts.push(value) })
  try {
    await cdp.send('Debugger.enable'); runtime.preload = []
    for (const value of scripts) {
      let file
      try { file = value.url.startsWith('file:') ? fileURLToPath(value.url) : path.isAbsolute(value.url) ? path.normalize(value.url) : null } catch { continue }
      if (file !== path.join(report.asar.path, 'electron/preload.js')) continue
      const source = await cdp.send('Debugger.getScriptSource', { scriptId: value.scriptId })
      const sourceHash = sha(source.scriptSource); assert.equal(sourceHash, report.sourceHashes['electron/preload.js']); runtime.preload.push({ file, sourceHash })
    }
    assert.ok(runtime.preload.length > 0)
  } finally { await cdp.detach() }
  return runtime
}
async function rawCopies(dataRoot, complete, exists) {
  const folders = (await fs.readdir(path.join(dataRoot, 'backups'))).filter(name => /^restore-before-[a-f0-9-]{36}$/.test(name))
  assert.equal(folders.length, exists ? 1 : 0)
  let count = 0
  for (const folder of folders) {
    let manifest
    try { manifest = JSON.parse(await fs.readFile(path.join(dataRoot, 'backups', folder, 'raw-manifest.json'), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (!complete) { assert.equal(manifest, undefined); continue }
    assert.equal(manifest.complete, true)
    assert.equal(manifest.version, 2); assert.equal(manifest.identityVersion, 'exact-stat/1'); assert.match(manifest.layout.rootIdentity.ino, /^\d+$/)
    for (const entry of manifest.layout.files.filter(value => value.exists)) {
      assert.match(entry.path, /^(?:active\.json|restore-running\.json|(?:generations\/[a-f0-9-]{36}\/)?(?:ready\.json|notes(?:\.previous)?\.json|learning\/learning\.json(?:\.previous|\.v1-backup)?))$/)
      const bytes = await fs.readFile(path.join(dataRoot, 'backups', folder, ...entry.path.split('/')))
      assert.equal(bytes.length, entry.bytes); assert.equal(sha(bytes), entry.sha256); count++
      if (['notes.json', 'learning/learning.json'].includes(entry.path)) assert.deepEqual(bytes, await fs.readFile(path.join(dataRoot, ...entry.path.split('/'))), 'Complete raw copy must match the protected old business original')
    }
  }
  return count
}
async function persist() { await fs.writeFile(reportPath, JSON.stringify(report, null, 2)) }
async function verifyFiles(candidate, staticPath) {
  for (const [file, expected] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), expected, file)
  assert.equal(sha(await fs.readFile(candidate.asar.path)), candidate.asar.sha256)
  assert.equal(sha(await fs.readFile(staticPath)), report.staticReportHash)
  const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar'), stat = await fs.stat(formal)
  assert.equal(sha(await fs.readFile(formal)), candidate.formalBefore.sha256); assert.equal(stat.size, candidate.formalBefore.size); assert.equal(stat.mtimeMs, candidate.formalBefore.mtimeMs)
  const exe = path.join(path.dirname(path.dirname(candidate.asar.path)), '学习记事本.exe')
  const exeStat = await fs.stat(exe)
  assert.equal(sha(await fs.readFile(exe)), candidate.runtime.candidateExe.sha256)
  assert.equal(exeStat.size, candidate.runtime.candidateExe.size); assert.equal(exeStat.mtimeMs, candidate.runtime.candidateExe.mtimeMs)
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-asar-main-crash-')); reportPath = path.join(directory, 'report.json')
  const selected = await loadCandidate(process.argv.slice(2)), { staticPath, staticBytes, candidate } = selected
  assert.equal(candidate.passed, true); assert.equal(candidate.completed, true)
  const quick = selected.quick, groups = quick ? [['small', 202, false]] : [['empty', 101, false], ['small', 202, false], ['long', 101, false], ['target', 101, false], ['target', 202, false], ['target', 303, false], ['small', 404, true], ['small', 505, 'notes']]
  const points = quick ? ['audit-request-synced', 'before-switch', 'switched'] : POINTS
  report = { protocol: 'm1-asar-main-crash/1', driverPid: process.pid, testedAt: new Date().toISOString(), scope: 'Actual ASAR main/preload/host/worker modules via excluded checkpoint bootstraps; hidden development Electron isPackaged=false; real main SIGKILL/restart; native selection stub, not uninstrumented ASAR fork, candidate exe, foreground or power-loss acceptance', quick, staticPath, staticReportHash: sha(staticBytes), asar: candidate.asar, expectedCases: groups.length * points.length, completed: false, passed: false, m1Passed: false, sourceHashAlgorithm: 'sha256-bytes', provenance: selected.provenance, sourceHashes: { ...selected.currentSourceHashes }, cases: [] }
  for (const file of ['m1-asar-crash-context.cjs', 'm1-asar-crash-entry.cjs', 'm1-asar-crash-host.cjs', 'm1-asar-crash-worker.cjs', 'm1-asar-main-crash.cjs', 'm1-restore-crash-hook.cjs']) report.sourceHashes['scripts/' + file] = sha(await fs.readFile(path.join(__dirname, file)))
  await verifyFiles(candidate, staticPath); await persist()
  for (const [scale, seed, bad] of groups) for (const point of points) {
    const f = await fixture({ scale, seed, bad: bad === true, change: input => { input.notes.settings.nickname = 'ASAR恢复样本' + seed; input.learning.revision = 0; Object.assign(input.learning.config, { model: 'PRIVATE-ASAR-MODEL', encryptedKey: 'PRIVATE-ASAR-KEY' }) } })
    const old = makeCorpus({ scale, seed: 909 }); old.notes.settings.nickname = '旧资料909'
    await fs.writeFile(path.join(f.root, 'notes.json'), bad === 'notes' ? '{BAD-NOTES' : JSON.stringify(old.notes)); await fs.writeFile(path.join(f.root, 'learning/learning.json'), JSON.stringify(old.learning))
    await fs.mkdir(path.join(f.root, 'backups')); const independent = path.join(f.root, 'backups/user-independent.txt'); await fs.writeFile(independent, 'SYNTHETIC-INDEPENDENT-BACKUP')
    await fs.writeFile(path.join(f.folder, 'crash-control.json'), JSON.stringify({ version: 1, point }))
    const originals = await originalBytes(f.root), backups = [f.manifestPath, f.notesPath, f.learningPath], backupHashes = await Promise.all(backups.map(async file => sha(await fs.readFile(file))))
    const pointerBefore = await fs.readFile(path.join(f.root, 'active.json')).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    report.inFlight = { scale, seed, bad: bad || false, point, profile: f.folder }; await persist()
    const initial = await launch(f.folder, true, staticPath), runtime = await inspect(initial.page)
    await app.evaluate((_, file) => { globalThis.__m1TestOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, f.manifestPath)
    await initial.page.getByRole('button', { name: '选择备份', exact: true }).click(); await initial.page.getByLabel('恢复备份预览', { exact: true }).waitFor()
    await initial.page.getByRole('checkbox', { name: '我已了解：这会整体替换本机资料，原件将另行保留。', exact: true }).check()
    await initial.page.getByRole('button', { name: '恢复这份备份', exact: true }).click()
    const gate = await wait(async () => { try { return JSON.parse(await fs.readFile(path.join(f.folder, 'crash-gate.json'), 'utf8')) } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error } }, 30000, 'awaited ASAR checkpoint ' + point)
    assert.equal(gate.point, point); assert.equal(gate.version, 1); moduleScope(gate, candidate.asar.path)
    const live = await app.evaluate(() => ({ pid: process.pid, utility: __m1ASAR.utility, crash: __m1ASARCrash, events: __m1ASAR.events, fetchCalls: __m1ASAR.fetchCalls }))
    assert.equal(live.utility.length, 1); const utilityPid = live.utility[0].pid, mainPid = live.pid
    assert.ok(Number.isSafeInteger(utilityPid) && utilityPid > 0); assert.notEqual(utilityPid, mainPid)
    assert.equal(gate.processPid, point.startsWith('audit-') ? mainPid : utilityPid)
    assert.equal(gate.threadId === 0, point.startsWith('audit-'))
    if (!point.startsWith('audit-')) for (const file of ['restore-worker.js', 'generation-store.js']) assert.ok(gate.loadedBusiness.includes(path.join(candidate.asar.path, 'electron', file)))
    const utilityProof = JSON.parse(await fs.readFile(path.join(f.folder, 'crash-utility-proof.json'), 'utf8')); moduleScope(utilityProof, candidate.asar.path)
    assert.equal(utilityProof.processPid, utilityPid); assert.ok(utilityProof.loadedBusiness.includes(path.join(candidate.asar.path, 'electron/restore-host.js')))
    assert.equal(utilityProof.requestedWorker, path.join(candidate.asar.path, 'electron/restore-worker.js'))
    assert.deepEqual(utilityProof.workerOptions, { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 } })
    assert.ok(live.events.includes('open-selection-stub')); assert.equal(live.events.some(event => /external-|message-/.test(event)), false); assert.equal(live.fetchCalls, 0)
    assert.deepEqual(initial.errors, []); assert.deepEqual(initial.network, [])
    report.inFlight = { ...report.inFlight, gate, mainPid, utilityPid, utilityProof, actualBootstrap: live.crash }; await persist()
    const child = app.process(), doomed = app, terminated = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
    assert.equal(await app.evaluate(() => process.pid), mainPid); process.kill(mainPid, 'SIGKILL')
    await wait(() => !alive(mainPid), 10000, 'actual ASAR main exit')
    let timer, exit
    try { exit = await Promise.race([terminated, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Launcher did not exit')), 10000) })]) } finally { clearTimeout(timer) }
    assert.notEqual(exit.code, 0); app = null; await doomed.close().catch(() => {})
    await wait(() => !alive(utilityPid), 15000, 'unchanged supervisor parent-loss exit')
    const fresh = await launch(f.folder, false, staticPath), restartRuntime = await inspect(fresh.page)
    assert.notEqual(restartRuntime.pid, mainPid); assert.equal(restartRuntime.utility.length, 0)
    const switched = ['switched', 'verified', 'audit-result-synced'].includes(point), phase = !switched && bad ? 'recovery' : 'ready'
    const observed = await app.evaluate(() => __m1ASARCoordinator.status()); assert.equal(observed.phase, phase)
    let actualPair
    if (phase === 'ready') {
      const active = await createGenerationRepository(f.root).readActive()
      actualPair = active.kind === 'legacy' ? validateBackupStates(JSON.parse(await fs.readFile(path.join(f.root, 'notes.json'), 'utf8')), JSON.parse(await fs.readFile(path.join(f.root, 'learning/learning.json'), 'utf8'))) : active
      const expected = switched ? prepareRestoreCandidate(f.input) : validateBackupStates(old.notes, old.learning)
      assert.equal(digest(actualPair.notes), digest(expected.notes)); assert.equal(digest(actualPair.learning), digest(expected.learning))
      await fresh.page.waitForFunction(name => document.getElementById('personal-name')?.value === name, switched ? 'ASAR恢复样本' + seed : '旧资料909')
      const state = await fresh.page.evaluate(() => window.electronAPI.learning.getState()); assert.equal(state.ok, true)
      if (switched) { assert.equal(state.data.revision, 0); assert.equal(state.data.config.ready, false); assert.equal(state.data.config.hasKey, false) } else assert.equal(observed.epoch, 'legacy')
    } else {
      assert.equal((await fresh.page.evaluate(() => window.electronAPI.local.request({ method: 'GET', url: '/diary/list' }))).code, 'STORAGE_UNAVAILABLE')
      if (bad === true) assert.deepEqual(await fs.readFile(path.join(f.root, 'active.json')), pointerBefore)
    }
    assert.deepEqual(await originalBytes(f.root), originals); assert.equal(await fs.readFile(independent, 'utf8'), 'SYNTHETIC-INDEPENDENT-BACKUP')
    assert.deepEqual(await Promise.all(backups.map(async file => sha(await fs.readFile(file)))), backupHashes)
    const rawCount = await rawCopies(f.root, POINTS.indexOf(point) >= 2, point !== 'audit-request-synced')
    const auditFiles = await fs.readdir(path.join(f.root, 'restore-history')); assert.equal(auditFiles.length, point === 'audit-result-synced' ? 2 : 1)
    const audit = (await Promise.all(auditFiles.map(file => fs.readFile(path.join(f.root, 'restore-history', file), 'utf8')))).join('')
    for (const secret of ['PRIVATE-', f.root, f.manifestPath, '"token"', 'documentId', 'leaseId']) assert.equal(audit.includes(secret), false)
    const status = await fresh.page.evaluate(() => window.electronAPI.restore.status()); assert.equal(status.ok, true)
    assert.equal(status.data.lastOutcome?.committed, point === 'audit-result-synced' ? true : 'unknown')
    await fresh.page.locator('.restore-history').waitFor(); assert.deepEqual(fresh.errors, []); assert.deepEqual(fresh.network, [])
    report.cases.push({ scale, seed, bad: bad || false, point, profile: f.folder, gate, mainPid, utilityPid, newMainPid: restartRuntime.pid, mainExit: exit, utilityExitedWithoutTestKill: true, originalBytesPreserved: true, selectedBackupsUnchanged: true, independentBackupPreserved: true, rawCopiesVerified: rawCount, wholeBatch: true, phase, expected: switched ? 'new' : 'old', notesHash: actualPair ? digest(actualPair.notes) : null, learningHash: actualPair ? digest(actualPair.learning) : null, restartOutcome: status.data.lastOutcome.committed, runtime, restartRuntime, utilityProof, actualBootstrap: live.crash, hidden: true, nativeSelectionStub: true })
    delete report.inFlight; await persist(); console.log(JSON.stringify({ reportPath, completedCases: report.cases.length, expectedCases: report.expectedCases, scale, seed, point })); await close()
  }
  await verifyFiles(candidate, staticPath); report.completed = true; report.passed = report.cases.length === report.expectedCases; report.formalAndCandidateUnchanged = true
  await persist(); console.log(JSON.stringify({ reportPath, passed: report.passed, completedCases: report.cases.length }))
}
main().catch(async error => { console.error(error.stack); process.exitCode = 1; if (report) { report.error = error.message; if (app) report.failureRuntime = await app.evaluate(() => globalThis.__m1ASAR).catch(() => null); await persist(); console.log(JSON.stringify({ reportPath, passed: false })) } }).finally(close)
