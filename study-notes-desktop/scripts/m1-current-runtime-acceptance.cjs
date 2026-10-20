// Independent reread of runtime evidence; no Electron launch or production writes.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { artifact, root, artifacts, sha, sourceName } = require('./m1-build-gate.cjs')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const { normalizeLearningState } = require('../electron/learning')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const { PREFIX, SUFFIX } = require('./m1-runtime-preload.cjs')
function counts(bytes, total) {
  const result = {}
  for (const name of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const matches = [...bytes.toString().matchAll(new RegExp('^# ' + name + ' ([0-9]+)\\r?$', 'gm'))]
    assert.equal(matches.length, 1); result[name] = Number(matches[0][1])
  }
  assert.deepEqual(result, { tests: total, pass: total, fail: 0, cancelled: 0, skipped: 0, todo: 0 }); return result
}
async function main() {
  assert.equal(process.argv.length, 2)
  const inputs = {}
  for (const [name, file] of Object.entries({ runtime: 'm1-current-runtime-71kSBZ/report.json', regression: 'm1-regression-current-runtime-final-2026-10-18.tap', focused: 'm1-runtime-preload-focused-2026-10-18.tap' })) inputs[name] = await artifact(path.join(artifacts, file))
  const r = JSON.parse(inputs.runtime.bytes), selected = await loadCandidate(['--candidate', r.candidatePath])
  assert.equal(r.protocol, 'm1-current-runtime/1'); assert.equal(r.passed, true); assert.equal(r.completed, true); assert.equal(r.quick, false); assert.equal(r.visibleStarts, 0)
  assert.equal(r.m1Passed, false); assert.equal(r.m1_1Passed, false); assert.equal(r.inFlight, undefined)
  assert.equal(r.candidateHash, sha(selected.staticBytes)); assert.deepEqual(r.provenance, selected.provenance)
  for (const [file, hash] of Object.entries(selected.currentSourceHashes)) assert.equal(r.sourceHashes[file], hash)
  for (const [file, hash] of Object.entries(r.sourceHashes)) { sourceName(file); assert.equal(sha(await fs.readFile(path.join(root, file))), hash) }
  const oldBaseline = await artifact(path.join(artifacts, 'm1-runtime-baseline-jbN9yf/snapshot.json')), old = JSON.parse(oldBaseline.bytes)
  assert.equal(oldBaseline.sha256, r.baselineHash); assert.equal(old.runtime, r.oldRuntime); assert.equal(old.version, '30.5.1')
  assert.equal(r.oldRuntimeHash, 'bc1afa588af303fce744a2965036765136b26bc5e9dacab6a35188973463ea7f'); assert.equal(sha(await fs.readFile(r.oldRuntime)), r.oldRuntimeHash)
  assert.equal(r.newRuntime, path.join(root, 'node_modules/electron/dist/electron.exe')); assert.equal(r.newRuntimeHash, selected.candidate.runtime.originalExe.sha256); assert.equal(sha(await fs.readFile(r.newRuntime)), r.newRuntimeHash)
  assert.deepEqual(r.cases.map(c => [c.seed, c.initialLearningVersion, c.activeGeneration]), [[101, 2, false], [202, 1, false], [303, 2, true]])
  assert.equal(r.requests.length, 9); for (const request of r.requests) assert.deepEqual(request, { accepted: true, method: 'POST', pathMatches: true })
  const preloadBytes = await fs.readFile(path.join(root, 'electron/preload.js')), pids = new Set()
  const wrappedHash = sha(Buffer.concat([Buffer.from(PREFIX), preloadBytes, Buffer.from(SUFFIX)]))
  let modulesChecked = 0
  for (const c of r.cases) {
    assert.equal(path.dirname(c.profile), path.dirname(inputs.runtime.path)); assert.equal(await fs.realpath(c.profile), c.profile)
    assert.equal(c.initialReadOnly, true); assert.equal(c.invalidKeyPreserved, true); assert.equal(c.notesUnchanged, true); assert.equal(c.taskFieldsPreserved, true)
    assert.deepEqual(c.stages.map(s => s.electron), ['30.5.1', '44.8.0', '30.5.1', '44.8.0'])
    for (const [index, stage] of c.stages.entries()) {
      assert.equal(stage.userData, c.profile); assert.equal(stage.sessionData, c.profile); assert.equal(stage.isPackaged, false); assert.equal(stage.encryptionAvailable, true)
      assert.deepEqual(stage.windows, [{ visible: false, focused: false }]); assert.equal(stage.exited, true); assert.deepEqual(stage.exit, { code: 0, signal: null })
      assert.equal(pids.has(stage.pid), false); pids.add(stage.pid)
      assert.deepEqual(stage.rendererErrors, []); assert.deepEqual(stage.backgroundEvents, [])
      assert.deepEqual(stage.network, { accepted: index === 3 ? 0 : 1, denied: 0, rendererBlocked: 0 })
      assert.ok(stage.preloadScripts.length > 0)
      for (const script of stage.preloadScripts) {
        assert.equal(script.path, path.join(root, 'electron/preload.js')); assert.equal(script.sourceHash, sha(preloadBytes))
        assert.equal(script.wrapper, stage.electron === '30.5.1' ? 'electron30-observed-sandbox/1' : 'none')
        assert.equal(script.executedHash, stage.electron === '30.5.1' ? wrappedHash : sha(preloadBytes))
      }
      assert.ok(stage.modules.includes(path.join(root, 'electron/main.js')))
      for (const file of stage.modules) { assert.equal(await fs.realpath(file), file); const relative = path.relative(root, file).split(path.sep).join('/'); sourceName(relative); assert.equal(sha(await fs.readFile(file)), r.sourceHashes[relative]); modulesChecked++ }
    }
    let base = path.join(c.profile, 'personal')
    if (c.activeGeneration) {
      const active = JSON.parse(await fs.readFile(path.join(base, 'active.json')))
      assert.equal(active.version, 1); assert.match(active.generation, /^[a-f0-9-]{36}$/); assert.equal(active.epoch, active.generation); base = path.join(base, 'generations', active.generation)
    }
    assert.deepEqual(c.files, { notes: path.join(base, 'notes.json'), learning: path.join(base, 'learning/learning.json') })
    for (const file of Object.values(c.files)) { assert.equal(await fs.realpath(file), file); const stat = await fs.lstat(file, { bigint: true }); assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n) }
    const pair = makeCorpus({ scale: 'small', seed: c.seed })
    if (c.initialLearningVersion === 1) { pair.learning.version = 1; delete pair.learning.revision; for (const task of pair.learning.tasks) { delete task.fields; delete task.userFields; delete task.actionVerified } }
    const expected = normalizeLearningState(pair.learning).tasks.map(task => ({ ...task, stale: false, imported: false }))
    assert.equal(digest(expected), c.expectedTasks)
    const notes = await fs.readFile(c.files.notes), learning = await fs.readFile(c.files.learning)
    assert.equal(sha(notes), c.notesHash); assert.deepEqual(JSON.parse(notes), pair.notes); assert.equal(sha(learning), c.finalLearningHash)
    const state = JSON.parse(learning), invalid = Buffer.from('not-a-valid-dpapi-blob').toString('base64')
    assert.equal(state.config.encryptedKey, invalid); assert.equal(sha(invalid), c.invalidCipherHash)
    assert.equal(digest(normalizeLearningState(state).tasks.map(task => ({ ...task, stale: false, imported: false }))), c.expectedTasks)
    assert.equal(learning.includes(Buffer.from('SYNTHETIC_LOCAL_RUNTIME_KEY_A_' + c.seed)), false); assert.equal(learning.includes(Buffer.from('SYNTHETIC_LOCAL_RUNTIME_KEY_B_' + c.seed)), false)
  }
  const regression = counts(inputs.regression.bytes, 555), focused = counts(inputs.focused.bytes, 4)
  const result = { protocol: 'm1-current-runtime-evidence/1', testedAt: new Date().toISOString(), passed: true, completed: true, m1_1Passed: false, m1Passed: false, scope: r.scope, proofs: Object.fromEntries(Object.entries(inputs).map(([name, i]) => [name, { path: i.path, sha256: i.sha256 }])), sourceHashes: r.sourceHashes, verifier: { path: __filename, sha256: sha(await fs.readFile(__filename)) }, regression, focused, cases: 3, hiddenStages: 12, loopbackRequests: 9, actualModuleObservations: modulesChecked, formalAndRuntimeUnchanged: true, visibleStarts: 0 }
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-cycle27-acceptance-')), output = path.join(directory, 'report.json')
  await fs.writeFile(output, JSON.stringify(result, null, 2), { flag: 'wx' }); console.log(JSON.stringify({ reportPath: output, passed: true, cases: 3, stages: 12, requests: 9, regression: 555, visibleStarts: 0 }))
}
main().catch(error => { console.error(error.stack); process.exitCode = 1 })
