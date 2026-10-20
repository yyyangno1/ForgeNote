// Read-only legacy branch check. Default completion requires user confirmation;
// --data-only records file facts with passed=false and cannot approve native UI.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { root, artifacts, artifact, sourceName, sha } = require('./m1-build-gate.cjs')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const { scan } = require('./m1-profile-copy.cjs')
const { loadBackupInput } = require('../electron/restore-input')
const { prepareRestoreCandidate } = require('../electron/restore-candidate')
const identity = require('../electron/file-identity')
async function program(directory, expected) {
  assert.equal(await fs.realpath(directory), directory); const seen = [], records = []
  async function visit(relative) {
    const actual = path.join(directory, ...relative.split('/').filter(Boolean)); assert.equal(await fs.realpath(actual), actual)
    const stat = await fs.lstat(actual, { bigint: true }); assert.equal(stat.isSymbolicLink(), false)
    if (stat.isDirectory()) {
      seen.push(relative); records.push({ path: relative, directory: true, identity: identity.snapshot(stat) })
      for (const row of (await fs.readdir(actual)).sort((a, b) => a < b ? -1 : a > b ? 1 : 0)) await visit(relative ? relative + '/' + row : row)
    } else {
      sourceName(relative); assert.ok(stat.isFile() && stat.nlink === 1n && stat.size <= 300n * 1024n * 1024n)
      const row = expected.find(r => r.path === relative); assert.ok(row && !row.directory)
      const bytes = await fs.readFile(actual); assert.ok(identity.same(stat, await identity.lstat(fs, actual))); assert.equal(bytes.length, row.bytes); assert.equal(sha(bytes), row.sha256); seen.push(relative)
      records.push({ path: relative, bytes: bytes.length, sha256: sha(bytes), identity: identity.snapshot(stat) })
    }
  }
  await visit(''); assert.deepEqual(seen.sort(), expected.map(r => r.path).sort()); return sha(JSON.stringify(records))
}
async function pair(profile) {
  const active = JSON.parse(await fs.readFile(path.join(profile, 'personal/active.json')))
  assert.equal(active.version, 1); assert.match(active.generation, /^[a-f0-9-]{36}$/); assert.equal(active.generation, active.epoch)
  const directory = path.join(profile, 'personal/generations', active.generation); assert.equal(await fs.realpath(directory), directory)
  return { notes: JSON.parse(await fs.readFile(path.join(directory, 'notes.json'))), learning: JSON.parse(await fs.readFile(path.join(directory, 'learning/learning.json'))) }
}
async function main() {
  const dataOnly = process.argv.length === 3 && process.argv[2] === '--data-only'
  assert.ok(process.argv.length === 2 || dataOnly)
  const record = await artifact(path.join(artifacts, 'm1-legacy-manual-rJCQTw/report.json')), r = JSON.parse(record.bytes), base = path.dirname(record.path)
  assert.equal(r.protocol, 'm1-legacy-manual-inputs/1'); assert.equal(r.prepared, true); assert.equal(r.passed, false)
  let confirmation = null
  if (!dataOnly) {
    confirmation = await artifact(path.join(base, 'user-confirmation.json')); const human = JSON.parse(confirmation.bytes)
    assert.equal(human.savedAndExited, true); assert.equal(human.observedLegacyMainPid, 241552); assert.equal(human.agentVisibleStarts, 0); assert.equal(human.authorizedVisibleStartsUsed, 3); assert.equal(human.exitQueryRemainingProcesses, 0)
    assert.ok(human.source === 'direct user reply plus read-only process/data observations')
  }
  const current = await loadCandidate(['--candidate', path.join(artifacts, 'm1-directory-candidate-wVT47P/report.json')])
  for (const [file, hash] of Object.entries(r.sourceHashes)) { sourceName(file); assert.equal(sha(await fs.readFile(path.join(root, file))), hash) }
  for (const [file, hash] of Object.entries(current.currentSourceHashes)) assert.equal(r.sourceHashes[file], hash)
  assert.equal(await program(r.sourceProgram, r.programRows), r.originalProgramFingerprint); await program(r.oldProgram, r.programRows)
  assert.equal(sha(await fs.readFile(path.join(r.oldProgram, '学习记事本.exe'))), r.oldExeHash)
  assert.equal(sha(await fs.readFile(path.join(r.oldProgram, 'resources/app.asar'))), r.oldAsarHash)
  const a = await scan(r.previousProfile), b = await scan(r.newBranchCopy.target), c = await scan(r.baseline)
  assert.equal(a.sourceFingerprint, r.newBranchCopy.sourceFingerprint); assert.equal(b.contentFingerprint, r.newBranchCopy.contentFingerprint); assert.equal(c.sourceFingerprint, r.baselineScan.sourceFingerprint)
  const before = JSON.parse(await fs.readFile(path.join(r.baseline, 'personal/notes.json'))), old = JSON.parse(await fs.readFile(r.expectedNotesPath))
  assert.equal(before.settings.nickname, r.expectedNickname); before.settings.nickname = r.expectedEditedNickname; assert.deepEqual(old, before)
  assert.deepEqual(await fs.readFile(path.join(r.oldProfile, 'personal/learning/learning.json')), await fs.readFile(path.join(r.baseline, 'personal/learning/learning.json')))
  const prepared = JSON.parse(await fs.readFile(path.join(artifacts, 'm1-native-manual-TV0biC/report.json'))), backup = await loadBackupInput(prepared.backup.manifestPath), expected = prepareRestoreCandidate(backup)
  for (const profile of [r.previousProfile, r.newBranchCopy.target]) {
    const restored = await pair(profile); assert.deepEqual(restored.notes, expected.notes); assert.deepEqual(restored.learning, expected.learning)
  }
  assert.equal(r.pathProbe.passed, true); assert.equal(r.pathProbe.isPackaged, true); assert.equal(r.pathProbe.electron, '30.5.1'); assert.equal(r.pathProbe.windows, 0); assert.equal(r.pathProbe.exitedNormally, true)
  for (const field of ['userDataMatches', 'sessionDataMatches', 'switchMatches']) assert.equal(r.pathProbe[field], true)
  const currentManual = await artifact(path.join(artifacts, 'm1-native-manual-TV0biC/manual-result.json')), manual = JSON.parse(currentManual.bytes)
  assert.equal(manual.passed, true); assert.equal(manual.userConfirmed.visibleStarts, 2)
  for (const p of [manual.prepared, manual.observations]) assert.equal((await artifact(p.path)).sha256, p.sha256)
  for (const p of manual.screenshots) assert.equal(sha(await fs.readFile(p.path)), p.sha256)
  const observations = await artifact(path.join(base, 'manual-observations.md'))
  const output = path.join(base, dataOnly ? 'data-check.json' : 'manual-result.json'), result = { protocol: dataOnly ? 'm1-legacy-data-check/1' : 'm1-legacy-manual-result/1', testedAt: new Date().toISOString(), passed: !dataOnly, dataChecksPassed: true, nativeExitMethodConfirmed: !dataOnly, m1_1Passed: false, m1Passed: false, scope: dataOnly ? 'File-only legacy edit and complete branch/program byte checks; not native exit confirmation, no process or UI action, no milestone approval' : 'Actual owned old-package independent copy in synthetic baseline, one human-visible read/edit/exit; complete new working/preserved profiles unchanged. No fourth launch or cross-machine/private-key guarantee', prepared: { path: record.path, sha256: record.sha256 }, confirmation: confirmation ? { path: confirmation.path, sha256: confirmation.sha256 } : null, observations: { path: observations.path, sha256: observations.sha256 }, currentManual: { path: currentManual.path, sha256: currentManual.sha256 }, checks: { oldProgramFileCount: r.programRows.filter(row => !row.directory).length, originalAndCopiedProgramBytesMatch: true, oldNicknameEditPersisted: true, oldLearningUnchanged: true, oldBaselineUnchanged: true, completeNewWorkingUnchanged: true, completeNewPreservedUnchanged: true, bothNewPairsMatchRestoredCandidate: true, oldPackagedPathProbePassed: true, oldMainPid: 241552, exitConfirmed: !dataOnly, visibleStartsTotal: 3, agentVisibleStarts: 0 }, sourceHashes: r.sourceHashes, verifier: { path: __filename, sha256: sha(await fs.readFile(__filename)) } }
  await fs.writeFile(output, JSON.stringify(result, null, 2), { flag: 'wx' }); console.log(JSON.stringify({ reportPath: output, passed: !dataOnly, dataChecksPassed: true, nativeExitMethodConfirmed: !dataOnly, newBranchUnchanged: true, m1Passed: false }))
}
main().catch(error => { console.error(error.stack); process.exitCode = 1 })
