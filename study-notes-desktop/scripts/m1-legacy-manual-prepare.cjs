// Copies an already-owned old program and synthetic branches. No visible launch.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), { spawn } = require('node:child_process'), { randomUUID } = require('node:crypto')
const archive = require('@electron/asar'), identity = require('../electron/file-identity')
const { root, artifacts, sha, artifact, sourceName } = require('./m1-build-gate.cjs')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const { copyProfile, scan } = require('./m1-profile-copy.cjs')
const { cleanEnvironment } = require('../electron/restore-process')
const OLD_EXE = 'bc1afa588af303fce744a2965036765136b26bc5e9dacab6a35188973463ea7f', OLD_ASAR = '17b34c1a98f907c9a6745191dcf8dcfb653ae9458ca97269d0569bf7f9cadcbd'
let report, reportPath
async function inventory(directory) {
  assert.equal(await fs.realpath(directory), directory); const rows = []; let total = 0
  async function walk(current, relative, depth) {
    assert.ok(depth <= 16); const dirStat = await identity.lstat(fs, current); assert.ok(dirStat.isDirectory() && !dirStat.isSymbolicLink()); assert.equal(await fs.realpath(current), current)
    rows.push({ path: relative, directory: true, identity: identity.snapshot(dirStat) })
    for (const item of (await fs.readdir(current, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      assert.ok(rows.length < 4096); const file = path.join(current, item.name), name = relative ? relative + '/' + item.name : item.name; sourceName(name)
      const before = await identity.lstat(fs, file); assert.ok(!before.isSymbolicLink()); assert.equal(await fs.realpath(file), file)
      if (before.isDirectory()) await walk(file, name, depth + 1)
      else {
        assert.ok(before.isFile() && before.nlink === 1n && before.size <= 300n * 1024n * 1024n)
        total += Number(before.size); assert.ok(total <= 1024 * 1024 * 1024)
        const bytes = await fs.readFile(file), after = await identity.lstat(fs, file); assert.ok(identity.same(before, after)); assert.equal(BigInt(bytes.length), before.size)
        rows.push({ path: name, bytes: bytes.length, sha256: sha(bytes), identity: identity.snapshot(before) })
      }
    }
  }
  await walk(directory, '', 0)
  const content = rows.map(({ identity, ...row }) => row)
  return { rows, totalBytes: total, sourceFingerprint: sha(JSON.stringify(rows)), contentFingerprint: sha(JSON.stringify(content)) }
}
async function copyProgram(source, target, before) {
  assert.ok(target.startsWith(artifacts + path.sep)); assert.equal(await fs.realpath(path.dirname(target)), path.dirname(target))
  try { await fs.lstat(target); throw Error('Target exists') } catch (e) { if (e.code !== 'ENOENT') throw e }
  await fs.cp(source, target, { recursive: true, errorOnExist: true, force: false, dereference: false })
  const copied = await inventory(target); assert.equal(copied.contentFingerprint, before.contentFingerprint)
  assert.equal((await inventory(source)).sourceFingerprint, before.sourceFingerprint); return copied
}
async function probe(executable, directory, profile, output, nonce) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['--user-data-dir=' + profile], { windowsHide: true, stdio: 'ignore', env: { ...cleanEnvironment(), TEMP: directory, TMP: directory, M1_PROBE_BASE: directory, M1_EXPECTED_DATA: profile, M1_PROBE_RESULT: output, M1_PROBE_NONCE: nonce } })
    let expired = false; const timer = setTimeout(() => { expired = true; child.kill('SIGKILL') }, 15000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => { clearTimeout(timer); if (!expired && code === 0) resolve(child.pid); else reject(Error('Old packaged path probe refused or failed')) })
  })
}
async function main() {
  assert.equal(process.argv.length, 2)
  const selected = await loadCandidate(['--candidate', path.join(artifacts, 'm1-directory-candidate-wVT47P/report.json')])
  const input = await artifact(path.join(artifacts, 'm1-native-manual-TV0biC/report.json')), previous = JSON.parse(input.bytes)
  const program = path.join(root, 'dist_guarded/win-unpacked'), originalAsar = path.join(program, 'resources/app.asar'), originalExe = path.join(program, '学习记事本.exe')
  assert.equal(sha(await fs.readFile(originalExe)), OLD_EXE); assert.equal(sha(await fs.readFile(originalAsar)), OLD_ASAR)
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-legacy-manual-')); reportPath = path.join(directory, 'report.json')
  report = { protocol: 'm1-legacy-manual-inputs/1', preparedAt: new Date().toISOString(), prepared: false, passed: false, m1_1Passed: false, m1Passed: false, visibleStartsByAgent: 0, userStartsBefore: 2, remainingAuthorizedStarts: 1, directory, sourceProgram: program, previousProfile: previous.profile, previousInputsHash: input.sha256, sourceHashes: { ...selected.currentSourceHashes }, oldExeHash: OLD_EXE, oldAsarHash: OLD_ASAR }
  for (const file of ['scripts/m1-legacy-manual-prepare.cjs', 'scripts/m1-legacy-path-probe-entry.cjs', 'scripts/m1-profile-copy.cjs']) report.sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  const persist = () => fs.writeFile(reportPath, JSON.stringify(report, null, 2)); await persist()
  const oldBefore = await inventory(program), oldProgram = path.join(directory, 'old-program')
  const copied = await copyProgram(program, oldProgram, oldBefore); report.programFingerprint = copied.contentFingerprint; report.programRows = copied.rows.map(({ identity, ...row }) => row)
  report.originalProgramFingerprint = oldBefore.sourceFingerprint; report.oldProgram = oldProgram; await persist()
  const probeProgram = path.join(directory, 'probe-program'); await copyProgram(program, probeProgram, oldBefore)
  const probeSource = path.join(directory, 'probe-source'), probeProfile = path.join(directory, 'probe-profile'), temporary = path.join(directory, 'tmp')
  await fs.mkdir(probeSource); await fs.mkdir(probeProfile); await fs.mkdir(temporary)
  const metadata = JSON.parse(archive.extractFile(originalAsar, 'package.json')); metadata.main = 'probe.cjs'
  await fs.writeFile(path.join(probeSource, 'package.json'), JSON.stringify(metadata), { flag: 'wx' })
  await fs.copyFile(path.join(__dirname, 'm1-legacy-path-probe-entry.cjs'), path.join(probeSource, 'probe.cjs'), require('node:fs').constants.COPYFILE_EXCL)
  const probeAsar = path.join(probeProgram, 'resources/app.asar'); await fs.rename(probeAsar, path.join(probeProgram, 'resources/original-app.asar'))
  await archive.createPackage(probeSource, probeAsar)
  const output = path.join(probeProfile, 'probe-result.json'), nonce = randomUUID(), probeExe = path.join(probeProgram, '学习记事本.exe')
  assert.equal(sha(await fs.readFile(probeExe)), OLD_EXE)
  const pid = await probe(probeExe, directory, probeProfile, output, nonce), result = JSON.parse(await fs.readFile(output))
  assert.equal(result.passed, true); assert.equal(result.pid, pid); assert.equal(result.nonce, nonce); assert.equal(result.electron, '30.5.1'); assert.equal(result.windows, 0); assert.equal(result.appPath, probeAsar); assert.equal(result.name, metadata.productName || metadata.name)
  report.pathProbe = { ...result, exitedNormally: true, scope: 'Same old executable bytes, synthetic sole-main ASAR; no old business or visible window' }; await persist()
  const preserved = path.join(directory, 'new-preserved'); report.newBranchCopy = await copyProfile(previous.profile, preserved)
  const baseline = path.join(directory, 'baseline'), oldProfile = path.join(directory, 'old-profile')
  await fs.mkdir(path.join(baseline, 'personal/learning'), { recursive: true })
  const notesBytes = await fs.readFile(path.join(previous.profile, 'personal/notes.json')), learningBytes = await fs.readFile(path.join(previous.profile, 'personal/learning/learning.json'))
  assert.equal(sha(notesBytes), previous.initialNotesHash); assert.equal(sha(learningBytes), previous.initialLearningHash)
  const notes = JSON.parse(notesBytes), learning = JSON.parse(learningBytes)
  notes.settings.nickname = '隔离回退·升级前基线'; notes.diaries[0].title = '隔离回退·升级前样本'
  assert.equal(learning.config.encryptedKey, ''); assert.equal(learning.config.model, '')
  await fs.writeFile(path.join(baseline, 'personal/notes.json'), JSON.stringify(notes, null, 2), { flag: 'wx' }); await fs.writeFile(path.join(baseline, 'personal/learning/learning.json'), learningBytes, { flag: 'wx' })
  report.oldProfileCopy = await copyProfile(baseline, oldProfile); report.baseline = baseline; report.oldProfile = oldProfile; report.baselineScan = await scan(baseline)
  report.expectedNickname = notes.settings.nickname; report.expectedEditedNickname = '隔离回退·独立编辑'
  const executable = path.join(oldProgram, '学习记事本.exe'), quote = value => "'" + value.replaceAll("'", "''") + "'"
  report.command = 'Start-Process -FilePath ' + quote(executable) + ' -ArgumentList ' + quote('"--user-data-dir=' + oldProfile + '"')
  report.expectedNotesPath = path.join(oldProfile, 'personal/notes.json')
  assert.equal((await inventory(program)).sourceFingerprint, oldBefore.sourceFingerprint); assert.equal((await inventory(oldProgram)).contentFingerprint, copied.contentFingerprint)
  assert.equal((await scan(previous.profile)).sourceFingerprint, report.newBranchCopy.sourceFingerprint)
  await loadCandidate(['--candidate', selected.staticPath])
  for (const [file, hash] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), hash)
  report.prepared = true; report.formalProgramAndNewDataUnchanged = true; await persist()
  console.log(JSON.stringify({ reportPath, prepared: true, visibleStartsByAgent: 0, command: report.command, oldProfile, expectedNotesPath: report.expectedNotesPath, pathProbePassed: true, programFiles: report.programRows.filter(r => !r.directory).length, newPreserved: preserved }, null, 2))
}
main().catch(async error => { console.error(error.stack); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, prepared: false })) } })
