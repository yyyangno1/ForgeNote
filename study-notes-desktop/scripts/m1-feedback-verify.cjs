// Stage-A source-bound verification; never launches Electron or reads user data.
// This does NOT approve feedback persistence, UI, backups or M1-2 as a feature.
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { LIMITS } = require('../electron/execution-feedback')
const root = path.resolve(__dirname, '..')
const artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
async function inventory() {
  const found = {}
  async function file(relative) {
    const absolute = path.join(root, relative), stat = await fs.lstat(absolute)
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'Regular source only: ' + relative)
    assert.equal(await fs.realpath(absolute), absolute)
    found[relative] = sha(await fs.readFile(absolute))
  }
  async function directory(relative) {
    const absolute = path.join(root, relative), stat = await fs.lstat(absolute)
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink())
    assert.equal(await fs.realpath(absolute), absolute)
    const entries = await fs.readdir(absolute, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      assert.equal(entry.isSymbolicLink(), false)
      if (entry.isDirectory()) await directory(relative + '/' + entry.name)
      else await file(relative + '/' + entry.name)
    }
  }
  for (const directoryName of ['electron', 'src', 'scripts', 'build']) await directory(directoryName)
  for (const name of ['package.json', 'package-lock.json']) await file(name)
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => a.localeCompare(b)))
}
function totals(tap) {
  const result = {}
  for (const name of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const matches = [...tap.matchAll(new RegExp('^# ' + name + ' (\\d+)\\r?$', 'gm'))]
    assert.equal(matches.length, 1, 'Missing/ambiguous TAP total: ' + name)
    result[name] = Number(matches[0][1])
  }
  return result
}
async function main() {
  assert.equal(process.argv.length, 2, 'No arbitrary test arguments are accepted')
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-feedback-contract-acceptance-'))
  const reportPath = path.join(directory, 'report.json'), tapPath = path.join(directory, 'regression.tap')
  const startedAt = new Date().toISOString(), before = await inventory()
  const args = ['--test', '--test-timeout=60000', '--test-reporter=tap', '--test-reporter-destination=' + tapPath, 'scripts/*.test.cjs']
  const command = { executable: process.execPath, args, cwd: root }
  await fs.writeFile(path.join(directory, 'inputs.json'), JSON.stringify({ startedAt, command, sourceHashes: before }, null, 2), { flag: 'wx' })
  let result
  try {
    // Native Node test runner owns its workers; its per-test deadline prevents
    // the unresolved gate observed under restricted Windows realpath failures.
    // No shell, Electron launcher, visible windows or external provider command.
    const child = spawn(process.execPath, args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = '', bytes = 0
    const capture = chunk => { bytes += chunk.length; if (bytes <= 65536) output += chunk.toString() }
    child.stdout.on('data', capture); child.stderr.on('data', capture)
    const outcome = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => resolve({ code, signal, output }))
    })
    assert.equal(outcome.code, 0, 'Full regression did not exit successfully: ' + outcome.output)
    assert.equal(outcome.signal, null)
    const after = await inventory()
    assert.deepEqual(after, before, 'Source changed while regression was running')
    const tapBytes = await fs.readFile(tapPath), tap = tapBytes.toString('utf8'), regression = totals(tap)
    assert.deepEqual(regression, { tests: 607, pass: 607, fail: 0, cancelled: 0, skipped: 0, todo: 0 })
    assert.match(tap, /ok \d+ - 24 个固定种子 × 80 次合法动作，JSON 往返\/重试\/纠正与独立状态 oracle 一致/)
    assert.match(tap, /ok \d+ - 边界容量不裁剪历史；到上限仍允许同请求重试/)
    const negativePath = path.join(artifacts, 'm1-feedback-contract-adversarial-red-2026-10-18.tap')
    const negativeBytes = await fs.readFile(negativePath)
    assert.deepEqual(totals(negativeBytes.toString('utf8')), { tests: 52, pass: 50, fail: 2, cancelled: 0, skipped: 0, todo: 0 })
    result = {
      protocol: 'm1-feedback-contract-acceptance/1', startedAt, testedAt: new Date().toISOString(),
      passed: true, feedbackCorePassed: true, feedbackFeaturePassed: false, m1_2Passed: false, m1Passed: false,
      scope: 'Stage A pure feedback contract on Node; no live service, IPC, UI, feedback durable save/restart/restore, packaging, real API or M1-2 acceptance claim',
      regression, command, process: { exitCode: outcome.code, signal: outcome.signal },
      evidence: { path: tapPath, sha256: sha(tapBytes) },
      adversarialBeforeFix: { path: negativePath, sha256: sha(negativeBytes), failures: ['legacy task getter invoked before validation', 'aggregate budget checked after event parsing'] },
      samples: { fixedSeeds: 24, ordinaryActionsPerSeed: 80, additionalCorrections: 'every thirteenth step', unknownAndZeroDistinct: true, perTaskLimit: LIMITS.eventsPerTask, oldestOperationRetryAtLimit: true, aggregateLimit: LIMITS.eventsTotal },
      sourceHashes: before, sourceInventoryEqualBeforeAndAfter: true,
      nextAllowedBatch: 'B: explicit durable version, feedback service and atomic restore integration with its own adversarial acceptance',
      visibleStarts: 0, formalDataRead: false, formalProgramsChanged: false,
      previousSandboxAttempt: 'm1-feedback-a-regression-2026-10-18.tap is incomplete/failed on realpath permissions and is not passing evidence; prior handle and PIDs were gone before the unrestricted run',
      verifier: { path: __filename, sha256: before['scripts/m1-feedback-verify.cjs'] }
    }
  } catch (error) {
    result = { protocol: 'm1-feedback-contract-acceptance/1', startedAt, testedAt: new Date().toISOString(), passed: false, feedbackFeaturePassed: false, m1_2Passed: false, m1Passed: false, error: error.message, command, sourceHashes: before }
  }
  await fs.writeFile(reportPath, JSON.stringify(result, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ reportPath, passed: result.passed, tests: result.regression?.tests, feedbackFeaturePassed: false, m1_2Passed: false, m1Passed: false }))
  if (!result.passed) process.exitCode = 1
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { totals, inventory }
