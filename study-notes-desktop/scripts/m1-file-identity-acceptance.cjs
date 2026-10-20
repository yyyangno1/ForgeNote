// Exact-identity source sub-gate. It does not grant packaged or M1 acceptance.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), { createHash } = require('node:crypto')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts'), sha = bytes => createHash('sha256').update(bytes).digest('hex')
async function main() {
  const definitions = {
    red: ['m1-file-identity-red-2026-10-18.tap', 3, 0, 3],
    toolRed: ['m1-toolchain-identity-red-2026-10-18.tap', 2, 0, 2],
    focused: ['m1-file-identity-focused-2026-10-18.tap', 104, 104, 0],
    toolGreen: ['m1-toolchain-identity-green-2026-10-18.tap', 8, 8, 0],
    regression: ['m1-regression-exact-identity-final-2026-10-18.tap', 534, 534, 0]
  }, proofs = {}
  for (const [name, [relative, total, pass, fail]] of Object.entries(definitions)) {
    const file = path.join(artifacts, relative), bytes = await fs.readFile(file), text = bytes.toString(), counts = {}
    for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
      const matches = [...text.matchAll(new RegExp('^# ' + key + ' ([0-9]+)\\r?$', 'gm'))]; assert.equal(matches.length, 1); counts[key] = Number(matches[0][1])
    }
    assert.deepEqual(counts, { tests: total, pass, fail, cancelled: 0, skipped: 0, todo: 0 })
    proofs[name] = { path: file, sha256: sha(bytes), ...counts }
  }
  const runtimePath = path.join(artifacts, 'm1-file-identity-runtime-WI5l7c/report.json'), reinstallPath = path.join(artifacts, 'm1-toolchain-reinstall-1wc62t/report.json')
  const runtimeBytes = await fs.readFile(runtimePath), reinstallBytes = await fs.readFile(reinstallPath), runtime = JSON.parse(runtimeBytes), reinstall = JSON.parse(reinstallBytes)
  for (const report of [runtime, reinstall]) {
    assert.equal(report.completed, true); assert.equal(report.passed, true)
    for (const [file, expected] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), expected, file)
  }
  assert.equal(runtime.cases.length, 3); assert.equal(runtime.visibleStarts, 0); assert.equal(reinstall.testCount, 17)
  for (const c of runtime.cases) {
    assert.equal(c.passed, true); assert.equal(c.exitedNormally, true); assert.equal(c.electron, '44.8.0'); assert.equal(c.node, '24.22.0'); assert.equal(c.isPackaged, false); assert.equal(c.windows, 0)
    for (const key of ['exactRead', 'changedIdentityRejectedBeforeRead', 'handleClosed', 'rawV2Roundtrip', 'auditRead']) assert.equal(c[key], true)
    assert.equal(c.userData, c.profile); assert.equal(c.sessionData, c.profile); assert.equal(c.snapshot.identityVersion, 'exact-stat/1')
    for (const key of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']) assert.match(c.snapshot[key], /^-?\d+$/)
    const result = JSON.parse(await fs.readFile(path.join(c.profile, 'identity-result.json'))); assert.equal(result.pid, c.pid); assert.equal(result.nonce, c.nonce)
    const backupRoot = path.join(c.profile, 'personal/backups'), folders = await fs.readdir(backupRoot); assert.equal(folders.length, 1)
    const manifest = JSON.parse(await fs.readFile(path.join(backupRoot, folders[0], 'raw-manifest.json')))
    assert.equal(manifest.version, 2); assert.equal(manifest.complete, true); assert.equal(manifest.identityVersion, 'exact-stat/1'); assert.equal(manifest.layout.identityVersion, 'exact-stat/1')
    for (const field of ['dev', 'ino']) assert.match(manifest.layout.rootIdentity[field], /^\d+$/)
    assert.equal(await fs.readFile(path.join(c.profile, 'personal/notes.json'), 'utf8'), 'SYNTHETIC-RAW')
  }
  proofs.runtime = { path: runtimePath, sha256: sha(runtimeBytes), cases: 3 }; proofs.reinstall = { path: reinstallPath, sha256: sha(reinstallBytes), tests: 17 }
  const files = ['package.json', 'package-lock.json', 'vite.config.mjs', 'node_modules/builder-util-runtime/out/httpExecutor.js']
  async function walk(directory) {
    for (const entry of await fs.readdir(path.join(root, directory), { withFileTypes: true })) {
      const file = directory + '/' + entry.name; assert.equal(entry.isSymbolicLink(), false)
      if (entry.isDirectory()) await walk(file)
      else if (entry.isFile()) files.push(file)
    }
  }
  for (const directory of ['electron', 'src', 'build', 'dist', 'scripts']) await walk(directory)
  const sourceHashes = {}; for (const file of [...new Set(files)].sort()) sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar'), formalStat = await fs.stat(formal)
  assert.equal(sha(await fs.readFile(formal)), '17b34c1a98f907c9a6745191dcf8dcfb653ae9458ca97269d0569bf7f9cadcbd'); assert.equal(formalStat.mtimeMs, 1792156977793.7942); assert.equal(formalStat.size, 81845131)
  const old = JSON.parse(await fs.readFile(path.join(artifacts, 'm1-candidate-inspection-ytZnRo/report.json')))
  assert.equal(sha(await fs.readFile(old.asar.path)), old.asar.sha256)
  assert.equal(sha(await fs.readFile(path.join(root, 'node_modules/electron/dist/electron.exe'))), old.runtime.originalExe.sha256)
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-cycle23-source-acceptance-')), reportPath = path.join(directory, 'report.json')
  const result = { protocol: 'm1-cycle23-exact-identity-source/1', testedAt: new Date().toISOString(), passed: true, m1Passed: false, m1_1Passed: false, scope: 'Exact-stat source consumers, bootstrap, Node regression and windowless source Electron only; source hash inventory is not behavioral acceptance for every inventoried script', proofs, sourceHashAlgorithm: 'sha256-bytes', sourceHashes, formalUnchanged: true, oldCandidateUnchanged: true, newCandidateTested: false, visibleStarts: 0, nextAllowedSubBatch: 'Current hidden UI/build gate and new candidate ASAR restore/origin/crash verification; no M1-2 promotion' }
  await fs.writeFile(reportPath, JSON.stringify(result, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ reportPath, passed: true, regression: 534, runtimeCases: 3, reinstallTests: 17, sourceHashes: Object.keys(sourceHashes).length, newCandidateTested: false, m1Passed: false }))
}
main().catch(error => { console.error(error.stack); process.exitCode = 1 })
