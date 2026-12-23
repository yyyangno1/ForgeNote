const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const { spawnSync } = require('node:child_process'), { randomUUID } = require('node:crypto')
const policy = require('./test-artifact-policy.cjs'), { LIMITS, decision, measure, atomicJSON, stable, snapshot, recordAndRetire, removeSealed } = policy
const artifacts = path.resolve(__dirname, '../ui-artifacts')
fs.mkdirSync(artifacts, { recursive: true })
stable(artifacts, true)
async function isolated(action) {
  const base = fs.mkdtempSync(path.join(artifacts, 'retention-selftest-'))
  const identity = stable(base, true)
  const result = await action(base)
  assert.equal(path.dirname(base), artifacts)
  assert.match(path.basename(base), /^retention-selftest-[A-Za-z0-9]{6}$/)
  assert.deepEqual(stable(base, true), identity)
  assert.ok(measure(base).bytes < 128 * 1024)
  fs.rmSync(base, { recursive: true })
  return result
}
function scenario(base, name = 'm1-coordinator-') {
  const run = fs.mkdtempSync(path.join(base, 'retention-selftest-')), tracker = policy.createTracker(run, base)
  const fixture = fs.mkdtempSync(path.join(base, name)); fs.writeFileSync(path.join(fixture, 'notes.json'), JSON.stringify({ synthetic: true, seed: 101 }))
  const row = { version: 1, token: tracker.config.token, pid: 2147483647, path: fixture, identity: stable(fixture, true) }
  atomicJSON(path.join(tracker.directory, 'owners', row.pid + '-' + randomUUID() + '.json'), row)
  const tap = path.join(run, 'regression.tap'); fs.writeFileSync(tap, '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n')
  const result = { completed: true, passed: true, sourceHashes: { fixture: 'frozen' }, evidence: { path: tap, sha256: policy.sha(fs.readFileSync(tap)) } }
  return { run, tracker, fixture, row, result }
}
test('quota has explicit whole-root ten GiB, four GiB run and ten GiB disk reserve', () => {
  assert.deepEqual(LIMITS, { totalBytes: 10 * 1024 ** 3, runBytes: 4 * 1024 ** 3, reserveBytes: 10 * 1024 ** 3 })
  assert.equal(decision(6 * 1024 ** 3, 14 * 1024 ** 3).ready, true)
})
test('capacity failure refuses the entry, builds and regression before starting work', async () => {
  assert.deepEqual(decision(112 * 1024 ** 3, 100 * 1024 ** 3).reasons, ['ARTIFACTS_OVER_LIMIT'])
  const program = "const p=require(" + JSON.stringify(path.join(__dirname, 'test-artifact-policy.cjs')) + ");p.acquire=()=>()=>console.log('LOCK_RELEASED');p.preflight=()=>({ready:false,reasons:['ARTIFACTS_OVER_LIMIT']});require('fs/promises').mkdtemp=async()=>{throw Error('UNEXPECTED_FIXTURE')};process.argv=[process.execPath," + JSON.stringify(path.join(__dirname, 'm1-execution-implementation-check.cjs')) + "];require(process.argv[1]);"
  const child = spawnSync(process.execPath, ['-e', program], { env: require('../electron/restore-process').cleanEnvironment(), windowsHide: true, encoding: 'utf8', timeout: 10000 })
  assert.equal(child.status, 2, child.stderr); assert.ok(child.stderr.includes('storage-admission')); assert.ok(child.stdout.includes('LOCK_RELEASED')); assert.equal(child.stderr.includes('UNEXPECTED_FIXTURE'), false)
  await isolated(async base => {
    const sample = scenario(base)
    const childProcess = require('node:child_process')
    const spawn = childProcess.spawn
    const statfs = fs.statfsSync
    let started = 0
    childProcess.spawn = () => { started++; throw Error('unexpected start') }
    fs.statfsSync = () => ({ bavail: LIMITS.reserveBytes - 1, bsize: 1 })
    try {
      const logPath = path.join(sample.run, 'local.log')
      await assert.rejects(policy.runBuild('local', logPath, {}, sample.tracker), /DISK_RESERVE_REACHED/)
      const inventory = Object.fromEntries(fs.readdirSync(__dirname).map(name => ['scripts/' + name, true]))
      const args = ['--require', sample.tracker.preload, ...require('./m1-regression.cjs').regressionArgs(inventory, path.join(sample.run, 'regression.tap'))]
      await assert.rejects(policy.runSuite(args.slice(0, -1), logPath, {}, sample.tracker), /Unexpected regression command/)
      await assert.rejects(policy.runSuite(['--require', sample.tracker.preload, '--test', 'scripts/*.test.cjs'], logPath, {}, sample.tracker), /Unexpected regression command/)
      await assert.rejects(policy.runSuite(args, logPath, {}, sample.tracker), /DISK_RESERVE_REACHED/)
      assert.equal(started, 0)
      assert.equal(fs.existsSync(logPath), false)
    } finally {
      childProcess.spawn = spawn
      fs.statfsSync = statfs
    }
  })
})
test('run headroom and disk reserve both fail closed with valid boundary values', () => {
  assert.ok(decision(6 * 1024 ** 3 + 1, 100 * 1024 ** 3).reasons.includes('INSUFFICIENT_RUN_HEADROOM'))
  assert.ok(decision(0, 14 * 1024 ** 3 - 1).reasons.includes('INSUFFICIENT_DISK_RESERVE'))
})
test('run circuit breaker refuses over-budget, low-space and unknown usage', () => {
  assert.equal(policy.runDecision({ bytes: LIMITS.runBytes, freeBytes: LIMITS.reserveBytes }).allowed, true)
  assert.equal(policy.runDecision({ bytes: LIMITS.runBytes + 1, freeBytes: LIMITS.reserveBytes }).reason, 'RUN_OVER_LIMIT')
  assert.equal(policy.runDecision({ bytes: 0, freeBytes: LIMITS.reserveBytes - 1 }).reason, 'DISK_RESERVE_REACHED')
  assert.throws(() => policy.runDecision({ bytes: NaN, freeBytes: 0 }))
})
test('invalid or unknown measurements are not interpreted as zero', () => { for (const bad of [NaN, -1, undefined, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => decision(bad, 100)); assert.throws(() => measure(path.join(artifacts, 'does-not-exist-' + randomUUID()))) })
test('measurement does not follow directory junctions outside the measured root', () => isolated(base => {
  const outside = path.join(base, 'outside'), inside = path.join(base, 'inside'); fs.mkdirSync(outside); fs.mkdirSync(inside); fs.writeFileSync(path.join(outside, 'sentinel'), 'SAFE')
  fs.symlinkSync(outside, path.join(inside, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  const measured = measure(inside); assert.equal(measured.bytes, 0); assert.equal(measured.links, 1); assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'SAFE')
}))

test('atomic rename between readdir and lstat discards partial totals and retries the whole scan', () => isolated(base => {
  fs.writeFileSync(path.join(base, 'kept'), '1234'); fs.writeFileSync(path.join(base, 'before'), '1234567')
  let scans = 0
  const measured = measure(base, { io: { ...fs, readdirSync(file, ...args) { const entries = fs.readdirSync(file, ...args); if (file === base && ++scans === 1) fs.renameSync(path.join(base, 'before'), path.join(base, 'after')); return entries } } })
  assert.equal(scans, 2); assert.equal(measured.bytes, 11); assert.equal(measured.files, 2)
}))

test('unsettled ENOENT is bounded and unknown; permission or identity errors are never retried as zero', () => isolated(base => {
  const target = path.join(base, 'changing'); fs.writeFileSync(target, 'DATA')
  for (const kind of ['ENOENT', 'EACCES', 'noncanonical']) {
    let scans = 0
    const io = { ...fs, readdirSync(...args) { scans++; return fs.readdirSync(...args) }, lstatSync(file, ...args) { if (file === target && kind !== 'noncanonical') throw Object.assign(Error(kind), { code: kind }); return fs.lstatSync(file, ...args) }, realpathSync(file) { return kind === 'noncanonical' && file === base ? file + '-different' : fs.realpathSync(file) } }
    assert.throws(() => measure(base, { io }), error => kind === 'ENOENT' ? error.code === 'CAPACITY_MEASUREMENT_UNSTABLE' && error.attempts === 3 && error.cause.code === 'ENOENT' : kind === 'EACCES' ? error.code === 'EACCES' : /Noncanonical/.test(error.message))
    assert.equal(scans, kind === 'ENOENT' ? 3 : kind === 'EACCES' ? 1 : 0)
  }
}))
test('atomic receipt is synced, read back and has exact bytes hash', () => isolated(base => { const file = path.join(base, 'report.json'), result = atomicJSON(file, { completed: false, passed: false }); assert.equal(result.sha256, policy.sha(fs.readFileSync(file))); atomicJSON(file, { completed: true, passed: true }); assert.equal(JSON.parse(fs.readFileSync(file)).completed, true) }))
test('ENOSPC while writing never truncates a previous receipt', () => isolated(base => {
  const file = path.join(base, 'report.json'); atomicJSON(file, { passed: false }); const before = fs.readFileSync(file)
  assert.throws(() => atomicJSON(file, { passed: true }, { ...fs, writeFileSync() { throw Object.assign(Error('disk full'), { code: 'ENOSPC' }) } }), /disk full/); assert.deepEqual(fs.readFileSync(file), before)
}))
test('sync or rename failures do not replace previous receipt', () => isolated(base => {
  for (const method of ['fsyncSync', 'renameSync']) { const file = path.join(base, method + '.json'); atomicJSON(file, { passed: false }); const before = fs.readFileSync(file); assert.throws(() => atomicJSON(file, { passed: true }, { ...fs, [method]() { throw Error(method) } }), new RegExp(method)); assert.deepEqual(fs.readFileSync(file), before) }
}))
test('receipt readback mismatch is an error, never deletion authority', () => isolated(base => { assert.throws(() => atomicJSON(path.join(base, 'report.json'), { passed: true }, { ...fs, readFileSync() { return Buffer.from('wrong') } }), /readback differs/) }))
test('exclusive lock rejects second owner, then can be reacquired after exact release', () => isolated(base => {
  const release = policy.acquire(base); assert.throws(() => policy.acquire(base), /EEXIST/); release(); const release2 = policy.acquire(base); release2(); assert.equal(fs.existsSync(path.join(base, '.test-storage.lock')), false)
}))
test('lock ownership change is never silently reclaimed or removed', () => isolated(base => { const release = policy.acquire(base), file = path.join(base, '.test-storage.lock'); const row = JSON.parse(fs.readFileSync(file)); row.token = randomUUID(); fs.writeFileSync(file, JSON.stringify(row)); assert.throws(release); assert.ok(fs.existsSync(file)) }))
test('three seeds record full manifests before deleting registered disposable fixtures', () => isolated(base => {
  for (const seed of [101, 202, 303]) { const value = scenario(base); fs.writeFileSync(path.join(value.fixture, 'seed.json'), JSON.stringify({ seed })); const done = recordAndRetire(value.tracker, value.result, { alive: () => false }); assert.equal(done.passed, true); assert.deepEqual(done.deleted, [value.fixture]); assert.equal(fs.existsSync(value.fixture), false); const receipt = JSON.parse(fs.readFileSync(done.plan.path)); assert.equal(receipt.result.evidence.sha256, value.result.evidence.sha256); assert.equal(receipt.plans[0].snapshot.files['seed.json'].sha256, policy.sha(Buffer.from(JSON.stringify({ seed })))); assert.ok(fs.existsSync(value.result.evidence.path)) }
}))
test('incomplete outcome, wrong TAP hash or receipt write failure cannot delete', () => isolated(base => {
  const value = scenario(base)
  assert.throws(() => recordAndRetire(value.tracker, { ...value.result, completed: false }))
  assert.throws(() => recordAndRetire(value.tracker, { ...value.result, evidence: { ...value.result.evidence, sha256: '0'.repeat(64) } }))
  assert.throws(() => recordAndRetire(value.tracker, value.result, { alive: () => false, write() { throw Error('ENOSPC') } }), /ENOSPC/)
  assert.ok(fs.existsSync(value.fixture))
}))
test('failed tests and still-live creators retain their fixtures', () => isolated(base => {
  for (const kind of ['failed', 'alive']) { const value = scenario(base); const done = recordAndRetire(value.tracker, { ...value.result, passed: kind !== 'failed' }, { alive: () => kind === 'alive' }); assert.equal(done.passed, kind === 'failed'); assert.equal(done.deleted.length, 0); assert.equal(done.retained.length, 1); assert.ok(fs.existsSync(value.fixture)) }
}))
test('unregistered and acceptance fixtures are not cleaned by a before/after difference', () => isolated(base => {
  const value = scenario(base, 'm1-todo-guarded-'), stranger = fs.mkdtempSync(path.join(base, 'm1-coordinator-')); const done = recordAndRetire(value.tracker, value.result, { alive: () => false }); assert.equal(done.deleted.length, 0); assert.ok(fs.existsSync(value.fixture)); assert.ok(fs.existsSync(stranger))
}))
test('forged ownership outside artifact root is rejected before any deletion', () => isolated(base => {
  const value = scenario(base), owner = path.join(value.tracker.directory, 'owners', fs.readdirSync(path.join(value.tracker.directory, 'owners'))[0]); const row = JSON.parse(fs.readFileSync(owner)); row.path = path.dirname(base); atomicJSON(owner, row); assert.throws(() => recordAndRetire(value.tracker, value.result, { alive: () => false })); assert.ok(fs.existsSync(value.fixture))
}))
test('directory replacement is retained instead of deleting the replacement', () => isolated(base => {
  const value = scenario(base), preserved = value.fixture + '-preserved'; fs.renameSync(value.fixture, preserved); fs.mkdirSync(value.fixture); fs.writeFileSync(path.join(value.fixture, 'replacement'), 'KEEP'); const done = recordAndRetire(value.tracker, value.result, { alive: () => false }); assert.equal(done.deleted.length, 0); assert.equal(fs.readFileSync(path.join(value.fixture, 'replacement'), 'utf8'), 'KEEP')
}))
test('junction and hard-link fixtures cannot authorize deletion of external sentinel', () => isolated(base => {
  for (const kind of ['junction', 'hardlink']) { const value = scenario(base), outside = path.join(base, 'outside-' + kind); fs.mkdirSync(outside); const sentinel = path.join(outside, 'sentinel'); fs.writeFileSync(sentinel, 'SAFE'); if (kind === 'junction') fs.symlinkSync(outside, path.join(value.fixture, 'link'), process.platform === 'win32' ? 'junction' : 'dir'); else fs.linkSync(sentinel, path.join(value.fixture, 'hard')); const done = recordAndRetire(value.tracker, value.result, { alive: () => false }); assert.equal(done.deleted.length, 0); assert.equal(fs.readFileSync(sentinel, 'utf8'), 'SAFE') }
}))
test('mutation after durable plan prevents deletion and reports cleanup failure', () => isolated(base => {
  const value = scenario(base), done = recordAndRetire(value.tracker, value.result, { alive: () => false, beforeRemove() { fs.writeFileSync(path.join(value.fixture, 'notes.json'), 'CHANGED') } }); assert.equal(done.passed, false); assert.equal(done.deleted.length, 0); assert.ok(fs.existsSync(value.fixture)); assert.ok(fs.existsSync(done.plan.path))
}))
test('unlink permission failure is reported separately from the successful test outcome', () => isolated(base => {
  const value = scenario(base), done = recordAndRetire(value.tracker, value.result, { alive: () => false, io: { ...fs, unlinkSync() { throw Error('EACCES') } } }); assert.equal(done.passed, false); assert.equal(JSON.parse(fs.readFileSync(done.plan.path)).testPassed, true); assert.ok(fs.existsSync(value.fixture))
}))
test('real Node preload journals promise, callback and sync mkdtemp without redirect', () => isolated(base => {
  const tracker = policy.createTracker(base), program = "const fs=require('fs'),p=require('path'),root=" + JSON.stringify(artifacts) + "; (async()=>{await fs.promises.mkdtemp(p.join(root,'m1-coordinator-')); await new Promise((a,b)=>fs.mkdtemp(p.join(root,'m1-coordinator-'),e=>e?b(e):a())); fs.mkdtempSync(p.join(root,'m1-coordinator-'));})().catch(e=>{console.error(e);process.exitCode=1})"
  const child = spawnSync(process.execPath, ['--require', tracker.preload, '-e', program], { env: { ...process.env, ...tracker.env }, windowsHide: true, encoding: 'utf8', timeout: 10000 }); assert.equal(child.status, 0, child.stderr)
  const rows = policy.owners(tracker); assert.equal(rows.length, 3); assert.ok(rows.every(row => row.pid !== process.pid && path.dirname(row.path) === artifacts))
  const tap = path.join(base, 'regression.tap'); fs.writeFileSync(tap, '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'); const done = recordAndRetire(tracker, { completed: true, passed: true, evidence: { path: tap, sha256: policy.sha(fs.readFileSync(tap)) } }); assert.equal(done.deleted.length, 3)
}))
test('in-progress owner temp is counted but never parsed; final incomplete journal refuses retirement', () => isolated(base => {
  const value = scenario(base), temporary = path.join(value.tracker.directory, 'owners', '1-' + randomUUID() + '.json.' + randomUUID() + '.tmp'); fs.writeFileSync(temporary, '{partial')
  assert.equal(policy.owners(value.tracker, { final: false }).length, 1); assert.throws(() => policy.owners(value.tracker), /Uncommitted/)
  assert.throws(() => recordAndRetire(value.tracker, value.result, { alive: () => false })); assert.ok(fs.existsSync(value.fixture))
}))
test('permission errors during run measurement are not silently counted as missing', () => isolated(base => {
  const value = scenario(base), original = fs.lstatSync
  fs.lstatSync = function (file, ...rest) { if (file === value.fixture) throw Object.assign(Error('No access'), { code: 'EACCES' }); return original.call(this, file, ...rest) }
  try { assert.throws(() => policy.currentRunUsage(value.tracker), /No access/) } finally { fs.lstatSync = original }
}))

test('fixture self-cleanup after the runtime root probe is remeasured and explicitly reported missing', () => isolated(base => {
  const value = scenario(base); let removed = false
  const usage = policy.currentRunUsage(value.tracker, { io: { ...fs, lstatSync(file, ...args) { const stat = fs.lstatSync(file, ...args); if (file === value.fixture && !removed) { removed = true; removeSealed(value.fixture, snapshot(value.fixture)); } return stat } } })
  assert.equal(removed, true); assert.deepEqual(usage.missing, [value.fixture]); assert.ok(usage.bytes > 0); assert.equal(usage.bytes, measure(value.run).bytes)
}))

test('live non-disposable creators block cleanup and cannot publish a green final report', () => isolated(base => {
  const value = scenario(base, 'm1-todo-guarded-'), release = policy.acquire(base), reportPath = path.join(value.run, 'report.json')
  atomicJSON(reportPath, { passed: false, lifecyclePending: true })
  const cleanup = recordAndRetire(value.tracker, value.result, { alive: () => true }); assert.equal(cleanup.passed, false); assert.equal(cleanup.deleted.length, 0)
  const candidate = { ...value.result, retention: cleanup }
  const failed = policy.finishLifecycle(value.tracker, reportPath, candidate, release, { alive: () => true })
  assert.equal(failed.passed, false); assert.equal(failed.lifecycleIncomplete, true); assert.equal(failed.lifecycleVerified, false); assert.equal(JSON.parse(fs.readFileSync(reportPath)).passed, false)
  assert.ok(fs.existsSync(value.fixture)); assert.ok(fs.existsSync(value.result.evidence.path)); assert.ok(fs.existsSync(path.join(base, '.test-storage.lock')))
  atomicJSON(reportPath, { ...candidate, passed: false, implementationRegressionPassed: false, lifecyclePending: true, testPassedBeforeLifecycle: true })
  let nextRelease, reservedBytes
  const passed = policy.finishLifecycle(value.tracker, reportPath, { ...value.result, implementationRegressionPassed: true, retention: { passed: true } }, () => {
    assert.equal(JSON.parse(fs.readFileSync(reportPath)).passed, false)
    reservedBytes = fs.statSync(reportPath).size
    release()
    nextRelease = policy.acquire(base)
  }, { alive: () => false })
  try {
    assert.equal(passed.passed, true)
    assert.equal(passed.lifecycleVerified, true)
    assert.equal(passed.lifecyclePending, false)
    assert.deepEqual(JSON.parse(fs.readFileSync(reportPath)), passed)
    assert.ok(fs.statSync(reportPath).size <= reservedBytes, 'A preceding commit cannot increase usage after handoff')
  } finally { nextRelease() }
  for (const failure of ['sync', 'readback', 'release', 'rename', 'budget', 'too-small']) {
    const artifactRoot = fs.mkdtempSync(path.join(base, 'private-root-'))
    const sample = scenario(artifactRoot)
    const reportPath = path.join(sample.run, 'report.json')
    const result = { ...sample.result, implementationRegressionPassed: true, retention: { passed: true } }
    const pending = failure === 'too-small' ? { passed: false, implementationRegressionPassed: false } :
      { ...result, passed: false, implementationRegressionPassed: false, lifecyclePending: true, testPassedBeforeLifecycle: true }
    atomicJSON(reportPath, pending)
    const locked = policy.acquire(artifactRoot)
    const lockPath = path.join(artifactRoot, '.test-storage.lock')
    let released = false
    const io = {
      ...fs,
      fsyncSync(fd) {
        if (failure === 'sync') throw Error('synthetic sync failure')
        return fs.fsyncSync(fd)
      },
      readFileSync(file, ...args) {
        if (failure === 'readback' && file.endsWith('.pending')) throw Error('synthetic readback failure')
        return fs.readFileSync(file, ...args)
      },
      renameSync(from, to) {
        if (JSON.parse(fs.readFileSync(from)).passed) {
          assert.ok(path.relative(artifactRoot, from).startsWith('..' + path.sep), 'A green draft is visible to legacy consumers')
          if (failure === 'rename' && to === reportPath) throw Error('synthetic rename failure')
        }
        return fs.renameSync(from, to)
      }
    }
    const realSpace = fs.statfsSync
    if (failure === 'budget') fs.statfsSync = () => ({ bavail: LIMITS.reserveBytes, bsize: 1 })
    try {
      assert.throws(() => policy.finishLifecycle(sample.tracker, reportPath, result, () => {
        assert.deepEqual(JSON.parse(fs.readFileSync(reportPath)), pending)
        if (failure === 'release') throw Error('synthetic release failure')
        locked()
        released = true
      }, { alive: () => false, io }), {
        budget: /DISK_RESERVE_REACHED/, 'too-small': /reserves too few publication bytes/
      }[failure] || new RegExp('synthetic ' + failure + ' failure'))
    } finally { fs.statfsSync = realSpace }
    assert.deepEqual(JSON.parse(fs.readFileSync(reportPath)), pending)
    assert.equal(released, failure === 'rename')
    assert.equal(fs.existsSync(lockPath), failure !== 'rename')
    assert.ok(fs.existsSync(sample.result.evidence.path))
    if (!released) locked()
  }
}))
test('self-retirement and wrong receipt bytes cannot delete evidence or fixture', () => isolated(base => {
  const value = scenario(base)
  assert.throws(() => recordAndRetire(value.tracker, value.result, { alive: () => false, write(file) { return atomicJSON(file, { forged: true }) } }))
  const owner = path.join(value.tracker.directory, 'owners', fs.readdirSync(path.join(value.tracker.directory, 'owners'))[0]), row = JSON.parse(fs.readFileSync(owner)); row.path = value.run; atomicJSON(owner, row)
  assert.throws(() => recordAndRetire(value.tracker, value.result, { alive: () => false }), /retire itself/); assert.ok(fs.existsSync(value.result.evidence.path)); assert.ok(fs.existsSync(value.fixture))
}))
test('a successful flag with failed or incomplete TAP does not authorize cleanup', () => isolated(base => {
  const value = scenario(base); fs.writeFileSync(value.result.evidence.path, '# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n'); value.result.evidence.sha256 = policy.sha(fs.readFileSync(value.result.evidence.path)); assert.throws(() => recordAndRetire(value.tracker, value.result, { alive: () => false })); assert.ok(fs.existsSync(value.fixture))
}))
test('real Node test workers inherit explicit preload and retire only after full TAP completion', () => isolated(base => {
  const tracker = policy.createTracker(base), script = path.join(base, 'tiny.test.cjs')
  fs.writeFileSync(script, "const test=require('node:test'),fs=require('node:fs'),p=require('node:path');test('tiny owned fixture',async()=>{const d=await fs.promises.mkdtemp(p.join(" + JSON.stringify(artifacts) + ",'m1-coordinator-'));fs.writeFileSync(p.join(d,'seed.json'),'{\"seed\":303}')})")
  const child = spawnSync(process.execPath, ['--require', tracker.preload, '--test', '--test-reporter=tap', script], { env: { ...require('../electron/restore-process').cleanEnvironment(), ...tracker.env }, windowsHide: true, encoding: 'utf8', timeout: 10000 }); assert.equal(child.status, 0, child.stderr)
  const rows = policy.owners(tracker); assert.equal(rows.length, 1, JSON.stringify({ stdout: child.stdout, stderr: child.stderr, testContext: process.env.NODE_TEST_CONTEXT })); assert.notEqual(rows[0].pid, child.pid)
  const tap = path.join(base, 'regression.tap'); fs.writeFileSync(tap, child.stdout); const done = recordAndRetire(tracker, { completed: true, passed: true, evidence: { path: tap, sha256: policy.sha(fs.readFileSync(tap)) } }); assert.equal(done.passed, true); assert.equal(done.deleted.length, 1); assert.ok(fs.existsSync(tap))
}))

test('full run cannot retire from a partial, passing TAP summary', () => isolated(base => {
  const run = fs.mkdtempSync(path.join(base, 'm1-execution-implementation-'))
  const tracker = policy.createTracker(run, base)
  const file = path.join(run, 'regression.tap')
  const bytes = Buffer.from('# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n')
  fs.writeFileSync(file, bytes)
  assert.throws(() => recordAndRetire(tracker, { completed: true, passed: true, evidence: { path: file, sha256: policy.sha(bytes) } }))
  assert.ok(!fs.existsSync(path.join(tracker.directory, 'test-result-and-plan.json')))
}))
for (const name of ['TAP', 'plan', 'owner']) test('changed ' + name + ' after plan aborts deletion', () => isolated(base => {
  const value = scenario(base)
  const files = { TAP: value.result.evidence.path, plan: path.join(value.tracker.directory, 'test-result-and-plan.json'),
    owner: path.join(value.tracker.directory, 'owner.json') }
  assert.throws(() => recordAndRetire(value.tracker, value.result, {
    alive: () => false, beforeRemove: () => fs.writeFileSync(files[name], '{}')
  }))
  assert.ok(fs.existsSync(value.fixture))
}))
