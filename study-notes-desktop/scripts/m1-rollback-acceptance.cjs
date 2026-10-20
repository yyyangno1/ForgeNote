// Read-only evidence verification; only a new aggregate report is written.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const archive = require('@electron/asar')
const { artifact, sha, sourceName, root, artifacts } = require('./m1-build-gate.cjs')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const { scan, scoped } = require('./m1-profile-copy.cjs')
const { digest } = require('./m1-fixtures.cjs')
const { loadBackupInput } = require('../electron/restore-input')
function counts(bytes, expected) {
  const result = {}
  for (const name of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const matches = [...bytes.toString().matchAll(new RegExp('^# ' + name + ' ([0-9]+)\\r?$', 'gm'))]
    assert.equal(matches.length, 1); result[name] = Number(matches[0][1])
  }
  assert.deepEqual(result, { tests: expected, pass: expected, fail: 0, cancelled: 0, skipped: 0, todo: 0 }); return result
}
async function activePair(profile) {
  scoped(profile)
  const active = JSON.parse(await fs.readFile(path.join(profile, 'personal/active.json')))
  assert.equal(active.version, 1); assert.match(active.generation, /^[a-f0-9-]{36}$/); assert.equal(active.epoch, active.generation)
  const base = path.join(profile, 'personal/generations', active.generation)
  assert.equal(await fs.realpath(base), base)
  return { notes: JSON.parse(await fs.readFile(path.join(base, 'notes.json'))), learning: JSON.parse(await fs.readFile(path.join(base, 'learning/learning.json'))) }
}
async function main() {
  assert.equal(process.argv.length, 2)
  const proofs = {}, inputs = {}
  for (const [name, relative] of Object.entries({ rehearsal: 'm1-rollback-rehearsal-eCGI3P/report.json', regression: 'm1-regression-rollback-final-2026-10-18.tap', focused: 'm1-profile-copy-final-2026-10-18.tap' })) {
    const input = await artifact(path.join(artifacts, relative)); inputs[name] = input
    proofs[name] = { path: input.path, sha256: input.sha256 }
  }
  const report = JSON.parse(inputs.rehearsal.bytes), base = path.dirname(inputs.rehearsal.path)
  assert.equal(report.protocol, 'm1-rollback-rehearsal/1'); assert.equal(report.passed, true); assert.equal(report.completed, true)
  assert.equal(report.quick, false); assert.equal(report.m1Passed, false); assert.equal(report.visibleStarts, 0); assert.equal(report.inFlight, undefined)
  assert.equal(report.counterexample.different, true); assert.equal(report.counterexample.originalProfileUnchanged, true)
  assert.notEqual(report.counterexample.oldFixedPathNickname, report.counterexample.activeGenerationNickname)
  assert.deepEqual(report.cases.map(c => [c.scale, c.seed, c.learningVersion]), [['empty', 101, 2], ['small', 101, 1], ['small', 202, 2], ['long', 101, 2], ['target', 101, 2], ['target', 202, 2]])
  const selected = await loadCandidate(['--candidate', path.join(artifacts, 'm1-directory-candidate-wVT47P/report.json')])
  assert.deepEqual(report.provenance, selected.provenance)
  for (const [file, hash] of Object.entries(selected.currentSourceHashes)) assert.equal(report.sourceHashes[file], hash)
  for (const [file, hash] of Object.entries(report.sourceHashes)) { sourceName(file); assert.equal(sha(await fs.readFile(path.join(root, file))), hash, file) }
  const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar'), formalBytes = await fs.readFile(formal), stat = await fs.stat(formal)
  assert.equal(sha(formalBytes), '17b34c1a98f907c9a6745191dcf8dcfb653ae9458ca97269d0569bf7f9cadcbd')
  assert.equal(stat.size, 81845131); assert.equal(stat.mtimeMs, 1792156977793.7942)
  for (const [name, hash] of Object.entries(report.oldCodeHashes)) {
    assert.ok(['local-store.js', 'learning.js', 'learning-policy.js', 'learning-guards.js'].includes(name))
    const bytes = await fs.readFile(path.join(base, 'old-code', name)); assert.equal(sha(bytes), hash)
    assert.deepEqual(bytes, archive.extractFile(formal, path.join('electron', name)))
  }
  assert.equal(Object.keys(report.oldCodeHashes).length, 4)
  assert.equal(sha(await fs.readFile(report.oldRuntime)), report.oldRuntimeHash)
  assert.equal(report.oldRuntimeHash, 'bc1afa588af303fce744a2965036765136b26bc5e9dacab6a35188973463ea7f'); assert.equal(report.nodeFuse, 49)
  let receipts = 0, scannedFiles = 0
  for (const c of report.cases) {
    assert.equal(path.dirname(c.group), base)
    for (const key of ['oldBaselineUnchanged', 'newBranchUnchangedByOldEdit', 'noImplicitMerge', 'resumedNewPairMatches', 'localStateBytesPreserved', 'activeGenerationBackupMatches', 'nodeOnly']) assert.equal(c[key], true)
    assert.equal(c.oldDataLayer.electron, '30.5.1'); assert.equal(c.oldDataLayer.node, '20.16.0'); assert.equal(c.oldDataLayer.nodeOnly, true); assert.equal(c.oldDataLayer.fetchCalls, 0)
    const snapshots = {}
    for (const name of ['before-upgrade', 'new-working', 'old-rollback', 'new-preserved', 'new-resumed']) {
      snapshots[name] = await scan(path.join(c.group, name)); scannedFiles += snapshots[name].records.filter(r => r.type === 'file').length
    }
    for (const [key, from, to] of [['upgradeCopy', 'before-upgrade', 'new-working'], ['preserveCopy', 'new-working', 'new-preserved'], ['rollbackCopy', 'before-upgrade', 'old-rollback'], ['resumeCopy', 'new-preserved', 'new-resumed']]) {
      const receipt = c[key]; assert.equal(receipt.version, 1); assert.equal(receipt.complete, true)
      assert.equal(receipt.source, path.join(c.group, from)); assert.equal(receipt.target, path.join(c.group, to))
      assert.equal(snapshots[from].sourceFingerprint, receipt.sourceFingerprint); assert.equal(snapshots[from].contentFingerprint, receipt.contentFingerprint)
      assert.equal(snapshots[from].totalBytes, receipt.totalBytes); assert.equal(snapshots[from].records.filter(r => r.type === 'file').length, receipt.files)
      // Working and old branches were intentionally edited after their initial copies.
      if (key === 'preserveCopy' || key === 'resumeCopy') assert.equal(snapshots[to].contentFingerprint, receipt.contentFingerprint)
      receipts++
    }
    const originalState = await fs.readFile(path.join(c.group, 'before-upgrade/Local State'))
    for (const name of ['new-working', 'old-rollback', 'new-preserved', 'new-resumed']) assert.deepEqual(await fs.readFile(path.join(c.group, name, 'Local State')), originalState)
    const oldNotes = JSON.parse(await fs.readFile(path.join(c.group, 'old-rollback/personal/notes.json')))
    assert.equal(oldNotes.settings.nickname, '旧版独立分支编辑' + c.seed)
    const working = await activePair(path.join(c.group, 'new-working')), resumed = await activePair(path.join(c.group, 'new-resumed'))
    for (const pair of [working, resumed]) { assert.equal(digest(pair.notes), c.newNotesHash); assert.equal(digest(pair.learning), c.newLearningHash) }
    assert.ok(c.backupPaths.manifestPath.startsWith(path.join(c.group, 'new-working/personal/generations') + path.sep))
    const backup = await loadBackupInput(c.backupPaths.manifestPath)
    assert.equal(digest(backup.notes), c.newNotesHash); assert.equal(digest(backup.learning.tasks), digest(resumed.learning.tasks))
  }
  const regression = counts(inputs.regression.bytes, 551), focused = counts(inputs.focused.bytes, 6)
  const result = { protocol: 'm1-rollback-evidence-gate/1', testedAt: new Date().toISOString(), passed: true, completed: true, m1_1Passed: false, m1Passed: false, scope: 'Six synthetic profile branches, 24 copy receipts, current source and old extracted module bytes independently reread; Node-only old data-layer exercise, not GUI/DPAPI/native rollback or hardware guarantee', proofs, cases: 6, receipts, scannedFiles, regression, focused, sourceHashes: report.sourceHashes, verifier: { path: __filename, sha256: sha(await fs.readFile(__filename)) }, candidate: { path: selected.staticPath, sha256: sha(selected.staticBytes), asar: selected.candidate.asar }, oldExtractedModulesVerified: 4, formalUnchanged: true, visibleStarts: 0 }
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-cycle26-acceptance-')), output = path.join(directory, 'report.json')
  await fs.writeFile(output, JSON.stringify(result, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ reportPath: output, passed: true, cases: 6, receipts, scannedFiles, regression: 551, visibleStarts: 0, m1Passed: false }))
}
main().catch(error => { console.error(error.stack); process.exitCode = 1 })
