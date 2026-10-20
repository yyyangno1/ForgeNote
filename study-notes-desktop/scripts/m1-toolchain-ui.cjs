// Sequential hidden UI suite with immutable step reports and raw source hashes.
// It never kills processes by name or opens an installed/formal application.
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const { PERSONAL_CSP } = require('../build/personal-csp.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const stages = [
  ['m1-vite-boundary.cjs', null, 57],
  ['m1-renderer-boundary.cjs'],
  ['local-smoke.cjs', 'local-report.json', 11],
  ['learning-smoke.cjs', 'learning-report.json', 12],
  ['m1-restore-ui-desktop.cjs', null, 8],
  ['m1-ipc-boundary-check.cjs', 'm1-ipc-boundary.json'],
  ['m1-session-desktop.cjs', null, 3],
  ['m1-background-check.cjs']
]
let report, reportPath
async function snapshot() {
  const files = ['package.json', 'package-lock.json', 'vite.config.mjs', 'dist/index.html', 'scripts/m1-toolchain-ui.cjs', 'scripts/electron-test-entry.cjs', 'scripts/background-capture.cjs', 'scripts/m1-raw-ipc-preload.cjs', 'scripts/m1-restore-process-helper.cjs', 'scripts/m1-fixtures.cjs', 'node_modules/builder-util-runtime/out/httpExecutor.js', ...stages.map(([file]) => 'scripts/' + file)]
  async function walk(directory) {
    for (const item of await fs.readdir(path.join(root, directory), { withFileTypes: true })) {
      const file = directory + '/' + item.name
      if (item.isSymbolicLink()) throw Error('Source snapshot does not follow aliases')
      if (item.isDirectory()) await walk(file)
      else if (item.isFile()) files.push(file)
    }
  }
  for (const directory of ['electron', 'src', 'build', 'dist/assets']) await walk(directory)
  const values = {}
  for (const file of [...new Set(files)].sort()) values[file] = createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex')
  return values
}
async function run(file, logPath) {
  const output = await fs.open(logPath, 'wx')
  const env = { ...process.env, NODE_ENV: file === 'm1-vite-boundary.cjs' ? 'development' : 'test' }; delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  let text = '', writing = Promise.resolve()
  try {
    const child = spawn(process.execPath, [path.join(__dirname, file)], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    report.inFlight = { file, nodeDriverPid: child.pid }; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    await new Promise((resolve, reject) => {
      for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { text += bytes; if (text.length > 4 * 1024 * 1024) { text = text.slice(-4 * 1024 * 1024) }; writing = writing.then(() => output.write(bytes)); writing.catch(reject) })
      child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(Error(file + ' exited ' + code + '; inspect its retained log')))
    })
    await writing
  } finally { await output.close() }
  return text
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-toolchain-ui-')); reportPath = path.join(directory, 'report.json')
  report = { protocol: 'm1-toolchain-ui/1', testedAt: new Date().toISOString(), scope: 'Current Vite build, hidden source Electron, isolated profiles, loopback fixtures; not packaged/native/foreground or final performance acceptance', windowMode: 'hidden', completed: false, passed: false, m1Passed: false, sourceHashAlgorithm: 'sha256-bytes', sourceHashes: await snapshot(), steps: [] }
  const local = await fs.readFile(path.join(root, 'dist/index.html'), 'utf8'), cloud = await fs.readFile(path.join(artifacts, 'm1-vite8-cloud-final-2026-10-18/index.html'), 'utf8')
  const decoded = local.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  assert.ok(decoded.includes('content="' + PERSONAL_CSP + '"')); assert.equal(cloud.includes('Content-Security-Policy'), false)
  assert.ok(local.includes('src="./assets/')); report.buildModeContract = { localEnforcedCsp: true, cloudNotConstrainedByPersonalCsp: true, localRelativeAssets: true }
  for (const [file, alias, count] of stages) {
    const logPath = path.join(directory, file + '.log'), output = await run(file, logPath)
    let sourceReport
    if (alias) sourceReport = path.join(artifacts, alias)
    else {
      const matches = [...output.matchAll(/"reportPath"\s*:\s*("(?:\\.|[^"\\])*")/g)]
      if (matches.length) sourceReport = JSON.parse(matches[matches.length - 1][1])
      else throw Error(file + ' did not identify its report')
    }
    const resolved = path.resolve(sourceReport), relative = path.relative(artifacts, resolved)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Step report outside isolated artifacts')
    const result = JSON.parse(await fs.readFile(resolved, 'utf8'))
    if (file === 'local-smoke.cjs' || file === 'learning-smoke.cjs') {
      assert.equal(result.checks.length, count); assert.equal(result.windowMode, 'hidden'); assert.deepEqual(result.errors, [])
      if (result.remoteCalls) assert.deepEqual(result.remoteCalls, []); if (result.rendererRemote) assert.deepEqual(result.rendererRemote, [])
    } else { assert.equal(result.passed, true, file); if (count !== undefined) assert.equal(result.cases.length, count) }
    const saved = path.join(directory, file + '.report.json'); await fs.copyFile(resolved, saved)
    report.steps.push({ file, passed: true, checks: result.checks?.length ?? result.cases?.length ?? null, sourceReport: resolved, savedReport: saved, logPath })
    delete report.inFlight; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completedSteps: report.steps.length, expectedSteps: stages.length, file }))
  }
  assert.deepEqual(await snapshot(), report.sourceHashes, 'Source/build changed during suite')
  report.completed = true; report.passed = true; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: true, steps: report.steps.length }))
}
main().catch(async error => { console.error(error.message); process.exitCode = 1; if (report) { report.error = error.message; report.passed = false; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } })
