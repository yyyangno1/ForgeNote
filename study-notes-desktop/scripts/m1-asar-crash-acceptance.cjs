// Independent, read-only evidence checks; writes only a new aggregate directory.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
async function evidence(file) {
  const absolute = path.resolve(file), relative = path.relative(artifacts, absolute)
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  assert.equal(await fs.realpath(absolute), absolute)
  const bytes = await fs.readFile(absolute)
  return { path: absolute, sha256: sha(bytes), bytes }
}
async function main() {
  assert.equal(process.argv.length, 4, 'Supply a completed full matrix report and a full TAP file')
  const matrix = await evidence(process.argv[2]), tap = await evidence(process.argv[3]), report = JSON.parse(matrix.bytes)
  assert.equal(report.protocol, 'm1-asar-main-crash/1'); assert.equal(report.quick, false)
  assert.equal(report.completed, true); assert.equal(report.passed, true); assert.equal(report.m1Passed, false)
  assert.equal(report.expectedCases, 64); assert.equal(report.cases.length, 64); assert.equal(report.inFlight, undefined)
  assert.equal(report.formalAndCandidateUnchanged, true)
  const points = ['audit-request-synced', 'raw-created', 'raw-complete', 'stage-created', 'before-switch', 'switched', 'verified', 'audit-result-synced']
  const groups = [['empty', 101, false], ['small', 202, false], ['long', 101, false], ['target', 101, false], ['target', 202, false], ['target', 303, false], ['small', 404, true], ['small', 505, 'notes']]
  const key = (group, point) => JSON.stringify([...group, point])
  const expected = new Set(groups.flatMap(group => points.map(point => key(group, point))))
  let rawCopies = 0
  const staticProof = await evidence(report.staticPath), candidate = JSON.parse(staticProof.bytes)
  assert.equal(staticProof.sha256, report.staticReportHash); assert.equal(candidate.passed, true)
  assert.deepEqual(report.asar, candidate.asar)
  function modules(value, required) {
    assert.equal(value.asar, candidate.asar.path); assert.equal(value.asarHash, candidate.asar.sha256); assert.equal(value.reportHash, staticProof.sha256)
    assert.equal(value.loadedBusiness.some(file => file.startsWith(path.join(root, 'electron') + path.sep)), false)
    for (const name of required) assert.ok(value.loadedBusiness.includes(path.join(candidate.asar.path, 'electron', name)))
  }
  for (const c of report.cases) {
    const id = key([c.scale, c.seed, c.bad], c.point); assert.equal(expected.delete(id), true, 'Unexpected/duplicate matrix cell')
    assert.equal(c.gate.point, c.point); assert.equal(c.gate.version, 1)
    const audit = c.point.startsWith('audit-'), switched = ['switched', 'verified', 'audit-result-synced'].includes(c.point)
    assert.equal(c.gate.processPid, audit ? c.mainPid : c.utilityPid); assert.equal(c.gate.threadId === 0, audit)
    modules(c.gate, audit ? ['main.js', 'restore-audit.js'] : ['restore-worker.js', 'generation-store.js'])
    modules(c.utilityProof, ['restore-host.js'])
    assert.equal(c.utilityProof.processPid, c.utilityPid)
    assert.equal(c.utilityProof.requestedWorker, path.join(candidate.asar.path, 'electron/restore-worker.js'))
    assert.equal(c.utilityProof.bootstrap, path.join(__dirname, 'm1-asar-crash-worker.cjs'))
    assert.deepEqual(c.utilityProof.workerOptions, { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 } })
    assert.equal(c.actualBootstrap.bootstrap, path.join(__dirname, 'm1-asar-crash-host.cjs'))
    assert.equal(c.actualBootstrap.requested.length, 1)
    assert.deepEqual(c.actualBootstrap.requested[0], { file: path.join(candidate.asar.path, 'electron/restore-host.js'), execArgv: [], stdio: 'ignore' })
    assert.notEqual(c.mainPid, c.utilityPid); assert.notEqual(c.mainPid, c.newMainPid); assert.notEqual(c.mainExit.code, 0)
    for (const flag of ['utilityExitedWithoutTestKill', 'originalBytesPreserved', 'selectedBackupsUnchanged', 'independentBackupPreserved', 'wholeBatch', 'hidden', 'nativeSelectionStub']) assert.equal(c[flag], true)
    assert.equal(c.expected, switched ? 'new' : 'old'); assert.equal(c.phase, !switched && c.bad ? 'recovery' : 'ready')
    assert.equal(c.restartOutcome, c.point === 'audit-result-synced' ? true : 'unknown')
    if (c.phase === 'ready') for (const field of ['notesHash', 'learningHash']) assert.match(c[field], /^[a-f0-9]{64}$/)
    else { assert.equal(c.notesHash, null); assert.equal(c.learningHash, null) }
    for (const r of [c.runtime, c.restartRuntime]) {
      modules(r, ['main.js']); assert.equal(r.hidden, true); assert.equal(r.isPackaged, false); assert.equal(r.fetchCalls, 0); assert.equal(r.runtime.electron, '44.8.0')
      assert.ok(r.preload.length > 0)
      for (const preload of r.preload) { assert.equal(preload.file, path.join(candidate.asar.path, 'electron/preload.js')); assert.equal(preload.sourceHash, report.sourceHashes['electron/preload.js']) }
    }
    assert.equal(c.restartRuntime.pid, c.newMainPid); assert.equal(c.restartRuntime.utility.length, 0)
    let currentRawCount = 0
    const backupRoot = path.join(c.profile, 'personal/backups')
    const folders = (await fs.readdir(backupRoot)).filter(name => /^restore-before-[a-f0-9-]{36}$/.test(name))
    assert.equal(folders.length, c.point === 'audit-request-synced' ? 0 : 1)
    if (points.indexOf(c.point) >= 2) for (const folder of folders) {
      const manifest = JSON.parse(await fs.readFile(path.join(backupRoot, folder, 'raw-manifest.json'), 'utf8'))
      assert.equal(manifest.complete, true)
      for (const entry of manifest.layout.files.filter(value => value.exists)) {
        assert.match(entry.path, /^(?:active\.json|restore-running\.json|(?:generations\/[a-f0-9-]{36}\/)?(?:ready\.json|notes(?:\.previous)?\.json|learning\/learning\.json(?:\.previous|\.v1-backup)?))$/)
        const file = path.join(backupRoot, folder, ...entry.path.split('/')), stat = await fs.lstat(file), bytes = await fs.readFile(file)
        assert.ok(stat.isFile() && !stat.isSymbolicLink()); assert.equal(stat.nlink, 1); assert.equal(await fs.realpath(file), file)
        assert.equal(bytes.length, entry.bytes); assert.equal(sha(bytes), entry.sha256)
        if (c.bad === true && entry.path === 'active.json') assert.equal(bytes.toString(), '{BAD-POINTER')
        currentRawCount++
      }
    }
    assert.equal(currentRawCount, c.rawCopiesVerified); rawCopies += currentRawCount
  }
  assert.equal(expected.size, 0); assert.equal(rawCopies, 192)
  for (const [file, hash] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), hash, file)
  const counts = {}
  for (const field of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const matches = [...tap.bytes.toString().matchAll(new RegExp('^# ' + field + ' ([0-9]+)\\r?$', 'gm'))]
    assert.equal(matches.length, 1); counts[field] = Number(matches[0][1])
  }
  assert.deepEqual(counts, { tests: 515, pass: 515, fail: 0, cancelled: 0, skipped: 0, todo: 0 })
  assert.equal(sha(await fs.readFile(candidate.asar.path)), candidate.asar.sha256)
  const originalExe = path.join(root, 'node_modules/electron/dist/electron.exe')
  assert.equal(sha(await fs.readFile(originalExe)), candidate.runtime.originalExe.sha256)
  const candidateExe = path.join(path.dirname(path.dirname(candidate.asar.path)), '学习记事本.exe')
  assert.equal(sha(await fs.readFile(candidateExe)), candidate.runtime.candidateExe.sha256)
  const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar'), stat = await fs.stat(formal)
  assert.equal(sha(await fs.readFile(formal)), candidate.formalBefore.sha256); assert.equal(stat.size, candidate.formalBefore.size); assert.equal(stat.mtimeMs, candidate.formalBefore.mtimeMs)
  const sourceHashes = { ...report.sourceHashes, 'scripts/m1-asar-crash-acceptance.cjs': sha(await fs.readFile(__filename)) }
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-cycle22-acceptance-'))
  const result = { protocol: 'm1-cycle22-asar-crash-gate/1', testedAt: new Date().toISOString(), passed: true, m1Passed: false, scope: report.scope, proofs: { matrix: { path: matrix.path, sha256: matrix.sha256 }, static: { path: staticProof.path, sha256: staticProof.sha256 }, regression: { path: tap.path, sha256: tap.sha256, ...counts } }, cases: 64, sampleGroups: 8, checkpointsPerGroup: 8, rawFilesVerified: rawCopies, sourceHashAlgorithm: 'sha256-bytes', sourceHashes, formalAndCandidateUnchanged: true, originalRuntimeHashVerified: true, foregroundVisibleStarts: 0, remaining: ['True candidate exe/native dialog/tray', 'Fresh build combination and rollback instructions', 'Final performance', 'M1-2 feedback', 'M1-3 retry/quality', 'M1-4 seven-day trial'] }
  const output = path.join(directory, 'report.json'); await fs.writeFile(output, JSON.stringify(result, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ reportPath: output, passed: true, m1Passed: false, cases: 64, sourceFiles: Object.keys(sourceHashes).length, rawFiles: rawCopies, regression: counts }))
}
main().catch(error => { console.error(error.stack); process.exitCode = 1 })
