const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomUUID, createHash } = require('node:crypto')
const { cleanEnvironment } = require('../electron/restore-process')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
let report, reportPath
async function execute(executable, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env, windowsHide: true, stdio: 'ignore' }); let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 15000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => { clearTimeout(timer); if (!timedOut && code === 0) resolve(child.pid); else reject(Error('Isolated windowless path probe did not exit normally')) })
  })
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-packaged-path-probe-')); reportPath = path.join(directory, 'report.json')
  const staticPath = path.join(artifacts, 'm1-candidate-inspection-ytZnRo/report.json'), staticBytes = await fs.readFile(staticPath), candidate = JSON.parse(staticBytes), archive = require('@electron/asar')
  assert.equal(candidate.passed, true)
  const runtime = path.join(root, 'node_modules/electron/dist'), originalExe = path.join(runtime, 'electron.exe'), formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar')
  assert.equal(sha(await fs.readFile(candidate.asar.path)), candidate.asar.sha256); assert.equal(sha(await fs.readFile(originalExe)), candidate.runtime.originalExe.sha256); assert.equal(sha(await fs.readFile(formal)), candidate.formalBefore.sha256)
  report = { protocol: 'm1-packaged-path-probe/1', testedAt: new Date().toISOString(), driverPid: process.pid, scope: 'Windowless packaged-mode probe with candidate package metadata and local runtime; no business code, true candidate exe/native UI/tray/performance acceptance', passed: false, completed: false, m1Passed: false, staticPath, staticReportHash: sha(staticBytes), visibleCandidateStarts: 0, sourceHashes: {}, cases: [] }
  for (const file of ['scripts/m1-userdata-probe.cjs', 'scripts/m1-userdata-probe-entry.cjs']) report.sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  const distribution = path.join(directory, 'distribution'), source = path.join(directory, 'probe-source'), temporary = path.join(directory, 'tmp')
  await fs.mkdir(source); await fs.mkdir(temporary)
  await fs.cp(runtime, distribution, { recursive: true, errorOnExist: true, force: false, dereference: false })
  const executable = path.join(distribution, 'm1-isolated-path-probe.exe')
  await fs.rename(path.join(distribution, 'electron.exe'), executable)
  assert.equal(sha(await fs.readFile(executable)), candidate.runtime.originalExe.sha256)
  const metadata = JSON.parse(archive.extractFile(candidate.asar.path, 'package.json')); metadata.main = 'probe.cjs'
  await fs.writeFile(path.join(source, 'package.json'), JSON.stringify(metadata)); await fs.copyFile(path.join(__dirname, 'm1-userdata-probe-entry.cjs'), path.join(source, 'probe.cjs'))
  const probeAsar = path.join(distribution, 'resources/app.asar'); await archive.createPackage(source, probeAsar)
  for (const name of ['ordinary', '中文 空格', "特殊 & 单引号 ' 目录"]) {
    const profile = path.join(directory, name); await fs.mkdir(profile); const output = path.join(profile, 'probe-result.json'), nonce = randomUUID()
    report.currentAttempt = { name, profile }; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    const env = { ...cleanEnvironment(), TEMP: temporary, TMP: temporary, M1_EXPECTED_DATA: profile, M1_PROBE_RESULT: output, M1_PROBE_BASE: directory, M1_PROBE_NONCE: nonce }
    const pid = await execute(executable, ['--user-data-dir=' + profile], env), result = JSON.parse(await fs.readFile(output))
    assert.equal(result.passed, true); assert.equal(result.pid, pid); assert.equal(result.nonce, nonce); assert.equal(result.appPath, probeAsar); assert.equal(result.name, metadata.productName || metadata.name)
    assert.equal(result.isPackaged, true); assert.equal(result.windows, 0)
    report.cases.push({ name, profile, ...result, exitedNormally: true }); delete report.currentAttempt
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, completedCases: report.cases.length, name }))
  }
  for (const [file, expected] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), expected, file)
  assert.equal(sha(await fs.readFile(candidate.asar.path)), candidate.asar.sha256); assert.equal(sha(await fs.readFile(originalExe)), candidate.runtime.originalExe.sha256)
  const candidateExe = path.join(candidate.packageDirectory, 'package/win-unpacked/学习记事本.exe')
  assert.equal(sha(await fs.readFile(candidateExe)), candidate.runtime.reviewedTransformation.reconstructedHash)
  const stat = await fs.stat(formal); assert.equal(sha(await fs.readFile(formal)), candidate.formalBefore.sha256); assert.equal(stat.size, candidate.formalBefore.size); assert.equal(stat.mtimeMs, candidate.formalBefore.mtimeMs)
  assert.equal(sha(await fs.readFile(staticPath)), report.staticReportHash)
  report.completed = true; report.passed = report.cases.length === 3; report.formalAndCandidateUnchanged = true
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: report.passed, cases: report.cases.length, visibleCandidateStarts: 0 }))
}
main().catch(async error => { console.error(error.message); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } })
