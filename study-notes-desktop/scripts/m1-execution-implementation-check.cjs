// Implementation regression/compile evidence only, never interactive UI approval.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { sources, tree, run, read } = require('./m1-todo-verify.cjs')
const { totals } = require('./m1-feedback-verify.cjs')
const { cleanEnvironment } = require('../electron/restore-process')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
async function main() {
  assert.equal(process.argv.length, 2)
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-execution-implementation-')), reportPath = path.join(directory, 'report.json'), tapPath = path.join(directory, 'regression.tap')
  const startedAt = new Date().toISOString(), before = await sources(), ordinaryDist = await tree(path.join(root, 'dist'))
  await fs.writeFile(path.join(directory, 'inputs.json'), JSON.stringify({ startedAt, node: process.version, sourceHashes: before, ordinaryDist }, null, 2), { flag: 'wx' })
  let report
  try {
    const builds = []
    for (const mode of ['local', 'cloud']) {
      const target = path.join(directory, mode)
      assert.equal(path.dirname(target), directory)
      const command = await run([path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', target, '--emptyOutDir'], path.join(directory, mode + '-build.log'), { ...cleanEnvironment(), NODE_ENV: 'production', VITE_STORAGE_MODE: mode, VITE_API_BASE_URL: 'http://127.0.0.1:9/api' })
      const files = await tree(target); assert.ok(files['index.html'])
      builds.push({ mode, command, path: target, files })
      console.log(JSON.stringify({ phase: mode + '-compile', files: Object.keys(files).length, passed: true }))
    }
    const command = await run(['--test', '--test-timeout=60000', '--test-reporter=tap', '--test-reporter-destination=' + tapPath, 'scripts/*.test.cjs'], path.join(directory, 'regression-process.log'))
    const tap = await read(tapPath), regression = totals(tap.toString('utf8'))
    assert.deepEqual(regression, { tests: 685, pass: 685, fail: 0, cancelled: 0, skipped: 0, todo: 0 })
    assert.deepEqual(await sources(), before, 'Implementation sources changed during checks')
    assert.deepEqual(await tree(path.join(root, 'dist')), ordinaryDist, 'Ordinary renderer output changed')
    report = { protocol: 'm1-execution-implementation/1', startedAt, testedAt: new Date().toISOString(), passed: true, implementationRegressionPassed: true, c2InteractionPassed: false, cPassed: false, m1_2Passed: false, m1Passed: false, node: process.version, sourceHashes: before, sourceInventoryEqualBeforeAndAfter: true, ordinaryDistUnchanged: true, ordinaryDistBefore: ordinaryDist, builds, regression, command, evidence: { path: tapPath, sha256: sha(tap) },
      scope: 'Pure UTC+8/form/history adapters, real isolated service summaries and stale analysis fingerprints, full Node regression and local/cloud private compilation; NO actual renderer interaction, screenshot/layout, packaged EXE or native confirmation evidence',
      visibleStarts: 0, formalDataRead: false, externalProviderCalls: 0, nextRequired: 'Actual private-copy hidden renderer actions, correction/CAS/failure/draft protection, narrow/wide layout and existing UI regressions before C2/C acceptance', verifier: { path: __filename, sha256: before['scripts/m1-execution-implementation-check.cjs'] } }
  } catch (error) { report = { protocol: 'm1-execution-implementation/1', startedAt, testedAt: new Date().toISOString(), passed: false, implementationRegressionPassed: false, c2InteractionPassed: false, cPassed: false, m1_2Passed: false, m1Passed: false, error: error.message, sourceHashes: before, ordinaryDistBefore: ordinaryDist } }
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ reportPath, passed: report.passed, tests: report.regression?.tests, c2InteractionPassed: false, m1_2Passed: false }))
  if (!report.passed) process.exitCode = 1
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
