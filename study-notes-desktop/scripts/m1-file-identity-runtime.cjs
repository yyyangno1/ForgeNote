const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { spawn } = require('node:child_process'), { createHash, randomUUID } = require('node:crypto')
const { cleanEnvironment } = require('../electron/restore-process')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts'), sha = value => createHash('sha256').update(value).digest('hex')
let report, reportPath
async function run(exe, profile, temporary, nonce) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [path.join(__dirname, 'm1-file-identity-runtime-entry.cjs'), '--user-data-dir=' + profile], { windowsHide: true, stdio: 'ignore', env: { ...cleanEnvironment(), NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile, M1_IDENTITY_NONCE: nonce, TEMP: temporary, TMP: temporary } })
    let expired = false; const timer = setTimeout(() => { expired = true; child.kill('SIGKILL') }, 20000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => { clearTimeout(timer); if (!expired && code === 0) resolve(child.pid); else reject(Error('Windowless exact identity runtime verification failed')) })
  })
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-file-identity-runtime-')); reportPath = path.join(directory, 'report.json')
  const exe = path.join(root, 'node_modules/electron/dist/electron.exe'), formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar')
  const expectedExe = '35e415b035c9b1e68a390e3162afcfda8e4b4c4262b4824b5aa58f050f233572', expectedFormal = '17b34c1a98f907c9a6745191dcf8dcfb653ae9458ca97269d0569bf7f9cadcbd'
  assert.equal(sha(await fs.readFile(exe)), expectedExe); assert.equal(sha(await fs.readFile(formal)), expectedFormal)
  report = { protocol: 'm1-file-identity-runtime/1', testedAt: new Date().toISOString(), scope: 'Windowless source-module Electron main-process exact identity; not ASAR/packaged/foreground acceptance', completed: false, passed: false, m1Passed: false, visibleStarts: 0, sourceHashAlgorithm: 'sha256-bytes', sourceHashes: {}, cases: [] }
  for (const file of ['electron/file-identity.js', 'electron/restore-input.js', 'electron/raw-preservation.js', 'electron/restore-history.js', 'scripts/m1-file-identity-runtime.cjs', 'scripts/m1-file-identity-runtime-entry.cjs']) report.sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); const temporary = path.join(directory, 'tmp'); await fs.mkdir(temporary)
  for (const name of ['ordinary', '中文 空格', "特殊 & 单引号 ' 目录"]) {
    const profile = path.join(directory, name), nonce = randomUUID(); await fs.mkdir(profile)
    report.inFlight = { profile, name }; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    const pid = await run(exe, profile, temporary, nonce), result = JSON.parse(await fs.readFile(path.join(profile, 'identity-result.json')))
    assert.equal(result.passed, true); assert.equal(result.pid, pid); assert.equal(result.nonce, nonce); assert.equal(result.electron, '44.8.0'); assert.equal(result.isPackaged, false)
    assert.equal(result.windows, 0); assert.equal(result.userData, profile); assert.equal(result.sessionData, profile)
    for (const flag of ['exactRead', 'changedIdentityRejectedBeforeRead', 'handleClosed', 'rawV2Roundtrip', 'auditRead']) assert.equal(result[flag], true)
    assert.equal(result.syntheticBytesHash, sha('test')); report.cases.push({ name, profile, ...result, exitedNormally: true }); delete report.inFlight
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  }
  for (const [file, expected] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), expected)
  assert.equal(sha(await fs.readFile(exe)), expectedExe); assert.equal(sha(await fs.readFile(formal)), expectedFormal)
  const formalStat = await fs.stat(formal); assert.equal(formalStat.mtimeMs, 1792156977793.7942); assert.equal(formalStat.size, 81845131)
  report.completed = true; report.passed = report.cases.length === 3; report.formalAndRuntimeUnchanged = true
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: report.passed, cases: report.cases.length, visibleStarts: 0 }))
}
main().catch(async error => { console.error(error.stack); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } })
