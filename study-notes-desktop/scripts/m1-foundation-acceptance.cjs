// M1-1 implementation prerequisite audit, not global M1 or production release.
// No UI, process launch, network, user-data mutation or historical report edits.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { root, artifacts, artifact, sha, sourceName } = require('./m1-build-gate.cjs')
const { loadCandidate } = require('./m1-candidate-input.cjs')
async function main() {
  assert.equal(process.argv.length, 2)
  const selected = await loadCandidate(['--candidate', path.join(artifacts, 'm1-directory-candidate-wVT47P/report.json')]), evidence = {}, reports = {}
  const paths = { asar: 'm1-cycle25-acceptance-2WkCJs/report.json', rollbackData: 'm1-cycle26-acceptance-deKWhf/report.json', credentials: 'm1-cycle27-acceptance-6Fy5t5/report.json', candidateManual: 'm1-native-manual-TV0biC/manual-result.json', legacyManual: 'm1-legacy-manual-rJCQTw/manual-result.json' }
  let currentSourceChecks = 0, directProofChecks = 0
  async function unchanged(proof) { assert.equal((await artifact(proof.path)).sha256, proof.sha256); directProofChecks++ }
  for (const [name, relative] of Object.entries(paths)) {
    const input = await artifact(path.join(artifacts, relative)), r = JSON.parse(input.bytes); reports[name] = r; evidence[name] = { path: input.path, sha256: input.sha256, scope: r.scope }
    assert.equal(r.passed, true); assert.equal(r.m1Passed, false); assert.equal(r.m1_1Passed, false)
    for (const [file, hash] of Object.entries(selected.currentSourceHashes)) assert.equal(r.sourceHashes[file], hash, 'Missing current base source in ' + name)
    for (const [file, hash] of Object.entries(r.sourceHashes)) { sourceName(file); assert.equal(sha(await fs.readFile(path.join(root, file))), hash); currentSourceChecks++ }
    assert.ok(r.verifier.path.startsWith(path.join(root, 'scripts') + path.sep)); assert.equal(sha(await fs.readFile(r.verifier.path)), r.verifier.sha256)
    for (const proof of Object.values(r.proofs || {})) await unchanged(proof)
    for (const key of ['prepared', 'observations', 'confirmation', 'currentManual']) if (r[key]) await unchanged(r[key])
    for (const screenshot of r.screenshots || []) assert.equal(sha(await fs.readFile(screenshot.path)), screenshot.sha256)
  }
  const a = reports.asar, b = reports.rollbackData, c = reports.credentials, d = reports.candidateManual, e = reports.legacyManual
  assert.equal(a.protocol, 'm1-current-asar-runtime-gate/1'); assert.equal(a.normalCases, 8); assert.equal(a.rawChannels, 96); assert.equal(a.crashCases, 64); assert.equal(a.normalRawFilesVerified + a.crashRawFilesVerified, 224)
  assert.equal(b.protocol, 'm1-rollback-evidence-gate/1'); assert.equal(b.cases, 6); assert.equal(b.receipts, 24); assert.equal(b.scannedFiles, 258)
  assert.equal(c.protocol, 'm1-current-runtime-evidence/1'); assert.equal(c.cases, 3); assert.equal(c.hiddenStages, 12); assert.equal(c.loopbackRequests, 9); assert.equal(c.actualModuleObservations, 264)
  for (const [r, count] of [[a, 545], [b, 551], [c, 555]]) assert.deepEqual(r.regression, { tests: count, pass: count, fail: 0, cancelled: 0, skipped: 0, todo: 0 })
  assert.equal(d.protocol, 'm1-native-manual-result/1'); assert.equal(d.userConfirmed.visibleStarts, 2); assert.equal(d.agent.visibleStarts, 0)
  for (const field of ['fullRestoredNotesAndLearningMatch', 'rawInitialNotesAndLearningMatch', 'selectedBackupUnchanged', 'historyCommitted', 'credentialsDisabled']) assert.equal(d.verified[field], true)
  assert.equal(d.verified.rawFiles, 4)
  assert.equal(e.protocol, 'm1-legacy-manual-result/1'); assert.equal(e.nativeExitMethodConfirmed, true); assert.equal(e.dataChecksPassed, true)
  for (const field of ['originalAndCopiedProgramBytesMatch', 'oldNicknameEditPersisted', 'oldLearningUnchanged', 'oldBaselineUnchanged', 'completeNewWorkingUnchanged', 'completeNewPreservedUnchanged', 'bothNewPairsMatchRestoredCandidate', 'oldPackagedPathProbePassed', 'exitConfirmed']) assert.equal(e.checks[field], true)
  assert.equal(e.checks.oldProgramFileCount, 72); assert.equal(e.checks.visibleStartsTotal, 3); assert.equal(e.checks.agentVisibleStarts, 0)
  const human = JSON.parse((await artifact(e.confirmation.path)).bytes)
  assert.equal(human.conditionVerified, true); assert.equal(human.savedAndExited, true); assert.equal(human.userStatement, '如果刚刚是测试版，那么就都是正常的')
  const baseline = []
  for (const relative of ['m1-performance-dHARlW/report.json', 'm1-electron-Wt7DZP/report.json']) {
    const input = await artifact(path.join(artifacts, relative)), report = JSON.parse(input.bytes)
    assert.equal(report.completed, true); assert.equal(report.cases.length, 6)
    baseline.push({ path: input.path, sha256: input.sha256, scope: 'Historical protocol2 six-group storage decision baseline only; not current runtime performance acceptance' })
  }
  const contracts = [
    { requirement: 'Measured baseline and main-store decision', evidence: ['historical six-group service and Electron baseline'], result: 'Retain current JSON contract; final current-candidate performance remains M1-4' },
    { requirement: 'Validated complete backup, preview/cancel, corrupt input/original, transaction/epoch and stale requests', evidence: ['asar', 'candidateManual', 'current 555 regression'] },
    { requirement: 'Real interrupted-main whole-batch recovery and original preservation', evidence: ['asar: 8x8 checkpoints, 224 raw files'] },
    { requirement: 'Current business/package provenance and runtime upgrade/credentials', evidence: ['asar', 'credentials'] },
    { requirement: 'Actual candidate EXE/native chooser/tray/exit/restart', evidence: ['candidateManual: user screenshots/report and independent persisted-data/process checks'] },
    { requirement: 'Specified independent legacy rollback route and both branches retained', evidence: ['rollbackData', 'legacyManual'], limitation: 'No automatic merge, arbitrary old-shortcut protection, cross-machine key or hardware guarantee' }
  ]
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-foundation-acceptance-')), output = path.join(directory, 'report.json')
  const result = { protocol: 'm1-foundation-readiness/1', testedAt: new Date().toISOString(), passed: true, m1_1Passed: true, m1Passed: false, scope: 'Original M1-1 data foundation acceptance for next implementation batch on this Windows x64/synthetic same-user environment; NOT global M1, formal-data upgrade or production release', nextAllowedBatch: 'M1-2 execution-feedback contract analysis and implementation; freeze design, adversarial cases and acceptance first', contracts, evidence, historicalStorageDecision: baseline, regression: c.regression, currentSourceChecks, directProofChecks, sourceHashes: selected.currentSourceHashes, candidate: { path: selected.staticPath, sha256: sha(selected.staticBytes), asar: selected.candidate.asar }, visibleStartsTotal: 3, agentVisibleStarts: 0, ordinaryDevelopmentInstance: 'Excluded: no control or private-data access', remainingM1: ['execution feedback', 'bounded retry', 'frozen/holdout and authorized real-provider quality', 'final current-candidate performance/full release matrix', 'seven-day real personal trial and user-confirmed release'], verifier: { path: __filename, sha256: sha(await fs.readFile(__filename)) } }
  await fs.writeFile(output, JSON.stringify(result, null, 2), { flag: 'wx' }); console.log(JSON.stringify({ reportPath: output, m1_1Passed: true, m1Passed: false, currentSourceChecks, directProofChecks, regression: 555, visibleStartsTotal: 3, nextAllowedBatch: 'M1-2' }))
}
main().catch(error => { console.error(error.stack); process.exitCode = 1 })
