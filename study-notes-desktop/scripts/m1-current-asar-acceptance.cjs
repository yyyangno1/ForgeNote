// Independent current-candidate evidence gate. No production writes or process launch.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { artifact, sha, root, artifacts } = require('./m1-build-gate.cjs')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const GROUPS = [['empty', 101, false], ['small', 202, false], ['long', 101, false], ['target', 101, false], ['target', 202, false], ['target', 303, false], ['small', 404, true], ['small', 505, 'notes']]
const POINTS = ['audit-request-synced', 'raw-created', 'raw-complete', 'stage-created', 'before-switch', 'switched', 'verified', 'audit-result-synced']
async function rawCopies(profile, complete, exists, bad) {
  assert.equal(await fs.realpath(profile), profile); const relative = path.relative(artifacts, profile); assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative))
  const backups = path.join(profile, 'personal/backups'), folders = (await fs.readdir(backups)).filter(name => /^restore-before-[a-f0-9-]{36}$/.test(name))
  assert.equal(folders.length, exists ? 1 : 0); let count = 0
  for (const folder of folders) {
    let manifest
    try { manifest = JSON.parse(await fs.readFile(path.join(backups, folder, 'raw-manifest.json'))) } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (!complete) { assert.equal(manifest, undefined); continue }
    assert.equal(manifest.complete, true); assert.equal(manifest.version, 2); assert.equal(manifest.identityVersion, 'exact-stat/1'); assert.equal(manifest.layout.identityVersion, 'exact-stat/1')
    for (const field of ['dev', 'ino']) assert.match(manifest.layout.rootIdentity[field], /^\d+$/)
    for (const entry of manifest.layout.files.filter(value => value.exists)) {
      assert.match(entry.path, /^(?:active\.json|restore-running\.json|(?:generations\/[a-f0-9-]{36}\/)?(?:ready\.json|notes(?:\.previous)?\.json|learning\/learning\.json(?:\.previous|\.v1-backup)?))$/)
      assert.ok(Number.isSafeInteger(entry.bytes) && entry.bytes >= 0 && entry.bytes <= 128 * 1024 * 1024)
      const file = path.join(backups, folder, ...entry.path.split('/')), stat = await fs.lstat(file, { bigint: true })
      assert.ok(stat.isFile() && !stat.isSymbolicLink()); assert.equal(stat.nlink, 1n); assert.equal(stat.size, BigInt(entry.bytes)); assert.equal(await fs.realpath(file), file)
      const bytes = await fs.readFile(file); assert.equal(sha(bytes), entry.sha256)
      if (['notes.json', 'learning/learning.json'].includes(entry.path)) assert.deepEqual(bytes, await fs.readFile(path.join(profile, 'personal', ...entry.path.split('/'))))
      if (bad === true && entry.path === 'active.json') assert.equal(bytes.toString(), '{BAD-POINTER')
      count++
    }
  }
  return count
}
async function main() {
  assert.equal(process.argv.length, 6, 'Supply normal, IPC, full-crash reports and final TAP')
  const inputs = await Promise.all(process.argv.slice(2).map(file => artifact(path.resolve(file))))
  const [normal, ipc, crash] = inputs.slice(0, 3).map(value => JSON.parse(value.bytes))
  const selected = await loadCandidate(['--candidate', crash.staticPath]), candidate = selected.candidate
  for (const report of [normal, ipc, crash]) {
    assert.equal(report.passed, true); assert.equal(report.completed, true); assert.equal(report.m1Passed, false)
    assert.equal(report.staticPath, selected.staticPath); assert.equal(report.staticReportHash, sha(selected.staticBytes)); assert.deepEqual(report.asar, candidate.asar)
    assert.deepEqual(report.sourceHashes, selected.currentSourceHashes); assert.deepEqual(report.provenance, selected.provenance)
  }
  function runtime(value) {
    assert.equal(value.asar, candidate.asar.path); assert.equal(value.asarHash, candidate.asar.sha256); assert.equal(value.reportHash, sha(selected.staticBytes))
    assert.equal(value.hidden, true); assert.equal(value.isPackaged, false); assert.equal(value.runtime.electron, '44.8.0'); assert.equal(value.fetchCalls, 0)
    const modules = value.loadedBusiness || value.loadedModules || value.modules
    assert.ok(modules.includes(path.join(candidate.asar.path, 'electron/main.js'))); assert.equal(modules.some(file => file.startsWith(path.join(root, 'electron') + path.sep)), false)
    const preloads = value.preload || value.preloadScripts
    if (preloads) { assert.ok(preloads.length > 0); for (const script of preloads) assert.equal(script.sourceHash, selected.currentSourceHashes['electron/preload.js']) }
  }
  assert.equal(normal.quick, false); assert.equal(normal.cases.length, 8)
  assert.deepEqual(normal.cases.map(c => [c.scale, c.seed, c.bad]), GROUPS)
  let normalRaw = 0
  for (const c of normal.cases) {
    for (const key of ['previewReadOnly', 'oldOriginalsPreserved', 'independentBackupsUnchanged', 'allNotesAndManualTaskFieldsMatch', 'staleSessionRejected', 'auditRedacted', 'userIPCRestore', 'fullReload', 'freshProcessReadback', 'oldMainPIDExitedBeforeRestart']) assert.equal(c[key], true)
    runtime(c.runtime); runtime(c.restartRuntime); assert.notEqual(c.runtime.pid, c.restartRuntime.pid); assert.equal(c.restartRuntime.utility.length, 0)
    assert.ok(c.runtime.utility.length > 0)
    for (const child of c.runtime.utility) { assert.ok(child.pid > 0); assert.equal(child.exited, true); assert.equal(child.exitCode, 0); assert.equal(child.file, path.join(candidate.asar.path, 'electron/restore-host.js')) }
    assert.deepEqual(c.rendererErrors, []); assert.deepEqual(c.rendererRequests, [])
    normalRaw += await rawCopies(c.profile, true, true, c.bad)
  }
  assert.equal(ipc.cases.length, 9); const groups = ipc.cases.filter(c => c.channels)
  assert.deepEqual(groups.map(c => c.name), ['loopback_same_window', 'other_local_file', 'asar_entry_with_query', 'other_window_raw_channels'])
  for (const group of groups) { assert.equal(group.channels.length, 24); for (const c of group.channels) { assert.equal(c.allowed, false); assert.equal(c.finalOriginDenied, true); assert.equal(c.dataAbsent, true) } }
  const ipcCase = name => { const matches = ipc.cases.filter(c => c.name === name); assert.equal(matches.length, 1); return matches[0] }
  assert.equal(ipcCase('trusted_asar_hash_route').allowed, true)
  assert.equal(ipcCase('renderer_navigation_blocked').blocked, true); assert.equal(ipcCase('renderer_new_window_blocked').blocked, true)
  assert.equal(ipcCase('other_window_same_asar_entry').allowed, false)
  const childFrame = ipcCase('child_frame_no_bridge'); assert.ok(childFrame.observedFrames > 0 || childFrame.actualCspBlocks > 0)
  assert.equal(ipc.businessBytesUnchanged, true); runtime(ipc.runtime)
  assert.ok(ipc.preloadScripts.length > 0); for (const c of ipc.preloadScripts) assert.equal(c.sha256, selected.currentSourceHashes['electron/preload.js'])
  const expected = new Set(GROUPS.flatMap(g => POINTS.map(point => JSON.stringify([...g, point]))))
  assert.equal(crash.quick, false); assert.equal(crash.expectedCases, 64); assert.equal(crash.cases.length, 64); assert.equal(crash.inFlight, undefined)
  let crashRaw = 0
  for (const c of crash.cases) {
    assert.equal(expected.delete(JSON.stringify([c.scale, c.seed, c.bad, c.point])), true, 'Unexpected/duplicate matrix cell')
    const audit = c.point.startsWith('audit-'), switched = ['switched', 'verified', 'audit-result-synced'].includes(c.point)
    assert.equal(c.gate.point, c.point); assert.equal(c.gate.processPid, audit ? c.mainPid : c.utilityPid); assert.equal(c.gate.threadId === 0, audit)
    assert.equal(c.gate.asar, candidate.asar.path); assert.equal(c.gate.asarHash, candidate.asar.sha256); assert.equal(c.gate.reportHash, sha(selected.staticBytes))
    for (const value of [c.gate, c.utilityProof]) assert.equal(value.loadedBusiness.some(file => file.startsWith(path.join(root, 'electron') + path.sep)), false)
    if (!audit) for (const file of ['restore-worker.js', 'generation-store.js']) assert.ok(c.gate.loadedBusiness.includes(path.join(candidate.asar.path, 'electron', file)))
    assert.equal(c.utilityProof.processPid, c.utilityPid); assert.ok(c.utilityProof.loadedBusiness.includes(path.join(candidate.asar.path, 'electron/restore-host.js')))
    assert.equal(c.utilityProof.requestedWorker, path.join(candidate.asar.path, 'electron/restore-worker.js'))
    assert.equal(c.utilityProof.bootstrap, path.join(__dirname, 'm1-asar-crash-worker.cjs')); assert.equal(c.actualBootstrap.bootstrap, path.join(__dirname, 'm1-asar-crash-host.cjs'))
    assert.deepEqual(c.utilityProof.workerOptions, { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 } })
    assert.equal(c.actualBootstrap.requested.length, 1); assert.deepEqual(c.actualBootstrap.requested[0], { file: path.join(candidate.asar.path, 'electron/restore-host.js'), execArgv: [], stdio: 'ignore' })
    assert.notEqual(c.mainPid, c.utilityPid); assert.notEqual(c.mainPid, c.newMainPid); assert.notEqual(c.mainExit.code, 0)
    for (const key of ['utilityExitedWithoutTestKill', 'originalBytesPreserved', 'selectedBackupsUnchanged', 'independentBackupPreserved', 'wholeBatch', 'hidden', 'nativeSelectionStub']) assert.equal(c[key], true)
    assert.equal(c.expected, switched ? 'new' : 'old'); assert.equal(c.phase, !switched && c.bad ? 'recovery' : 'ready'); assert.equal(c.restartOutcome, c.point === 'audit-result-synced' ? true : 'unknown')
    runtime(c.runtime); runtime(c.restartRuntime); assert.equal(c.restartRuntime.pid, c.newMainPid); assert.equal(c.restartRuntime.utility.length, 0)
    const actual = await rawCopies(c.profile, POINTS.indexOf(c.point) >= 2, c.point !== 'audit-request-synced', c.bad)
    assert.equal(actual, c.rawCopiesVerified); crashRaw += actual
    assert.equal(await fs.readFile(path.join(c.profile, 'personal/backups/user-independent.txt'), 'utf8'), 'SYNTHETIC-INDEPENDENT-BACKUP')
  }
  assert.equal(expected.size, 0); assert.equal(crashRaw, 192)
  const counts = {}
  for (const field of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) { const matches = [...inputs[3].bytes.toString().matchAll(new RegExp('^# ' + field + ' ([0-9]+)\\r?$', 'gm'))]; assert.equal(matches.length, 1); counts[field] = Number(matches[0][1]) }
  assert.deepEqual(counts, { tests: 545, pass: 545, fail: 0, cancelled: 0, skipped: 0, todo: 0 })
  for (const [file, hash] of Object.entries(selected.currentSourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), hash)
  const asarStat = await fs.stat(candidate.asar.path), exePath = path.join(path.dirname(path.dirname(candidate.asar.path)), '学习记事本.exe'), exeStat = await fs.stat(exePath)
  assert.equal(asarStat.size, candidate.asar.size); assert.equal(asarStat.mtimeMs, candidate.asar.mtimeMs); assert.equal(sha(await fs.readFile(candidate.asar.path)), candidate.asar.sha256)
  assert.equal(exeStat.size, candidate.runtime.candidateExe.size); assert.equal(exeStat.mtimeMs, candidate.runtime.candidateExe.mtimeMs); assert.equal(sha(await fs.readFile(exePath)), candidate.runtime.candidateExe.sha256)
  const names = ['normal', 'ipc', 'crash', 'regression'], proofs = Object.fromEntries(inputs.map((input, i) => [names[i], { path: input.path, sha256: input.sha256 }]))
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-cycle25-acceptance-')), output = path.join(directory, 'report.json')
  const result = { protocol: 'm1-current-asar-runtime-gate/1', testedAt: new Date().toISOString(), passed: true, m1Passed: false, m1_1Passed: false, scope: 'Same ASAR hidden normal restore/restart 8, final-origin raw IPC 4x24, instrumented real-main crash 8x8; app.isPackaged=false, no true exe/native/tray/foreground or hardware power-loss claim', candidate: { path: selected.staticPath, sha256: sha(selected.staticBytes), asar: candidate.asar }, proofs, sourceHashAlgorithm: 'sha256-bytes', sourceHashes: selected.currentSourceHashes, provenance: selected.provenance, verifier: { path: __filename, sha256: sha(await fs.readFile(__filename)) }, normalCases: 8, rawGroups: 4, rawChannels: 96, crashCases: 64, normalRawFilesVerified: normalRaw, crashRawFilesVerified: crashRaw, regression: counts, formalAndCandidateUnchanged: true, visibleStarts: 0, nextAllowedSubBatch: 'M1-1 readiness/rollback audit; actual exe/native/tray and M1-2/3/4 deliverables remain unproven' }
  await fs.writeFile(output, JSON.stringify(result, null, 2), { flag: 'wx' }); console.log(JSON.stringify({ reportPath: output, passed: true, normal: 8, rawChannels: 96, crash: 64, rawFilesVerified: normalRaw + crashRaw, regression: 545, m1Passed: false }))
}
main().catch(error => { console.error(error.stack); process.exitCode = 1 })
