const fs = require('node:fs/promises')
const path = require('node:path')
const { fork, spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const { createGenerationRepository } = require('../electron/generation-store')
const { validateBackupStates } = require('../electron/restore-input')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const childFile = path.join(__dirname, 'm1-generation-crash-child.cjs')
const points = ['stage-created', 'notes-synced', 'learning-synced', 'ready-synced', 'pointer-synced', 'before-switch', 'switched', 'verified']
let report, reportPath
function killAt(folder, scale, point) {
  return new Promise((resolve, reject) => {
    const child = fork(childFile, ['--mode=write', '--root=' + folder, '--scale=' + scale, '--point=' + point], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    let reached = null, stderr = '', timedOut = false
    child.stderr.on('data', data => { stderr += data })
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 20000)
    child.on('message', message => { if (message.point === point) { reached = message; child.kill('SIGKILL') } })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      if (timedOut || !reached || code === 0) reject(Error('Child termination failed: ' + point + ', ' + (timedOut ? 'timeout' : stderr)))
      else resolve({ ...reached, exitCode: code, signal })
    })
  })
}
function restartReader(folder) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [childFile, '--mode=read', '--root=' + folder], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = '', timedOut = false
    child.stdout.on('data', data => { stdout += data }); child.stderr.on('data', data => { stderr += data })
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 20000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => {
      clearTimeout(timer)
      if (timedOut || code !== 0) return reject(Error('Fresh reader failed: ' + stderr))
      try { resolve({ ...JSON.parse(stdout), pid: child.pid }) } catch (error) { reject(error) }
    })
  })
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-generation-crash-'))
  reportPath = path.join(directory, 'report.json')
  report = { protocol: 'm1-generation-crash/1', testedAt: new Date().toISOString(), scope: 'Actual Node child TerminateProcess/SIGKILL and separate fresh reader; synthetic data only, not Electron coordinator, hardware power-loss or OS dialogs', node: process.version, expectedCases: 32, completed: false, passed: false, m1Passed: false, cases: [], directorySyncCapabilities: [], sourceHashes: {} }
  for (const file of ['electron/generation-store.js', 'electron/restore-input.js', 'electron/atomic-file.js', 'scripts/m1-generation-crash-child.cjs', 'scripts/m1-generation-crash.cjs']) report.sourceHashes[file] = digest(await fs.readFile(path.join(root, file), 'utf8'))
  for (const [oldKind, scale] of [['generation', 'empty'], ['generation', 'small'], ['generation', 'target'], ['legacy', 'small']]) {
    for (const point of points) {
      const folder = path.join(directory, oldKind + '-' + scale + '-' + point)
      await fs.mkdir(path.join(folder, 'learning'), { recursive: true })
      const old = makeCorpus({ scale, seed: 101 }), next = makeCorpus({ scale, seed: 202 })
      await fs.writeFile(path.join(folder, 'notes.json'), JSON.stringify(old.notes))
      await fs.writeFile(path.join(folder, 'learning/learning.json'), JSON.stringify(old.learning))
      const repo = createGenerationRepository(folder), registered = await repo.initializeLegacy()
      if (oldKind === 'generation') {
        const oldStage = await repo.stage(old), initial = await repo.commit(oldStage.token, { expected: registered })
        for (const capability of initial.directorySync) if (!report.directorySyncCapabilities.some(item => JSON.stringify(item) === JSON.stringify(capability))) report.directorySyncCapabilities.push(capability)
      }
      const before = await repo.readActive(), beforeReader = await restartReader(folder)
      const terminated = await killAt(folder, scale, point), restarted = await restartReader(folder)
      assert.notEqual(restarted.pid, terminated.pid)
      const afterSwitch = ['switched', 'verified'].includes(point)
      const wanted = validateBackupStates(afterSwitch ? next.notes : old.notes, afterSwitch ? next.learning : old.learning)
      assert.equal(restarted.notes, digest(wanted.notes)); assert.equal(restarted.learning, digest(wanted.learning))
      assert.equal(restarted.epoch, afterSwitch ? terminated.epoch : before.epoch)
      assert.deepEqual(restarted.originals, beforeReader.originals)
      report.cases.push({ oldKind, scale, point, expected: afterSwitch ? 'new' : 'old', beforeEpoch: before.epoch, afterEpoch: restarted.epoch, terminated, freshReaderPid: restarted.pid, notesHash: restarted.notes, learningHash: restarted.learning, originalsUnchanged: true, wholeBatch: true })
      await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
      console.log(JSON.stringify({ completedCases: report.cases.length, expectedCases: report.expectedCases, oldKind, scale, point, wholeBatch: true }))
    }
  }
  report.completed = true; report.passed = report.cases.length === report.expectedCases && report.cases.every(item => item.wholeBatch && item.originalsUnchanged)
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completed: report.completed, passed: report.passed, cases: report.cases.length }))
}
main().catch(async error => { console.error(error); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, error: report.error, passed: false })) } })
