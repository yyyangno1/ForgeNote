// Bounded synthetic profile branching; old GUI/real credentials are not exercised.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), { execFile } = require('node:child_process')
const archive = require('@electron/asar'), { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses')
const { copyProfile, scan } = require('./m1-profile-copy.cjs'), { sha, root, artifacts } = require('./m1-build-gate.cjs')
const { loadCandidate } = require('./m1-candidate-input.cjs'), { makeCorpus, digest } = require('./m1-fixtures.cjs')
const { createDataCoordinator } = require('../electron/data-coordinator'), { backupPersonal } = require('../electron/backup'), { loadBackupInput } = require('../electron/restore-input')
const { cleanEnvironment } = require('../electron/restore-process')
let report, reportPath
async function main() {
  const quick = process.argv.includes('--quick'); assert.ok(process.argv.length === 2 || (process.argv.length === 3 && quick))
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-rollback-rehearsal-')); reportPath = path.join(directory, 'report.json')
  const selected = await loadCandidate(['--candidate', path.join(artifacts, 'm1-directory-candidate-wVT47P/report.json')])
  const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar'), formalBytes = await fs.readFile(formal)
  assert.equal(sha(formalBytes), '17b34c1a98f907c9a6745191dcf8dcfb653ae9458ca97269d0569bf7f9cadcbd')
  const baselinePath = path.join(artifacts, 'm1-runtime-baseline-jbN9yf/snapshot.json'), oldBaseline = JSON.parse(await fs.readFile(baselinePath)), oldRuntime = oldBaseline.runtime
  assert.equal(await fs.realpath(oldRuntime), oldRuntime); assert.ok(oldRuntime.startsWith(artifacts + path.sep)); assert.equal(oldBaseline.version, '30.5.1')
  assert.equal(sha(await fs.readFile(oldRuntime)), oldBaseline.hashes['electron/dist/electron.exe'])
  const fuse = await getCurrentFuseWire(oldRuntime); assert.equal(fuse.version, '1'); assert.equal(fuse[FuseV1Options.RunAsNode], 49, 'Refuse GUI launch when Node mode is not enabled')
  const oldCode = path.join(directory, 'old-code'); await fs.mkdir(oldCode); const oldCodeHashes = {}
  for (const name of ['local-store.js', 'learning.js', 'learning-policy.js', 'learning-guards.js']) {
    const bytes = archive.extractFile(formal, path.join('electron', name)); await fs.writeFile(path.join(oldCode, name), bytes, { flag: 'wx' }); oldCodeHashes[name] = sha(bytes)
  }
  report = { protocol: 'm1-rollback-rehearsal/1', testedAt: new Date().toISOString(), quick, scope: 'Synthetic complete-profile byte copies, actual old ASAR data modules in preserved Electron30 RunAsNode, current source coordinator/repository; not old/new GUI, DPAPI copy validity, packaged rollback or hardware/ACL guarantee', passed: false, completed: false, m1Passed: false, visibleStarts: 0, oldRuntime, oldRuntimeHash: oldBaseline.hashes['electron/dist/electron.exe'], nodeFuse: fuse[0], oldCodeHashes, sourceHashAlgorithm: 'sha256-bytes', sourceHashes: { ...selected.currentSourceHashes }, provenance: selected.provenance, cases: [], counterexample: null }
  for (const file of ['scripts/m1-profile-copy.cjs', 'scripts/m1-profile-copy.test.cjs', 'scripts/m1-rollback-old-reader.cjs', 'scripts/m1-rollback-rehearsal.cjs', 'scripts/m1-fixtures.cjs']) report.sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  const persist = () => fs.writeFile(reportPath, JSON.stringify(report, null, 2)); await persist()
  async function oldRead(profile, nickname = '-') {
    return new Promise((resolve, reject) => execFile(oldRuntime, [path.join(__dirname, 'm1-rollback-old-reader.cjs'), directory, oldCode, profile, nickname], { windowsHide: true, timeout: 20000, maxBuffer: 16384, env: { ...cleanEnvironment(), ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'test', TEMP: directory, TMP: directory } }, (error, stdout, stderr) => {
      if (error) { reject(Error('Old Node-only reader failed: ' + (stderr || error.message))); return }
      try { const value = JSON.parse(stdout); assert.equal(value.electron, '30.5.1'); assert.equal(value.nodeOnly, true); assert.equal(value.fetchCalls, 0); resolve(value) } catch (error) { reject(error) }
    }))
  }
  // A copied, previously restored real ASAR test profile proves the stale-path risk.
  const restorePath = path.join(artifacts, 'm1-asar-restore-7ECxiS/report.json'), restore = JSON.parse(await fs.readFile(restorePath))
  assert.equal(restore.passed, true); assert.equal(restore.asar.sha256, selected.candidate.asar.sha256)
  const restoredSource = restore.cases.find(c => c.scale === 'small' && c.seed === 202 && c.bad === false).profile
  const restoredBefore = await scan(restoredSource), wrongPathCopy = path.join(directory, 'unsafe-same-root-example')
  await copyProfile(restoredSource, wrongPathCopy); const legacyView = await oldRead(wrongPathCopy), current = await createDataCoordinator(path.join(wrongPathCopy, 'personal'))
  const currentView = await current.invoke(current.session(), 'local', 'request', { method: 'GET', url: '/local/settings' })
  assert.notEqual(legacyView.nickname, currentView.nickname); assert.equal(currentView.nickname, 'ASAR恢复样本202')
  assert.equal((await scan(restoredSource)).sourceFingerprint, restoredBefore.sourceFingerprint)
  report.counterexample = { copiedProfile: wrongPathCopy, oldFixedPathNickname: legacyView.nickname, activeGenerationNickname: currentView.nickname, different: true, originalProfileUnchanged: true, oldElectron: legacyView.electron }; await persist()
  const groups = quick ? [['small', 101, 2, 'ordinary']] : [['empty', 101, 2, 'empty'], ['small', 101, 1, '中文 空格'], ['small', 202, 2, "特殊 & 单引号 '"], ['long', 101, 2, 'long'], ['target', 101, 2, 'target101'], ['target', 202, 2, 'target202']]
  for (const [scale, seed, version, name] of groups) {
    const group = path.join(directory, name); await fs.mkdir(group)
    const original = path.join(group, 'before-upgrade'), working = path.join(group, 'new-working'), rollback = path.join(group, 'old-rollback'), preserved = path.join(group, 'new-preserved'), resumed = path.join(group, 'new-resumed')
    await fs.mkdir(path.join(original, 'personal/learning'), { recursive: true }); const pair = makeCorpus({ scale, seed })
    pair.notes.settings.nickname = '升级前基线' + seed; pair.learning.config.encryptedKey = ''; pair.learning.config.model = ''
    if (version === 1) { pair.learning.version = 1; delete pair.learning.revision; for (const task of pair.learning.tasks) { delete task.fields; delete task.userFields; delete task.actionVerified } }
    await fs.writeFile(path.join(original, 'personal/notes.json'), JSON.stringify(pair.notes)); await fs.writeFile(path.join(original, 'personal/learning/learning.json'), JSON.stringify(pair.learning))
    const localState = JSON.stringify({ syntheticLocalContext: 'LOCAL-CONTEXT-' + seed }); await fs.writeFile(path.join(original, 'Local State'), localState)
    const before = await scan(original), oldExpected = await oldRead(original); assert.equal((await scan(original)).sourceFingerprint, before.sourceFingerprint)
    report.inFlight = { scale, seed, version, group }; await persist()
    const upgradeCopy = await copyProfile(original, working), coordinator = await createDataCoordinator(path.join(working, 'personal')); assert.equal(coordinator.status().phase, 'ready')
    const pairForMigration = await coordinator.perform(coordinator.session(), async ({ store, learning }) => ({ notes: await store.snapshot(), learning: await learning.snapshot() }))
    await coordinator.withMaintenance(coordinator.session(), async ({ repository, assertCurrent }) => {
      const expected = await repository.initializeLegacy(), staged = await repository.stage(pairForMigration, { kind: 'migration' })
      const committed = await repository.commit(staged.token, { expected, assertCurrent }); assert.equal(committed.committed, true)
    })
    assert.equal(coordinator.status().phase, 'ready'); assert.notEqual(coordinator.status().epoch, 'legacy')
    const newNickname = '新版新增进度' + seed
    await coordinator.invoke(coordinator.session(), 'local', 'request', { method: 'PUT', url: '/local/settings', data: { nickname: newNickname } })
    await coordinator.invoke(coordinator.session(), 'local', 'request', { method: 'POST', url: '/todo', data: { content: '升级后新增待办', priority: 2, dueDate: null } })
    await coordinator.invoke(coordinator.session(), 'learning', 'saveTask', { title: '升级后新增人工计划', priority: 2, minutes: 35, date: null, startTime: null, deadline: null })
    const newPair = await coordinator.perform(coordinator.session(), async ({ store, learning }) => ({ notes: await store.snapshot(), learning: await learning.snapshot() }))
    const backup = await coordinator.perform(coordinator.session(), ({ store, learning }) => backupPersonal(store, learning)), imported = await loadBackupInput(backup.manifestPath)
    assert.equal(imported.notes.settings.nickname, newNickname); assert.equal(digest(imported.notes), digest(newPair.notes)); assert.equal(digest(imported.learning.tasks), digest(newPair.learning.tasks))
    assert.ok(backup.manifestPath.startsWith(path.join(working, 'personal/generations') + path.sep), 'Backup must follow the active generation')
    const newBefore = await scan(working), preserveCopy = await copyProfile(working, preserved), rollbackCopy = await copyProfile(original, rollback)
    const oldRestored = await oldRead(rollback); assert.equal(oldRestored.notesHash, oldExpected.notesHash); assert.equal(oldRestored.learningHash, oldExpected.learningHash); assert.deepEqual(oldRestored.completedIds, oldExpected.completedIds)
    await oldRead(rollback, '旧版独立分支编辑' + seed)
    assert.equal((await scan(original)).sourceFingerprint, before.sourceFingerprint); assert.equal((await scan(working)).sourceFingerprint, newBefore.sourceFingerprint)
    const resumeCopy = await copyProfile(preserved, resumed), resumedCoordinator = await createDataCoordinator(path.join(resumed, 'personal'))
    const resumedPair = await resumedCoordinator.perform(resumedCoordinator.session(), async ({ store, learning }) => ({ notes: await store.snapshot(), learning: await learning.snapshot() }))
    assert.equal(digest(resumedPair.notes), digest(newPair.notes)); assert.equal(digest(resumedPair.learning), digest(newPair.learning))
    assert.equal(await fs.readFile(path.join(rollback, 'Local State'), 'utf8'), localState); assert.equal(await fs.readFile(path.join(resumed, 'Local State'), 'utf8'), localState)
    assert.equal((await scan(preserved)).contentFingerprint, preserveCopy.contentFingerprint)
    report.cases.push({ scale, seed, learningVersion: version, group, upgradeCopy, preserveCopy, rollbackCopy, resumeCopy, oldDataLayer: oldRestored, oldBaselineUnchanged: true, newBranchUnchangedByOldEdit: true, noImplicitMerge: true, resumedNewPairMatches: true, localStateBytesPreserved: true, activeGenerationBackupMatches: true, newNotesHash: digest(newPair.notes), newLearningHash: digest(newPair.learning), backupPaths: backup, nodeOnly: true })
    delete report.inFlight; await persist(); console.log(JSON.stringify({ reportPath, completedCases: report.cases.length, expectedCases: groups.length, scale, version }))
  }
  for (const [file, hash] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), hash, file)
  assert.equal(sha(await fs.readFile(formal)), sha(formalBytes)); assert.equal(sha(await fs.readFile(oldRuntime)), report.oldRuntimeHash)
  report.completed = true; report.passed = report.cases.length === groups.length; report.formalAndOldRuntimeUnchanged = true; await persist()
  console.log(JSON.stringify({ reportPath, passed: report.passed, cases: report.cases.length, counterexampleReproduced: true, visibleStarts: 0 }))
}
main().catch(async error => { console.error(error.stack); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } })
