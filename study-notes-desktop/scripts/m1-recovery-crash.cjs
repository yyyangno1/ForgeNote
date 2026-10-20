const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { fork, spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const { createGenerationRepository } = require('../electron/generation-store')
const { validateBackupStates } = require('../electron/restore-input')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts'), childFile = path.join(__dirname, 'm1-recovery-crash-child.cjs')
const points = ['raw-created', 'raw-chunk-copied:notes.json', 'raw-file-synced:learning/learning.json', 'raw-file-synced:notes.json', 'raw-manifest-written', 'raw-complete', 'stage-created', 'notes-synced', 'learning-synced', 'ready-synced', 'pointer-synced', 'before-switch', 'switched', 'verified']
const groups = [['bad-pointer', 'empty'], ['bad-pointer', 'small'], ['bad-pointer', 'target'], ['missing-pointer', 'small'], ['valid-generation', 'small'], ['bad-data', 'small']]
let report, reportPath
function killAt(folder, scale, point) {
  return new Promise((resolve, reject) => {
    const child = fork(childFile, ['--mode=write', '--root=' + folder, '--scale=' + scale, '--point=' + point], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    let reached, stderr = '', timeout = false
    child.stderr.on('data', data => { stderr += data })
    const timer = setTimeout(() => { timeout = true; child.kill('SIGKILL') }, 30000)
    child.on('message', message => { if (message.point === point) { reached = message; child.kill('SIGKILL') } })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', (code, signal) => { clearTimeout(timer); if (timeout || !reached || code === 0) reject(Error('Checkpoint termination failed: ' + point + ' ' + stderr)); else resolve({ ...reached, exitCode: code, signal }) })
  })
}
function freshReader(folder) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [childFile, '--mode=read', '--root=' + folder], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = '', timeout = false
    child.stdout.on('data', data => { stdout += data }); child.stderr.on('data', data => { stderr += data })
    const timer = setTimeout(() => { timeout = true; child.kill('SIGKILL') }, 30000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => { clearTimeout(timer); if (timeout || code !== 0) return reject(Error('Independent reader failed: ' + stderr)); try { resolve(JSON.parse(stdout)) } catch (error) { reject(error) } })
  })
}
async function originalFiles(folder) {
  const files = ['notes.json', 'learning/learning.json']
  const ids = await fs.readdir(path.join(folder, 'generations')).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  for (const id of ids) for (const name of ['ready.json', 'notes.json', 'learning/learning.json']) if (await fs.access(path.join(folder, 'generations', id, name)).then(() => true, () => false)) files.push('generations/' + id + '/' + name)
  return Object.fromEntries(await Promise.all(files.map(async file => [file, digest((await fs.readFile(path.join(folder, ...file.split('/')))).toString('base64'))])))
}
async function verifyOriginals(folder, originals) { for (const [file, expected] of Object.entries(originals)) assert.equal(digest((await fs.readFile(path.join(folder, ...file.split('/')))).toString('base64')), expected, 'Original changed: ' + file) }
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-recovery-crash-')); reportPath = path.join(directory, 'report.json')
  report = { protocol: 'm1-recovery-crash/1', testedAt: new Date().toISOString(), scope: 'Actual Node process termination and independent coordinator/reader; raw preservation + controlled recovery commit only, not worker/native UI or power-loss acceptance', expectedCases: points.length * groups.length, completed: false, passed: false, m1Passed: false, sourceHashes: {}, cases: [] }
  for (const file of ['electron/generation-store.js', 'electron/raw-preservation.js', 'electron/data-coordinator.js', 'electron/restore-running.js', 'electron/restore-input.js', 'electron/local-store.js', 'electron/learning.js', 'electron/learning-policy.js', 'electron/learning-guards.js', 'electron/atomic-file.js', 'scripts/m1-fixtures.cjs', 'scripts/m1-recovery-crash.cjs', 'scripts/m1-recovery-crash-child.cjs']) report.sourceHashes[file] = digest(await fs.readFile(path.join(root, file), 'utf8'))
  for (const [oldKind, scale] of groups) for (const point of points) {
    const folder = path.join(directory, oldKind + '-' + scale + '-' + point.replace(/[:/]/g, '_'))
    await fs.mkdir(path.join(folder, 'learning'), { recursive: true })
    const old = makeCorpus({ scale, seed: 101 }), next = makeCorpus({ scale, seed: 202 })
    await fs.writeFile(path.join(folder, 'notes.json'), JSON.stringify(old.notes)); await fs.writeFile(path.join(folder, 'learning/learning.json'), JSON.stringify(old.learning))
    const repo = createGenerationRepository(folder)
    if (['valid-generation', 'bad-data'].includes(oldKind)) {
      const expected = await repo.initializeLegacy(), stage = await repo.stage(old)
      await repo.commit(stage.token, { expected })
      if (oldKind === 'bad-data') { const active = await repo.readActive(); await fs.writeFile(path.join(active.directory, 'notes.json'), '{BAD-NOTES'); await fs.writeFile(path.join(active.directory, 'learning/learning.json'), '{BAD-LEARNING') }
    } else if (oldKind === 'bad-pointer') await fs.writeFile(path.join(folder, 'active.json'), '{BAD-POINTER\u0000')
    else { const orphan = path.join(folder, 'generations', randomUUID()); await fs.mkdir(orphan, { recursive: true }); await fs.writeFile(path.join(orphan, 'notes.json'), 'PRESERVE-ORPHAN') }
    const originals = await originalFiles(folder), before = await freshReader(folder)
    const beforePointer = await fs.readFile(path.join(folder, 'active.json')).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    const terminated = await killAt(folder, scale, point), after = await freshReader(folder)
    assert.notEqual(after.pid, terminated.pid)
    const switched = ['switched', 'verified'].includes(point)
    if (switched) {
      const prepared = validateBackupStates(next.notes, next.learning)
      assert.equal(after.phase, 'ready'); assert.equal(after.epoch, terminated.epoch)
      assert.equal(after.notes, digest(prepared.notes)); assert.equal(after.learning, digest(prepared.learning))
    } else {
      assert.equal(after.phase, before.phase); assert.equal(after.epoch, before.epoch); assert.equal(after.error, before.error)
      assert.equal(after.notes, before.notes); assert.equal(after.learning, before.learning)
      const pointer = await fs.readFile(path.join(folder, 'active.json')).catch(error => { if (error.code === 'ENOENT') return null; throw error })
      assert.deepEqual(pointer, beforePointer)
    }
    await verifyOriginals(folder, originals)
    const rawComplete = points.indexOf(point) >= points.indexOf('raw-manifest-written')
    assert.equal(after.rawManifests.length, 1)
    assert.equal(after.rawManifests[0].complete, rawComplete)
    if (rawComplete) assert.ok(after.rawCopiesVerified >= Object.keys(originals).length)
    report.cases.push({ oldKind, scale, point, expected: switched ? 'new' : 'old', beforePhase: before.phase, afterPhase: after.phase, beforeEpoch: before.epoch || null, afterEpoch: after.epoch || null, terminated, independentReaderPid: after.pid, rawComplete, rawCopiesVerified: after.rawCopiesVerified, originalsUnchanged: true, wholeBatch: true })
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ completedCases: report.cases.length, expectedCases: report.expectedCases, oldKind, scale, point, wholeBatch: true }))
  }
  report.completed = true; report.passed = report.cases.length === report.expectedCases && report.cases.every(item => item.wholeBatch && item.originalsUnchanged)
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completed: true, passed: report.passed, cases: report.cases.length }))
}
main().catch(async error => { console.error(error); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false, error: report.error })) } })
