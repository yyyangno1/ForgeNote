// Explicit candidate selection; preserve construction hashes and freeze exact test deltas.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { artifact, sourceName, sha, root, artifacts } = require('./m1-build-gate.cjs')
const TEST_CHANGES = Object.freeze(['scripts/m1-asar-restore-desktop.cjs', 'scripts/m1-asar-ipc-boundary.cjs', 'scripts/m1-asar-main-crash.cjs'])
const ADDITIONS = Object.freeze(['scripts/m1-candidate-input.cjs', 'scripts/m1-candidate-input.test.cjs'])
function argumentsFor(args, allowQuick = true) {
  assert.ok(Array.isArray(args)); let candidate, quick = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--candidate') { assert.equal(candidate, undefined); assert.ok(typeof args[i + 1] === 'string' && !args[i + 1].startsWith('--')); candidate = path.resolve(args[++i]) }
    else if (args[i] === '--quick') { assert.equal(allowQuick, true); assert.equal(quick, false); quick = true }
    else throw Error('Unknown candidate test argument')
  }
  assert.ok(candidate, 'Explicit --candidate is required'); return { candidate, quick }
}
function classifySources(construction, current) {
  const changes = []
  for (const [file, before] of Object.entries(construction)) {
    sourceName(file); assert.match(before, /^[a-f0-9]{64}$/); assert.match(current[file], /^[a-f0-9]{64}$/)
    if (before !== current[file]) { assert.ok(TEST_CHANGES.includes(file), 'Non-test source changed: ' + file); changes.push({ file, constructionHash: before, currentHash: current[file] }) }
  }
  for (const [file, hash] of Object.entries(current)) { sourceName(file); assert.match(hash, /^[a-f0-9]{64}$/); if (!Object.hasOwn(construction, file)) assert.ok(ADDITIONS.includes(file), 'Unregistered test source: ' + file) }
  return changes
}
function metadata(candidate) {
  assert.equal(candidate.protocol, 'm1-directory-candidate/1'); assert.equal(candidate.passed, true); assert.equal(candidate.completed, true); assert.equal(candidate.sourceHashAlgorithm, 'sha256-bytes')
  assert.ok(candidate.sourceHashes && !Array.isArray(candidate.sourceHashes))
  for (const file of ['package.json', 'package-lock.json', 'electron/main.js', 'electron/preload.js', 'electron/file-identity.js', 'dist/index.html']) assert.match(candidate.sourceHashes[file], /^[a-f0-9]{64}$/)
  assert.ok(candidate.asar && path.isAbsolute(candidate.asar.path)); assert.match(candidate.asar.sha256, /^[a-f0-9]{64}$/)
  assert.ok(Number.isSafeInteger(candidate.asar.size) && candidate.asar.size > 0 && candidate.asar.size <= 128 * 1024 * 1024); assert.equal(candidate.asar.unpackedFiles, 0)
  assert.equal(candidate.runtime.version, '44.8.0'); assert.equal(candidate.runtime.originalExe.sha256, '35e415b035c9b1e68a390e3162afcfda8e4b4c4262b4824b5aa58f050f233572')
  assert.match(candidate.runtime.candidateExe.sha256, /^[a-f0-9]{64}$/); assert.ok(path.isAbsolute(candidate.gatePath))
  return candidate
}
async function readCandidate(file) { const value = await artifact(file); return { ...value, candidate: metadata(JSON.parse(value.bytes)) } }
async function physical(file, expected, maxBytes) {
  const relative = path.relative(artifacts, file); assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  const stat = await fs.lstat(file, { bigint: true }); assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n && stat.size <= BigInt(maxBytes)); assert.equal(await fs.realpath(file), file)
  if (expected.size !== undefined) assert.equal(stat.size, BigInt(expected.size))
  assert.equal(sha(await fs.readFile(file)), expected.sha256)
  return stat
}
async function loadCandidate(args, allowQuick = true) {
  const options = argumentsFor(args, allowQuick), record = await readCandidate(options.candidate), candidate = record.candidate
  await physical(candidate.asar.path, candidate.asar, 128 * 1024 * 1024)
  await physical(path.join(path.dirname(path.dirname(candidate.asar.path)), '学习记事本.exe'), candidate.runtime.candidateExe, 300 * 1024 * 1024)
  assert.equal(sha(await fs.readFile(path.join(root, 'node_modules/electron/dist/electron.exe'))), candidate.runtime.originalExe.sha256)
  const gate = await artifact(candidate.gatePath); assert.deepEqual(JSON.parse(gate.bytes).sourceHashes, candidate.sourceHashes)
  const currentSourceHashes = {}
  for (const file of [...Object.keys(candidate.sourceHashes), ...ADDITIONS]) { sourceName(file); const absolute = path.join(root, file); assert.equal(await fs.realpath(absolute), absolute); currentSourceHashes[file] = sha(await fs.readFile(absolute)) }
  const testChanges = classifySources(candidate.sourceHashes, currentSourceHashes)
  const actual = []
  async function inventory(directory) {
    for (const item of await fs.readdir(path.join(root, directory), { withFileTypes: true })) { const file = directory + '/' + item.name; assert.equal(item.isSymbolicLink(), false); if (item.isDirectory()) await inventory(file); else if (item.isFile()) actual.push(file) }
  }
  for (const directory of ['electron', 'src', 'build', 'dist']) await inventory(directory)
  assert.deepEqual(actual.sort(), Object.keys(candidate.sourceHashes).filter(file => /^(electron|src|build|dist)\//.test(file)).sort(), 'Application source inventory changed')
  const archive = require('@electron/asar')
  const required = Object.keys(candidate.sourceHashes).filter(file => /^(electron|dist)\//.test(file) || file === 'build/icon.png')
  assert.equal(required.length, candidate.asar.requiredSourceFiles)
  for (const file of required) assert.equal(sha(archive.extractFile(candidate.asar.path, file.split('/').join(path.sep))), currentSourceHashes[file], 'Actual ASAR application bytes differ: ' + file)
  const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar'), formalStat = await fs.stat(formal)
  assert.equal(sha(await fs.readFile(formal)), candidate.formalBefore.sha256); assert.equal(formalStat.size, candidate.formalBefore.size); assert.equal(formalStat.mtimeMs, candidate.formalBefore.mtimeMs)
  return { candidate, staticPath: record.path, staticBytes: record.bytes, quick: options.quick, currentSourceHashes, provenance: { protocol: 'candidate-runtime-provenance/1', constructionReportHash: record.sha256, constructionGateHash: gate.sha256, constructionSourceHashes: candidate.sourceHashes, testChanges, applicationBytesAndInventoryMatch: true, allowedTestChanges: TEST_CHANGES, testAdditions: ADDITIONS } }
}
module.exports = { argumentsFor, classifySources, metadata, readCandidate, loadCandidate, TEST_CHANGES, ADDITIONS }
