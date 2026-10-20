// C1 source/REST-client/storage verification, not interactive feedback UI approval.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { createHash } = require('node:crypto'), { spawn } = require('node:child_process')
const { inventory, totals } = require('./m1-feedback-verify.cjs')
const { cleanEnvironment } = require('../electron/restore-process')
const { validateNotesInput } = require('../electron/restore-input')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
async function read(file) {
  const stat = await fs.lstat(file)
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1)
  assert.equal(await fs.realpath(file), file)
  return fs.readFile(file)
}
async function tree(directory) {
  const result = {}
  async function walk(relative) {
    const folder = path.join(directory, relative), stat = await fs.lstat(folder)
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink())
    assert.equal(await fs.realpath(folder), folder)
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false)
      const name = relative ? relative + '/' + entry.name : entry.name
      if (entry.isDirectory()) await walk(name)
      else result[name] = sha(await read(path.join(directory, name)))
    }
  }
  await walk('')
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)))
}
async function sources() {
  const result = await inventory()
  for (const name of ['vite.config.mjs', 'index.html']) result[name] = sha(await read(path.join(root, name)))
  return result
}
async function run(args, logPath, env = cleanEnvironment()) {
  const child = spawn(process.execPath, args, { cwd: root, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = '', bytes = 0
  const capture = value => { bytes += value.length; if (bytes <= 256 * 1024) output += value.toString() }
  child.stdout.on('data', capture); child.stderr.on('data', capture)
  const exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })) })
  await fs.writeFile(logPath, output, { flag: 'wx' })
  assert.equal(exit.code, 0, 'Child failed; inspect ' + logPath)
  assert.equal(exit.signal, null)
  return { executable: process.execPath, args, code: exit.code, signal: exit.signal, logPath, logHash: sha(Buffer.from(output)) }
}
async function proofs(previous) {
  const result = []
  for (const name of (await fs.readdir(artifacts)).filter(name => !previous.has(name) && /^m1-todo-guarded-[A-Za-z0-9]+$/.test(name))) {
    const parent = path.join(artifacts, name)
    const folders = [parent, ...(await fs.readdir(parent, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && !['learning', 'backups', 'generations'].includes(entry.name)).map(entry => path.join(parent, entry.name))]
    for (const folder of folders) {
      const proofPath = path.join(folder, 'todo-proof.json')
      try { await fs.access(proofPath) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
      const proofBytes = await read(proofPath), proof = JSON.parse(proofBytes)
      assert.equal(proof.protocol, 'todo-seeded-restore/1'); assert.equal(proof.root, folder)
      const relative = path.relative(folder, proof.notesPath)
      assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
      const bytes = await read(proof.notesPath), notes = JSON.parse(bytes)
      validateNotesInput(notes)
      assert.equal(notes.version, 2); assert.equal(sha(bytes), proof.notesHash)
      assert.equal(notes.todoOperations.length, proof.operations); assert.equal(proof.operations, 4)
      assert.equal(notes.todoOperations.at(-1).kind, 'delete')
      assert.equal(notes.todos.length, proof.todos); assert.equal(notes.todos.some(row => row.id === proof.deletedId), false)
      assert.equal(notes.nextIds.todo, proof.nextTodoId)
      assert.equal(sha(await read(path.join(folder, 'notes.v1-backup.json'))), proof.baselineHash)
      assert.ok(Number.isSafeInteger(proof.workerPid) && proof.workerPid !== process.pid)
      result.push({ path: proofPath, sha256: sha(proofBytes), seed: proof.seed, layout: proof.layout, operations: proof.operations, notes: { path: proof.notesPath, sha256: proof.notesHash } })
    }
  }
  assert.deepEqual(result.map(row => row.seed).sort(), [101, 202, 303])
  return result
}
async function main() {
  assert.equal(process.argv.length, 2)
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-todo-acceptance-')), output = path.join(directory, 'report.json'), tapPath = path.join(directory, 'regression.tap')
  const startedAt = new Date().toISOString(), before = await sources(), ordinaryDist = await tree(path.join(root, 'dist')), previous = new Set(await fs.readdir(artifacts))
  await fs.writeFile(path.join(directory, 'inputs.json'), JSON.stringify({ startedAt, node: process.version, sourceHashes: before, ordinaryDistBefore: ordinaryDist }, null, 2), { flag: 'wx' })
  let report
  try {
    const regressionRun = await run(['--test', '--test-timeout=60000', '--test-reporter=tap', '--test-reporter-destination=' + tapPath, 'scripts/*.test.cjs'], path.join(directory, 'regression-process.log'))
    const tap = await read(tapPath), regression = totals(tap.toString('utf8'))
    assert.deepEqual(regression, { tests: 669, pass: 669, fail: 0, cancelled: 0, skipped: 0, todo: 0 })
    console.log(JSON.stringify({ phase: 'regression', tests: regression.tests, passed: true }))
    const directProofs = await proofs(previous), builds = []
    for (const mode of ['local', 'cloud']) {
      const target = path.join(directory, mode)
      assert.equal(path.dirname(target), directory)
      const command = await run([path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', target, '--emptyOutDir'], path.join(directory, mode + '-build.log'), { ...cleanEnvironment(), NODE_ENV: 'production', VITE_STORAGE_MODE: mode, VITE_API_BASE_URL: 'http://127.0.0.1:9/api' })
      const files = await tree(target)
      assert.ok(files['index.html']); assert.ok(Object.keys(files).length > 10)
      builds.push({ mode, scope: 'Isolated compile only, no browser/Electron interaction', command, output: target, files })
      console.log(JSON.stringify({ phase: mode + '-build', files: Object.keys(files).length, passed: true }))
    }
    assert.deepEqual(await sources(), before, 'Source drift during verification')
    assert.deepEqual(await tree(path.join(root, 'dist')), ordinaryDist, 'Ordinary renderer dist was changed')
    report = { protocol: 'm1-todo-guard-acceptance/1', startedAt, testedAt: new Date().toISOString(), passed: true, c1Passed: true, cPassed: false, m1_2Passed: false, m1Passed: false, sourceHashes: before, sourceInventoryEqualBeforeAndAfter: true, ordinaryDistBefore: ordinaryDist, ordinaryDistUnchanged: true, regression, regressionRun, evidence: { path: tapPath, sha256: sha(tap) }, directProofs, builds,
      scope: 'C1 local todo atomic metadata/CAS/idempotency and client protocol, three actual hidden Node restoration hosts, local/cloud isolated compilation; NOT interactive UI, packaged EXE, native dialogs, hardware power loss or M1-2 acceptance',
      visibleStarts: 0, formalDataRead: false, externalProviderCalls: 0, nextAllowedBatch: 'C2 feedback UI then C3 factual review and final C/D validation', remaining: ['feedback actions/history/correction UI', 'draft conflict/navigation checks through actual hidden UI', 'factual review independent from diary totals', 'final current package IPC/EXE and expanded failure matrix'], verifier: { path: __filename, sha256: before['scripts/m1-todo-verify.cjs'] } }
  } catch (error) { report = { protocol: 'm1-todo-guard-acceptance/1', startedAt, testedAt: new Date().toISOString(), passed: false, c1Passed: false, cPassed: false, m1_2Passed: false, m1Passed: false, error: error.message, sourceHashes: before, ordinaryDistBefore: ordinaryDist } }
  await fs.writeFile(output, JSON.stringify(report, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ reportPath: output, passed: report.passed, tests: report.regression?.tests, directProofs: report.directProofs?.length, builds: report.builds?.length, m1_2Passed: false }))
  if (!report.passed) process.exitCode = 1
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { sources, tree, run, read }
