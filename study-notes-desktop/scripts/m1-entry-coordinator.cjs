'use strict'
// Test-only locks. A single-root CLI and a nested validation run contend on the same file.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const LOCK = '.test-storage.lock'
const body = value => Buffer.from(JSON.stringify(value, null, 2))
const below = (dir, file) => {
  const rel = path.relative(dir, file)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}
function identity(io, file, directory = false) {
  assert.equal(path.resolve(file), file, 'Noncanonical input')
  const st = io.lstatSync(file, { bigint: true })
  assert.ok(!st.isSymbolicLink() && (directory ? st.isDirectory() : st.isFile() && st.nlink === 1n), 'Linked or invalid object')
  assert.equal(io.realpathSync(file), file, 'Noncanonical object')
  return { dev: st.dev, ino: st.ino, birthtimeNs: st.birthtimeNs }
}
function bindDirectory(io, dir) {
  const chain = []
  for (let d = dir; d !== path.dirname(d); d = path.dirname(d)) chain.push([d, identity(io, d, true)])
  return () => {
    for (const [d, id] of chain) assert.deepEqual(identity(io, d, true), id, 'Directory replaced')
  }
}
function readExact(io, file, expected, id) {
  assert.deepEqual(identity(io, file), id, 'File replaced')
  const fd = io.openSync(file, 'r')
  try {
    const s = io.fstatSync(fd, { bigint: true })
    assert.ok(s.ino === id.ino && s.dev === id.dev && s.nlink === 1n && s.size === BigInt(expected.length), 'Wrong object or length')
    assert.ok(expected.equals(io.readFileSync(fd)), 'Readback mismatch')
  } finally { io.closeSync(fd) }
  assert.deepEqual(identity(io, file), id, 'File changed during read')
}
function exclusive(io, file, bytes, onWritten) {
  const fd = io.openSync(file, 'wx', 0o600)
  let id
  try {
    io.writeFileSync(fd, bytes)
    const s = io.fstatSync(fd, { bigint: true })
    id = { dev: s.dev, ino: s.ino, birthtimeNs: s.birthtimeNs }
    // A sync or close failure must abort admission. Track the exact handle now
    // so rollback can verify this particular file, never just its pathname.
    if (onWritten) onWritten(id)
    io.fsyncSync(fd)
  } finally { io.closeSync(fd) }
  readExact(io, file, bytes, id)
  return id
}
function acquireGroup(roots, io = fs) {
  assert.equal(roots.length, 3)
  const [outer, legacy, inner] = roots
  assert.ok(below(outer, inner) && !below(outer, legacy) && !below(legacy, outer) && outer !== legacy, 'Wrong lock layout')
  return acquireLocks(roots, io)
}
function acquireLocks(roots, io) {
  const group = randomUUID(), owned = []
  let state = 'acquiring'
  function verify() {
    for (const row of owned) {
      row.checkParent()
      readExact(io, row.file, row.bytes, row.id)
    }
  }
  function release() {
    assert.ok(state === 'held' || state === 'acquiring', 'Release already attempted')
    state = 'releasing'
    verify() // Never start a partial release with a known corrupt lock.
    while (owned.length) {
      const row = owned.at(-1)
      row.checkParent()
      readExact(io, row.file, row.bytes, row.id)
      io.unlinkSync(row.file)
      // A contender may already have acquired the name. Never unlink a successor.
      let successor
      try { successor = identity(io, row.file) } catch (err) { if (err.code !== 'ENOENT') throw err }
      if (successor) assert.notDeepEqual(successor, row.id, 'Own lock remains')
      owned.pop()
    }
    state = 'released'
  }
  try {
    for (const dir of roots) {
      const checkParent = bindDirectory(io, dir)
      const file = path.join(dir, LOCK)
      const bytes = body({ version: 1, pid: process.pid, token: randomUUID(), group, startedAt: new Date().toISOString() })
      exclusive(io, file, bytes, id => owned.push({ file, id, bytes, checkParent }))
    }
    verify()
    state = 'held'
    const lockBytes = owned.reduce((sum, row) => sum + row.bytes.length, 0)
    return { group, lockBytes, release, check() { assert.equal(state, 'held'); verify() } }
  } catch (error) {
    // Never guess ownership of a partially written file, even on an I/O error.
    try { release() } catch (rollback) { throw new AggregateError([error, rollback], 'Lock rollback failed') }
    throw error
  }
}
function checkTail({ limits, before, total, run, free, bytes, staged, lockBytes = 0 }) {
  assert.equal(typeof staged, 'boolean')
  for (const n of [before, total, run, free, bytes, lockBytes, limits.totalBytes, limits.runBytes, limits.reserveBytes]) assert.ok(Number.isSafeInteger(n) && n >= 0, 'Unknown tail budget')
  // A run may have unregistered descendants. The whole-tree delta is a second lower bound.
  const peak = Math.max(total - before, run)
  assert.ok(peak <= limits.runBytes - bytes - lockBytes, 'Run tail exceeds budget')
  assert.ok(total <= limits.totalBytes - bytes, 'Whole-tree tail exceeds budget')
  assert.ok(free - (staged ? 0 : bytes) >= limits.reserveBytes, 'Tail violates free reserve')
}
function validateLayout(roots, stageRoot, io) {
  const verifyStage = bindDirectory(io, stageRoot)
  for (const root of roots) {
    assert.ok(root !== stageRoot && !below(root, stageRoot), 'Draft location inside an artifact tree')
    assert.equal(identity(io, root, true).dev, identity(io, stageRoot, true).dev, 'Different volume')
  }
  return verifyStage
}
// All out-of-process work must be joined by execute and independently checked by verifyExit.
// authorize and verifyExit must affirm this exact round, never a prior successful run.
async function coordinated(options, execute) {
  const { outer, legacy, inner, stageRoot, policy, authorize, verifyExit, io = fs } = options
  const roots = [outer, legacy, inner]
  const verifyStage = validateLayout(roots, stageRoot, io)
  const held = acquireGroup(roots, io)
  const round = held.group
  let capacity
  try {
    capacity = policy.preflight(outer)
    assert.equal(capacity.directory, outer, 'Wrong accounting root')
    assert.equal(capacity.measured.bytes, capacity.usedBytes)
    assert.ok(capacity.ready === true && policy.decision(capacity.usedBytes, capacity.freeBytes).ready, 'Admission denied')
    assert.equal(await authorize({ round, capacity }), round, 'Missing current admission')
    held.check()
  } catch (err) {
    held.release()
    throw err
  }
  // No blanket finally. An unexpected throw after the workload starts cannot prove exit.
  let tracker, verifyRun, owner
  const execution = await execute(capacity, t => {
    assert.ok(!tracker, 'Multiple run registrations')
    assert.equal(t.config.artifactRoot, inner)
    assert.equal(path.dirname(t.config.runRoot), inner)
    assert.match(path.basename(t.config.runRoot), /^(?:m1-execution-implementation|retention-selftest)-[A-Za-z0-9]{6}$/)
    assert.equal(t.config.creator, process.pid)
    assert.equal(t.directory, path.join(t.config.runRoot, 'retention'))
    verifyRun = bindDirectory(io, t.config.runRoot)
    const file = path.join(t.directory, 'owner.json')
    owner = { file, id: identity(io, file), bytes: body(t.config) }
    readExact(io, file, owner.bytes, owner.id)
    tracker = t
  }, round)
  assert.ok(tracker, 'Missing registration')
  const reportPath = path.join(tracker.config.runRoot, 'report.json')
  const report = JSON.parse(JSON.stringify(execution))
  assert.equal(report.completed, true)
  const pending = body({ ...report, passed: false, implementationRegressionPassed: false, lifecyclePending: true, testPassedBeforeLifecycle: report.passed })
  const pendingId = identity(io, reportPath)
  function checkPublic() {
    verifyRun()
    readExact(io, owner.file, owner.bytes, owner.id)
    readExact(io, reportPath, pending, pendingId)
  }
  function creatorsExited() {
    checkPublic()
    for (const row of policy.owners(tracker)) assert.equal(policy.alive(row.pid), false, 'Creator active')
  }
  held.check()
  creatorsExited()
  assert.equal(await verifyExit({ round, tracker, reportPath }), round, 'Exit unverified')
  held.check()
  creatorsExited()
  const final = { ...report, lifecyclePending: false, lifecycleVerified: true }
  if (report.passed === false) {
    final.implementationRegressionPassed = false
    policy.atomicJSON(reportPath, final, io)
    held.release()
    return final
  }
  assert.equal(report.passed, true)
  assert.equal(report.implementationRegressionPassed, true)
  assert.ok(report.retention?.passed === true && report.retention.completed === true, 'Cleanup unverified')
  const bytes = body(final)
  assert.ok(pending.length >= bytes.length, 'Insufficient pending reservation')
  assert.ok(bytes.length <= 4 * 1024 ** 2, 'Result exceeds reader bound')
  const stagedFile = path.join(stageRoot, '.m1-implementation-' + round + '.pending')
  function budget(staged) {
    const usage = policy.currentRunUsage(tracker)
    const total = policy.measure(outer).bytes
    // The post-lock baseline already includes two of the locks. Charge all three
    // to the round, even the short-lived compatibility lock in the legacy tree.
    checkTail({ limits: policy.LIMITS, before: capacity.usedBytes, total, run: usage.bytes, lockBytes: held.lockBytes,
      free: usage.freeBytes, bytes: bytes.length, staged })
  }
  budget(false)
  verifyStage()
  const stageId = exclusive(io, stagedFile, bytes)
  assert.equal(stageId.dev, pendingId.dev)
  if (options.verifyDraft) {
    assert.equal(await options.verifyDraft({ stagedFile, reportPath, round }), round, 'Draft not isolated')
    verifyStage()
    readExact(io, stagedFile, bytes, stageId)
  }
  budget(true)
  creatorsExited()
  held.release()
  // Nothing but non-growing replacement is permitted after the last check.
  verifyStage()
  checkPublic()
  readExact(io, stagedFile, bytes, stageId)
  io.renameSync(stagedFile, reportPath)
  return final
}

function acquireSingle(directory, io = fs) {
  const held = acquireLocks([directory], io)
  return Object.assign(held.release, { check: held.check, group: held.group, lockBytes: held.lockBytes })
}

// The ordinary CLIs retain their artifacts. Only a separate, fully verified
// lifecycle may retire fixtures. No proof about other volumes is inferred here.
async function runEntry(execute, policy = require('./test-artifact-policy.cjs')) {
  assert.equal(process.argv.length, 2, 'Unexpected command arguments')
  const root = policy.ARTIFACTS
  fs.mkdirSync(root, { recursive: true })
  const unlock = policy.acquire(root)
  let before
  try {
    before = policy.preflight(root)
    if (before.ready !== true) {
      console.error(JSON.stringify({ phase: 'storage-admission', reasons: before.reasons }))
      process.exitCode = 2
    } else {
      assert.equal(before.directory, root)
      assert.equal(before.measured.bytes, before.usedBytes)
      assert.ok(policy.decision(before.usedBytes, before.freeBytes).ready)
      unlock.check()
    }
  } catch (error) {
    unlock()
    throw error
  }
  if (before.ready !== true) { unlock(); return }

  // The entry must join its children before returning its report. An unexpected
  // exception cannot prove that this happened, so retain the lock for inspection.
  const { reportPath, report, summary } = await execute()
  unlock.check()
  const dir = path.dirname(reportPath)
  assert.equal(path.dirname(dir), root)
  assert.equal(path.basename(reportPath), 'report.json')
  const verifyRun = bindDirectory(fs, dir)
  const bytes = body(report)
  const result = JSON.parse(bytes)
  assert.equal(typeof result.passed, 'boolean')
  assert.equal(result.passed, summary.passed)
  const budget = require('./m1-run-budget.cjs')
  budget.checkSize('report', bytes.length)
  const current = policy.preflight(root)
  const growth = current.usedBytes - before.usedBytes
  assert.ok(growth >= 0 && growth <= budget.body, 'Unverified activity growth')
  checkTail({ limits: policy.LIMITS, before: before.usedBytes, total: current.usedBytes,
    run: growth, free: current.freeBytes, bytes: bytes.length, staged: false, lockBytes: unlock.lockBytes })

  if (!result.passed) {
    exclusive(fs, reportPath, bytes)
    unlock()
    process.exitCode = 1
  } else {
    // A release failure must not leave a positive report. Reserve its full
    // length first, so the final rename cannot grow the next owner's baseline.
    const pending = Buffer.from('{"passed":false,"lifecyclePending":true}')
    assert.ok(bytes.length >= pending.length)
    const reserved = Buffer.alloc(bytes.length, 32)
    pending.copy(reserved)
    const id = exclusive(fs, reportPath, reserved)
    const stageRoot = path.dirname(root)
    const verifyStage = bindDirectory(fs, stageRoot)
    assert.equal(identity(fs, stageRoot, true).dev, id.dev)
    const stage = path.join(stageRoot, '.m1-implementation-' + unlock.group + '.pending')
    const room = policy.preflight(root)
    checkTail({ limits: policy.LIMITS, before: before.usedBytes, total: room.usedBytes,
      run: growth + bytes.length, free: room.freeBytes, bytes: bytes.length, staged: false, lockBytes: unlock.lockBytes })
    const draft = exclusive(fs, stage, bytes)
    function checkFiles() {
      verifyRun()
      verifyStage()
      readExact(fs, reportPath, reserved, id)
      readExact(fs, stage, bytes, draft)
    }
    checkFiles()
    const finalSpace = policy.preflight(root)
    assert.ok(finalSpace.usedBytes >= room.usedBytes, 'Missing bytes before handoff')
    checkTail({ limits: policy.LIMITS, before: before.usedBytes, total: finalSpace.usedBytes,
      run: growth + bytes.length, free: finalSpace.freeBytes, bytes: bytes.length, staged: true, lockBytes: unlock.lockBytes })
    unlock()
    checkFiles()
    fs.renameSync(stage, reportPath)
  }
  console.log(JSON.stringify(summary))
}
module.exports = { acquireGroup, acquireSingle, runEntry, checkTail, coordinated }
