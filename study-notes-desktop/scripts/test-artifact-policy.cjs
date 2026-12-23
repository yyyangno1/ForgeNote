// Test infrastructure only. Never imported by the application or packed in ASAR.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const { randomUUID, createHash } = require('node:crypto')
const PROJECT = path.resolve(__dirname, '..'), ARTIFACTS = path.join(PROJECT, 'ui-artifacts'), GiB = 1024 ** 3
const LIMITS = Object.freeze({ totalBytes: 10 * GiB, runBytes: 4 * GiB, reserveBytes: 10 * GiB })
// Reviewed in-process unit fixtures only; real host/ASAR/candidate/proof consumers are NOT disposable.
const DISPOSABLE = /^(?:local-store-test|learning-test|reliability-test|guarded-test|m1-coordinator|m1-generation|m1-generation-uninitialized|m1-recovery|m1-recovery-new|m1-execution-summary|m1-todo-client|m1-write-lease)-[A-Za-z0-9]{6}$/
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function stable(file, directory = false, io = fs) {
  const value = io.lstatSync(file, { bigint: true })
  assert.equal(value.isSymbolicLink(), false, 'Linked path refused'); assert.equal(directory ? value.isDirectory() : value.isFile(), true)
  assert.equal(io.realpathSync(file), file, 'Noncanonical path refused')
  if (!directory) assert.equal(value.nlink, 1n, 'Hard link refused')
  return { dev: String(value.dev), ino: String(value.ino), birthtimeNs: String(value.birthtimeNs) }
}
function retryMeasurement(action, attempts) {
  assert.ok(Number.isSafeInteger(attempts) && attempts > 0 && attempts <= 3, 'Invalid measurement retry bound')
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try { return action() }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      if (attempt === attempts) throw Object.assign(Error('Capacity measurement unknown after concurrent changes'), { code: 'CAPACITY_MEASUREMENT_UNSTABLE', attempts, cause: error })
      // Discard ALL partial totals and rescan. Never count an inaccessible/changing tree as zero.
    }
  }
}
function measureOnce(directory, io) {
  let bytes = 0, files = 0, links = 0
  const stack = [directory]
  while (stack.length) {
    const folder = stack.pop(), before = stable(folder, true, io)
    for (const entry of io.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name)
      if (entry.isSymbolicLink()) { links++; continue }
      if (entry.isDirectory()) stack.push(file)
      else { const stat = io.lstatSync(file); assert.ok(stat.isFile()); bytes += stat.size; files++ }
    }
    assert.deepEqual(stable(folder, true, io), before, 'Measured directory replaced')
  }
  return { bytes, files, links, method: 'apparent-regular-file-bytes-no-link-traversal' }
}
function measure(directory, { io = fs, attempts = 3 } = {}) { return retryMeasurement(() => measureOnce(directory, io), attempts) }
function decision(usedBytes, freeBytes, limits = LIMITS) {
  for (const value of [usedBytes, freeBytes, ...Object.values(limits)]) assert.ok(Number.isSafeInteger(value) && value >= 0, 'Invalid capacity measurement')
  const reasons = []
  if (usedBytes > limits.totalBytes) reasons.push('ARTIFACTS_OVER_LIMIT')
  else if (usedBytes + limits.runBytes > limits.totalBytes) reasons.push('INSUFFICIENT_RUN_HEADROOM')
  if (freeBytes < limits.reserveBytes + limits.runBytes) reasons.push('INSUFFICIENT_DISK_RESERVE')
  return { ready: reasons.length === 0, reasons, usedBytes, freeBytes, limits }
}
function freeBytes(directory, io = fs) { const stat = io.statfsSync(directory); return stat.bavail * stat.bsize }
function preflight(directory = ARTIFACTS) {
  stable(directory, true)
  const measured = measure(directory)
  return { ...decision(measured.bytes, freeBytes(directory)), directory, measured, checkedAt: new Date().toISOString(), scope: 'Whole ui-artifacts, including old data; admission/circuit-breaker, NOT an OS byte-exact quota' }
}
function atomicJSON(file, value, io = fs) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2)), temp = file + '.' + randomUUID() + '.tmp'
  let handle
  try { handle = io.openSync(temp, 'wx'); io.writeFileSync(handle, bytes); io.fsyncSync(handle); const closing = handle; handle = undefined; io.closeSync(closing); io.renameSync(temp, file); assert.equal(sha(io.readFileSync(file)), sha(bytes), 'Receipt readback differs') }
  finally { if (handle !== undefined) io.closeSync(handle) }
  return { path: file, sha256: sha(bytes) }
}
function acquire(directory = ARTIFACTS) {
  return require('./m1-entry-coordinator.cjs').acquireSingle(directory)
}
function createTracker(runRoot, artifactRoot = ARTIFACTS) {
  assert.equal(path.dirname(runRoot), artifactRoot); stable(artifactRoot, true); stable(runRoot, true)
  const directory = path.join(runRoot, 'retention'); fs.mkdirSync(directory)
  const config = { version: 1, token: randomUUID(), artifactRoot, runRoot, runIdentity: stable(runRoot, true), creator: process.pid }
  atomicJSON(path.join(directory, 'owner.json'), config)
  fs.mkdirSync(path.join(directory, 'owners'))
  return { directory, config, env: { STUDY_NOTES_TEST_RETENTION: directory }, preload: path.join(__dirname, 'test-artifact-preload.cjs') }
}
function owners(tracker, { final = true } = {}) {
  const { config, directory } = tracker
  assert.equal(path.dirname(config.runRoot), config.artifactRoot)
  assert.equal(directory, path.join(config.runRoot, 'retention'))
  assert.deepEqual(stable(config.runRoot, true), config.runIdentity)
  stable(directory, true)
  stable(path.join(directory, 'owners'), true)
  const owner = path.join(directory, 'owner.json')
  stable(owner)
  assert.deepEqual(JSON.parse(fs.readFileSync(owner)), config, 'Run ownership changed')
  const rows = [], seen = new Set()
  for (const entry of fs.readdirSync(path.join(directory, 'owners'), { withFileTypes: true })) {
    if (/\.json\.[a-f0-9-]{36}\.tmp$/.test(entry.name)) { assert.equal(final, false, 'Uncommitted ownership receipt'); continue }
    assert.match(entry.name, /^\d+-[a-f0-9-]{36}\.json$/, 'Unknown owner file')
    assert.ok(entry.isFile() && !entry.isSymbolicLink()); const file = path.join(directory, 'owners', entry.name); stable(file)
    assert.ok(fs.statSync(file).size < 4096)
    const row = JSON.parse(fs.readFileSync(file)); assert.equal(row.token, config.token); assert.equal(row.version, 1)
    assert.equal(String(row.pid), entry.name.split('-')[0]); assert.notEqual(row.path, config.runRoot, 'Evidence run cannot retire itself')
    assert.equal(path.dirname(row.path), config.artifactRoot); assert.match(path.basename(row.path), /^[A-Za-z0-9][A-Za-z0-9-]*-[A-Za-z0-9]{6}$/)
    assert.ok(Number.isSafeInteger(row.pid) && row.pid > 0); assert.equal(seen.has(row.path), false); seen.add(row.path)
    rows.push(row)
  }
  return rows.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}
function alive(pid) { try { process.kill(pid, 0); return true } catch (error) { if (error.code === 'ESRCH') return false; throw error } }
function snapshot(directory) {
  const directories = {}, files = {}
  function walk(relative) {
    const folder = path.join(directory, relative); directories[relative] = stable(folder, true)
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name, file = path.join(directory, name)
      assert.notEqual(name, '__proto__', 'Unsupported manifest key')
      if (entry.isDirectory() && !entry.isSymbolicLink()) walk(name)
      else { const identity = stable(file), before = fs.lstatSync(file, { bigint: true }), bytes = fs.readFileSync(file), after = fs.lstatSync(file, { bigint: true }); assert.ok(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => before[key] === after[key])); files[name] = { ...identity, bytes: bytes.length, sha256: sha(bytes), mtimeNs: String(after.mtimeNs), ctimeNs: String(after.ctimeNs) } }
    }
  }
  walk(''); return { directories, files }
}
function removeSealed(directory, sealed, io = fs) {
  assert.deepEqual(snapshot(directory), sealed, 'Fixture changed after receipt')
  function checkParents(name) {
    let rel = path.posix.dirname(name)
    while (rel !== '.') { assert.deepEqual(stable(path.join(directory, rel), true), sealed.directories[rel]); rel = path.posix.dirname(rel) }
    assert.deepEqual(stable(directory, true), sealed.directories[''])
  }
  for (const name of Object.keys(sealed.files)) { checkParents(name); assert.deepEqual(stable(path.join(directory, name)), Object.fromEntries(['dev', 'ino', 'birthtimeNs'].map(key => [key, sealed.files[name][key]]))); io.unlinkSync(path.join(directory, name)) }
  for (const rel of Object.keys(sealed.directories).sort((a, b) => b.split('/').length - a.split('/').length || b.length - a.length)) { assert.deepEqual(stable(path.join(directory, rel), true), sealed.directories[rel]); io.rmdirSync(path.join(directory, rel)) }
}
function recordAndRetire(tracker, result, options = {}) {
  assert.equal(result.completed, true, 'Incomplete tests may not retire files')
  assert.equal(typeof result.passed, 'boolean'); assert.ok(result.evidence?.path && /^[a-f0-9]{64}$/.test(result.evidence.sha256))
  assert.equal(path.dirname(result.evidence.path), tracker.config.runRoot, 'TAP must belong to this run'); stable(result.evidence.path)
  const tap = fs.readFileSync(result.evidence.path); assert.equal(sha(tap), result.evidence.sha256)
  const regression = require('./m1-regression.cjs')
  const selftest = /^retention-selftest-[A-Za-z0-9]{6}$/.test(path.basename(tracker.config.runRoot))
  const totals = result.passed && !selftest ? regression.verifyRegression(tap.toString()) : regression.totals(tap.toString())
  const diagnostic = error => String(error.message).slice(0, 2048)
  if (result.passed) { assert.ok(totals.tests > 0); assert.equal(totals.tests, totals.pass); for (const key of ['fail', 'cancelled', 'skipped', 'todo']) assert.equal(totals[key], 0) }
  const rows = owners(tracker), plans = [], retained = [], safetyFailures = []
  for (const row of rows) {
    try { assert.equal((options.alive || alive)(row.pid), false, 'Creator is still alive/unknown') }
    catch (error) { retained.push({ path: row.path, reason: diagnostic(error) }); safetyFailures.push({ path: row.path, error: diagnostic(error) }); continue }
    if (!result.passed || !DISPOSABLE.test(path.basename(row.path))) { retained.push({ path: row.path, reason: result.passed ? 'Acceptance/unknown fixture retained' : 'Failed run retained for diagnosis' }); continue }
    try {
      assert.deepEqual(stable(row.path, true), row.identity, 'Owned directory replaced')
      plans.push({ ...row, snapshot: snapshot(row.path) })
    } catch (error) { retained.push({ path: row.path, reason: diagnostic(error) }); safetyFailures.push({ path: row.path, error: diagnostic(error) }) }
  }
  // This durable receipt exists BEFORE the first unlink; manifests preserve hashes, NOT raw revalidation ability.
  const sealed = { version: 1, completed: true, testPassed: result.passed, recordedAt: new Date().toISOString(), result, plans, retained, safetyFailures, scope: 'Registered disposable in-process Node unit fixtures only; acceptance/candidates/unregistered/link fixtures retained' }
  const cleanupPath = path.join(tracker.directory, 'cleanup.json')
  function requireVacant(file) {
    try { fs.lstatSync(file) } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    throw Error('Existing retention receipt: ' + path.basename(file))
  }
  requireVacant(path.join(tracker.directory, 'test-result-and-plan.json'))
  requireVacant(cleanupPath)
  const proof = (options.write || atomicJSON)(path.join(tracker.directory, 'test-result-and-plan.json'), sealed)
  assert.equal(proof.path, path.join(tracker.directory, 'test-result-and-plan.json'))
  assert.equal(proof.sha256, sha(Buffer.from(JSON.stringify(sealed, null, 2))))
  assert.equal(sha(fs.readFileSync(proof.path)), proof.sha256)
  const reserved = options.reserve?.({ plans, retained, safetyFailures, result, proof })
  if (options.beforeRemove) options.beforeRemove(plans)
  // Re-read all evidence just before deletion. A stale plan never grants permission.
  requireVacant(cleanupPath)
  stable(proof.path)
  assert.equal(sha(fs.readFileSync(proof.path)), proof.sha256)
  stable(result.evidence.path)
  assert.equal(sha(fs.readFileSync(result.evidence.path)), result.evidence.sha256)
  assert.deepEqual(owners(tracker), rows, 'Ownership journal changed')
  if (!safetyFailures.length) {
    for (const row of rows) assert.equal((options.alive || alive)(row.pid), false, 'Creator became active')
  }
  const deleted = [], failures = [...safetyFailures]
  for (const plan of safetyFailures.length ? [] : plans) {
    try { (options.remove || removeSealed)(plan.path, plan.snapshot, options.io || fs); deleted.push(plan.path) }
    catch (error) { failures.push({ path: plan.path, error: diagnostic(error) }); break }
  }
  for (const plan of plans) if (!deleted.includes(plan.path) && !failures.some(value => value.path === plan.path)) retained.push({ path: plan.path, reason: 'Cleanup aborted; original retained' })
  const cleanup = { completed: failures.length === 0, passed: failures.length === 0, deleted, retained, failures, plan: proof, rawEvidenceRetired: deleted.length > 0, exactOriginalFilesRecoverable: false, reconstruction: 'Use frozen test sources and recorded configuration; hashes cannot restore original file identities' }
  if (reserved !== undefined) assert.ok(Buffer.byteLength(JSON.stringify(cleanup, null, 2)) <= reserved, 'Cleanup exceeded its reservation')
  const writeCleanup = options.write || atomicJSON
  requireVacant(cleanupPath)
  writeCleanup(cleanupPath, cleanup)
  return cleanup
}
function currentRunUsage(tracker, { io = fs, attempts = 3 } = {}) {
  return retryMeasurement(() => {
    let bytes = measureOnce(tracker.config.runRoot, io).bytes
    const missing = []
    for (const row of owners(tracker, { final: false })) {
      try { io.lstatSync(row.path) } catch (error) { if (error.code === 'ENOENT') { missing.push(row.path); continue } throw error }
      assert.deepEqual(stable(row.path, true, io), row.identity); bytes += measureOnce(row.path, io).bytes
    }
    return { bytes, freeBytes: freeBytes(tracker.config.artifactRoot, io), missing }
  }, attempts)
}
function finishLifecycle(tracker, reportPath, report, release, { alive: isAlive = alive, io = fs } = {}) {
  assert.equal(reportPath, path.join(tracker.config.runRoot, 'report.json'))
  const pendingIdentity = stable(reportPath)
  const pending = fs.readFileSync(reportPath)
  const previous = JSON.parse(pending)
  assert.equal(previous.passed, false, 'Expected a non-passing report at the public path')
  assert.notEqual(previous.implementationRegressionPassed, true)
  const final = { ...report, lifecyclePending: false }
  try {
    const remaining = owners(tracker).filter(row => isAlive(row.pid))
    assert.equal(remaining.length, 0, 'Test creators still alive; retain storage lock for explicit review')
    final.lifecycleVerified = true
  } catch (error) {
    final.passed = false
    final.lifecycleVerified = false
    final.lifecycleIncomplete = true
    final.lifecycleError = error.message
  }
  if (!final.passed) {
    final.implementationRegressionPassed = false
    atomicJSON(reportPath, final, io)
    if (final.lifecycleVerified) release()
    return final
  }
  assert.equal(final.implementationRegressionPassed, true)
  assert.equal(final.retention?.passed, true, 'Cleanup must finish before publication')
  const stagingRoot = path.dirname(tracker.config.artifactRoot)
  assert.equal(stable(stagingRoot, true).dev, pendingIdentity.dev, 'Report staging must use the same volume')
  // Report readers accept files inside ui-artifacts, including leftover drafts.
  const staged = path.join(stagingRoot, '.m1-implementation-' + randomUUID() + '.pending')
  const bytes = Buffer.byteLength(JSON.stringify(final, null, 2))
  // The next owner may measure before commit, so publication must not increase root usage.
  assert.ok(pending.length >= bytes, 'Pending report reserves too few publication bytes')
  checkRunBudget(tracker, bytes)
  const stagedReceipt = atomicJSON(staged, final, io)
  const stagedIdentity = stable(staged)
  checkRunBudget(tracker, bytes, 0)
  release()
  assert.deepEqual(stable(reportPath), pendingIdentity, 'Pending report identity changed')
  assert.deepEqual(fs.readFileSync(reportPath), pending, 'Pending report bytes changed')
  assert.deepEqual(stable(staged), stagedIdentity, 'Staged report identity changed')
  assert.equal(sha(fs.readFileSync(staged)), stagedReceipt.sha256, 'Staged report bytes changed')
  // This rename is the commit. All fallible checks are complete before the report is consumable.
  io.renameSync(staged, reportPath)
  return final
}
function runDecision(usage) {
  assert.ok(Number.isSafeInteger(usage.bytes) && usage.bytes >= 0 && Number.isSafeInteger(usage.freeBytes) && usage.freeBytes >= 0)
  return { allowed: usage.bytes <= LIMITS.runBytes && usage.freeBytes >= LIMITS.reserveBytes, reason: usage.bytes > LIMITS.runBytes ? 'RUN_OVER_LIMIT' : usage.freeBytes < LIMITS.reserveBytes ? 'DISK_RESERVE_REACHED' : null }
}
function checkRunBudget(tracker, additionalBytes = 0, unwrittenBytes = additionalBytes) {
  const usage = currentRunUsage(tracker)
  const status = runDecision({ bytes: usage.bytes + additionalBytes, freeBytes: usage.freeBytes - unwrittenBytes })
  assert.ok(status.allowed, status.reason)
  assert.ok(measure(tracker.config.artifactRoot).bytes + additionalBytes <= LIMITS.totalBytes, 'ARTIFACTS_OVER_LIMIT')
}
function runBuild(mode, logPath, environment, tracker) {
  assert.ok(['local', 'cloud'].includes(mode))
  const target = path.join(tracker.config.runRoot, mode)
  return runNode([path.join(PROJECT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', target, '--emptyOutDir'], logPath, environment, tracker)
}
async function runSuite(args, logPath, environment, tracker) {
  const { regressionArgs } = require('./m1-regression.cjs')
  const tests = Object.fromEntries(fs.readdirSync(__dirname).map(name => ['scripts/' + name, true]))
  assert.equal(tracker.preload, path.join(__dirname, 'test-artifact-preload.cjs'))
  assert.deepEqual(args, ['--require', tracker.preload, ...regressionArgs(tests, path.join(tracker.config.runRoot, 'regression.tap'))],
    'Unexpected regression command')
  const result = await runNode(args, logPath, { ...environment, ...tracker.env }, tracker)
  return { ...result, retentionPreload: true }
}
async function runNode(args, logPath, environment, tracker) {
  assert.equal(path.dirname(logPath), tracker.config.runRoot)
  checkRunBudget(tracker)
  const child = require('node:child_process').spawn(process.execPath, args, { cwd: PROJECT, windowsHide: true, env: environment, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = '', bytes = 0, capacityError = null
  const capture = chunk => { bytes += chunk.length; if (bytes <= 256 * 1024) output += chunk.toString() }
  child.stdout.on('data', capture); child.stderr.on('data', capture)
  const timer = setInterval(() => {
    if (capacityError) return
    try { checkRunBudget(tracker) }
    catch (error) { capacityError = error; child.kill() } // Only our child handle, never a name/PID-wide kill.
  }, 5000)
  let exit
  try { exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })) }) }
  finally { clearInterval(timer) }
  fs.writeFileSync(logPath, output, { flag: 'wx' })
  if (capacityError) throw capacityError
  assert.equal(exit.code, 0, 'Child failed; fixtures retained'); assert.equal(exit.signal, null)
  checkRunBudget(tracker)
  return { executable: process.execPath, args, code: exit.code, signal: exit.signal, logPath, logHash: sha(Buffer.from(output)) }
}
if (require.main === module) {
  try { assert.ok(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === 'check')); const status = preflight(); console.log(JSON.stringify(status)); if (!status.ready) process.exitCode = 2 }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
module.exports = { LIMITS, ARTIFACTS, DISPOSABLE, sha, stable, measure, decision, preflight, atomicJSON, acquire, createTracker, owners, alive, snapshot, removeSealed, recordAndRetire, currentRunUsage, finishLifecycle, runDecision, runBuild, runSuite }
