// Source-bound B verification. No Electron, real API or formal userdata access.
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { inventory, totals } = require('./m1-feedback-verify.cjs')
const { normalizeLearningState } = require('../electron/learning')
const { resultOf } = require('../electron/task-execution')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
async function file(absolute) {
  const stat = await fs.lstat(absolute)
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1)
  assert.equal(await fs.realpath(absolute), absolute)
  const bytes = await fs.readFile(absolute)
  return { path: absolute, sha256: sha(bytes), bytes }
}
async function directProofs(previous) {
  const result = []
  const added = (await fs.readdir(artifacts)).filter(name => !previous.has(name) && /^m1-feedback-storage-[A-Za-z0-9]+$/.test(name))
  for (const name of added) {
    const parent = path.join(artifacts, name), folders = [parent]
    for (const entry of await fs.readdir(parent, { withFileTypes: true })) if (entry.isDirectory() && !entry.isSymbolicLink() && !['learning', 'backups', 'generations'].includes(entry.name)) folders.push(path.join(parent, entry.name))
    for (const folder of folders) {
      const proofPath = path.join(folder, 'feedback-proof.json')
      try { await fs.access(proofPath) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
      const proof = await file(proofPath), value = JSON.parse(proof.bytes)
      assert.equal(value.root, folder)
      assert.equal(await fs.realpath(folder), folder)
      assert.ok(path.isAbsolute(value.learningPath))
      const relative = path.relative(folder, value.learningPath)
      assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
      const source = await file(value.learningPath), state = normalizeLearningState(JSON.parse(source.bytes))
      assert.equal(state.version, 3); assert.equal(state.tasks.length, 1)
      const task = state.tasks[0], projection = resultOf(task)
      assert.equal(sha(JSON.stringify(task.execution)), value.ledgerHash)
      assert.equal(projection.feedbackRevision, value.events)
      assert.equal(projection.status, value.status)
      assert.equal(projection.actualMinutes, value.actualMinutes)
      if (value.protocol === 'feedback-storage-crash/1') {
        assert.equal(value.exitCode, 87); assert.equal(value.events, 1)
        assert.equal(source.sha256, value.finalHash)
        const checkpoint = JSON.parse((await file(path.join(folder, 'crash-checkpoint.json'))).bytes)
        assert.equal(checkpoint.pid, value.pid); assert.equal(checkpoint.renamed, value.mode === 'after')
        assert.equal((await file(path.join(folder, 'learning/learning.json.v2-backup'))).sha256, value.beforeHash)
      } else {
        assert.equal(value.protocol, 'feedback-storage-history/1'); assert.equal(value.events, 1001)
        assert.equal(state.revision, value.revision)
        assert.equal(projection.status, 'cancelled')
      }
      result.push({ path: proof.path, sha256: proof.sha256, protocol: value.protocol, seed: value.seed, mode: value.mode, events: value.events, status: projection.status, actualMinutes: projection.actualMinutes, learning: { path: source.path, sha256: source.sha256 } })
    }
  }
  assert.equal(result.length, 5)
  assert.deepEqual(result.filter(row => row.protocol === 'feedback-storage-crash/1').map(row => row.mode).sort(), ['after', 'before'])
  assert.deepEqual(result.filter(row => row.protocol === 'feedback-storage-history/1').map(row => row.seed).sort(), [101, 202, 303])
  return result
}
async function main() {
  assert.equal(process.argv.length, 2)
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-feedback-storage-acceptance-')), reportPath = path.join(directory, 'report.json'), tapPath = path.join(directory, 'regression.tap')
  const startedAt = new Date().toISOString(), before = await inventory(), previous = new Set(await fs.readdir(artifacts))
  const args = ['--test', '--test-timeout=60000', '--test-reporter=tap', '--test-reporter-destination=' + tapPath, 'scripts/*.test.cjs']
  const command = { executable: process.execPath, args, cwd: root, node: process.version }
  await fs.writeFile(path.join(directory, 'inputs.json'), JSON.stringify({ startedAt, command, sourceHashes: before }, null, 2), { flag: 'wx' })
  let result
  try {
    const child = spawn(process.execPath, args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const capture = bytes => { if (output.length < 65536) output += bytes.toString() }
    child.stdout.on('data', capture); child.stderr.on('data', capture)
    const outcome = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })) })
    assert.equal(outcome.code, 0, 'Full regression failed: ' + output); assert.equal(outcome.signal, null)
    const tap = await file(tapPath), regression = totals(tap.bytes.toString('utf8'))
    assert.deepEqual(regression, { tests: 640, pass: 640, fail: 0, cancelled: 0, skipped: 0, todo: 0 })
    const proofs = await directProofs(previous)
    assert.deepEqual(await inventory(), before, 'Source changed during regression or direct proof checks')
    result = { protocol: 'm1-feedback-storage-acceptance/1', startedAt, testedAt: new Date().toISOString(), passed: true, feedbackStoragePassed: true, feedbackFeaturePassed: false, m1_2Passed: false, m1Passed: false, command, process: { exitCode: outcome.code, signal: outcome.signal }, regression, evidence: { path: tap.path, sha256: tap.sha256 }, directProofs: proofs, sourceHashes: before, sourceInventoryEqualBeforeAndAfter: true,
      scope: 'Source-level backend B: explicit v3, guarded feedback/toggle service, atomic writes, Node process exit and three synthetic history restorations through actual hidden Node restore hosts; NOT real packaged EXE, native UI, hardware power loss or M1-2 feature acceptance',
      visibleStarts: 0, formalDataRead: false, externalProviderCalls: 0,
      nextAllowedBatch: 'C: feedback UI, local todo F07 and factual review, then D full candidate validation',
      remaining: ['feedback form/history/corrections UI and ordinary cancellation display', 'local todo target-state/idempotency/version F07', 'factual feedback review and independent-copy wording', 'final current-package IPC/EXE and expanded restoration/crash matrix', 'M1-3 retries/quality and M1-4 performance/real trial'], verifier: { path: __filename, sha256: before['scripts/m1-feedback-storage-verify.cjs'] } }
  } catch (error) { result = { protocol: 'm1-feedback-storage-acceptance/1', startedAt, testedAt: new Date().toISOString(), passed: false, feedbackStoragePassed: false, feedbackFeaturePassed: false, m1_2Passed: false, m1Passed: false, error: error.message, sourceHashes: before, command } }
  await fs.writeFile(reportPath, JSON.stringify(result, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ reportPath, passed: result.passed, tests: result.regression?.tests, directProofs: result.directProofs?.length, m1_2Passed: false, m1Passed: false }))
  if (!result.passed) process.exitCode = 1
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
