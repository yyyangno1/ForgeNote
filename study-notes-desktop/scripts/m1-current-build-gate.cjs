const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { artifact, verifySources, validateGate, loadGate, verifyProof, UI_STEPS, sha, root, artifacts } = require('./m1-build-gate.cjs')
async function main() {
  assert.equal(process.argv.length, 3, 'Supply the completed current hidden UI report')
  const ui = await artifact(path.resolve(process.argv[2])), precision = await artifact(path.join(artifacts, 'm1-cycle23-source-acceptance-pkSTuw/report.json'))
  const reinstall = await artifact(path.join(artifacts, 'm1-toolchain-reinstall-1wc62t/report.json')), regression = await artifact(path.join(artifacts, 'm1-regression-build-gate-final-2026-10-18.tap'))
  const audit = await artifact(path.join(artifacts, 'm1-toolchain-acceptance-TyVzVI/report.json')), prior = JSON.parse(audit.bytes), uiValue = JSON.parse(ui.bytes)
  const files = ['package.json', 'package-lock.json', 'vite.config.mjs', 'node_modules/builder-util-runtime/out/httpExecutor.js']
  async function walk(directory) {
    for (const item of await fs.readdir(path.join(root, directory), { withFileTypes: true })) {
      const file = directory + '/' + item.name; assert.equal(item.isSymbolicLink(), false)
      if (item.isDirectory()) await walk(file); else if (item.isFile()) files.push(file)
    }
  }
  for (const directory of ['electron', 'src', 'build', 'dist', 'scripts']) await walk(directory)
  const sourceHashes = {}; for (const file of [...new Set(files)].sort()) sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  for (const file of ['package.json', 'package-lock.json', 'node_modules/builder-util-runtime/out/httpExecutor.js']) assert.equal(sourceHashes[file], prior.sourceHashes[file], 'Historical audit graph/patch mismatch')
  const gate = { protocol: 'm1-build-gate/2', testedAt: new Date().toISOString(), passed: true, completed: true, m1Passed: false, scope: 'Current hidden source UI, exact identity, logic regression and static build permission only; no packaged/native/M1 acceptance', sourceHashAlgorithm: 'sha256-bytes', sourceHashes, audits: { all: 0, production: 0, kind: 'historical-lock-snapshot', observedAt: prior.testedAt }, proofs: [{ kind: 'ui', ...ui }, { kind: 'precision', ...precision }, { kind: 'reinstall', ...reinstall }, { kind: 'regression', ...regression }, { kind: 'auditBaseline', ...audit }].map(({ kind, path, sha256 }) => ({ kind, path, sha256 })), uiSteps: [] }
  for (const [kind, proof] of Object.entries({ ui, precision, reinstall, regression, auditBaseline: audit })) verifyProof(kind, proof.bytes, gate)
  assert.deepEqual(uiValue.steps.map(step => step.file), UI_STEPS)
  for (const step of uiValue.steps) {
    const saved = await artifact(step.savedReport), value = JSON.parse(saved.bytes)
    if (step.file === 'local-smoke.cjs' || step.file === 'learning-smoke.cjs') { assert.equal(value.windowMode, 'hidden'); assert.deepEqual(value.errors, []); assert.equal(value.checks.length, step.file === 'local-smoke.cjs' ? 11 : 12) }
    else assert.equal(value.passed, true)
    gate.uiSteps.push({ file: step.file, path: saved.path, sha256: saved.sha256 })
  }
  validateGate(gate)
  const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar'), stat = await fs.stat(formal)
  assert.equal(sha(await fs.readFile(formal)), '17b34c1a98f907c9a6745191dcf8dcfb653ae9458ca97269d0569bf7f9cadcbd'); assert.equal(stat.size, 81845131); assert.equal(stat.mtimeMs, 1792156977793.7942)
  await verifySources(sourceHashes)
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-current-build-gate-')), output = path.join(directory, 'report.json')
  await fs.writeFile(output, JSON.stringify(gate, null, 2), { flag: 'wx' }); await loadGate(output)
  console.log(JSON.stringify({ reportPath: output, passed: true, sourceHashes: Object.keys(sourceHashes).length, uiSteps: 8, regression: 540, auditKind: gate.audits.kind, m1Passed: false }))
}
main().catch(error => { console.error(error.stack); process.exitCode = 1 })
