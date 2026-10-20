// Evidence provenance guard, not report-author authentication.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), { createHash } = require('node:crypto')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const REQUIRED = ['package.json', 'package-lock.json', 'dist/index.html', 'electron/main.js', 'electron/preload.js', 'electron/file-identity.js']
const PROOFS = ['ui', 'precision', 'reinstall', 'regression', 'auditBaseline']
const UI_STEPS = ['m1-vite-boundary.cjs', 'm1-renderer-boundary.cjs', 'local-smoke.cjs', 'learning-smoke.cjs', 'm1-restore-ui-desktop.cjs', 'm1-ipc-boundary-check.cjs', 'm1-session-desktop.cjs', 'm1-background-check.cjs']
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function sourceName(file) {
  assert.ok(typeof file === 'string' && file && !file.includes('\\') && !file.includes(':') && !file.split('/').some(part => !part || part === '.' || part === '..'))
  return file
}
function validateGate(gate) {
  assert.equal(gate.protocol, 'm1-build-gate/2'); assert.equal(gate.passed, true); assert.equal(gate.completed, true)
  assert.equal(gate.sourceHashAlgorithm, 'sha256-bytes'); assert.equal(gate.audits.all, 0); assert.equal(gate.audits.production, 0)
  assert.equal(gate.audits.kind, 'historical-lock-snapshot')
  assert.ok(gate.sourceHashes && !Array.isArray(gate.sourceHashes))
  for (const [file, hash] of Object.entries(gate.sourceHashes)) { sourceName(file); assert.match(hash, /^[a-f0-9]{64}$/) }
  for (const file of REQUIRED) assert.ok(gate.sourceHashes[file], 'Missing required source: ' + file)
  assert.ok(Array.isArray(gate.proofs)); assert.deepEqual(gate.proofs.map(item => item.kind).sort(), [...PROOFS].sort())
  for (const proof of gate.proofs) { assert.ok(typeof proof.path === 'string' && path.isAbsolute(proof.path)); assert.match(proof.sha256, /^[a-f0-9]{64}$/) }
  assert.ok(Array.isArray(gate.uiSteps)); assert.deepEqual(gate.uiSteps.map(item => item.file), UI_STEPS)
  for (const proof of gate.uiSteps) { assert.ok(typeof proof.path === 'string' && path.isAbsolute(proof.path)); assert.match(proof.sha256, /^[a-f0-9]{64}$/) }
  return gate
}
async function artifact(file) {
  assert.ok(typeof file === 'string' && path.isAbsolute(file))
  const absolute = path.resolve(file), relative = path.relative(artifacts, absolute)
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  const stat = await fs.lstat(absolute, { bigint: true })
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n && stat.size <= 4n * 1024n * 1024n)
  assert.equal(await fs.realpath(absolute), absolute)
  const bytes = await fs.readFile(absolute); assert.ok(bytes.length <= 4 * 1024 * 1024)
  const after = await fs.lstat(absolute, { bigint: true })
  assert.ok(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink'].every(key => stat[key] === after[key]))
  return { path: absolute, bytes, sha256: sha(bytes) }
}
async function verifySources(hashes) {
  for (const [file, hash] of Object.entries(hashes)) {
    sourceName(file); const absolute = path.join(root, file)
    assert.equal(await fs.realpath(absolute), absolute); assert.equal(sha(await fs.readFile(absolute)), hash, 'Source changed: ' + file)
  }
}
async function loadGate(file) {
  const original = await artifact(file), gate = validateGate(JSON.parse(original.bytes))
  for (const proof of gate.proofs) {
    const current = await artifact(proof.path); assert.equal(current.sha256, proof.sha256, 'Evidence changed: ' + proof.kind)
    verifyProof(proof.kind, current.bytes, gate)
  }
  for (const proof of gate.uiSteps) assert.equal((await artifact(proof.path)).sha256, proof.sha256, 'Saved UI evidence changed: ' + proof.file)
  await verifySources(gate.sourceHashes)
  return gate
}
function verifyProof(kind, bytes, gate) {
  if (kind === 'regression') {
    for (const [name, value] of Object.entries({ tests: 540, pass: 540, fail: 0, cancelled: 0, skipped: 0, todo: 0 })) {
      const matches = [...bytes.toString().matchAll(new RegExp('^# ' + name + ' ([0-9]+)\\r?$', 'gm'))]
      assert.equal(matches.length, 1); assert.equal(Number(matches[0][1]), value)
    }
    return
  }
  const value = JSON.parse(bytes); assert.equal(value.passed, true)
  if (kind !== 'auditBaseline') assert.equal(value.completed ?? (kind === 'precision' ? true : undefined), true)
  if (kind === 'ui') {
    assert.equal(value.windowMode, 'hidden'); assert.deepEqual(value.steps.map(row => row.file), UI_STEPS)
    assert.ok(value.steps.every(row => row.passed === true))
  } else if (kind === 'precision') {
    assert.equal(value.protocol, 'm1-cycle23-exact-identity-source/1'); assert.equal(value.newCandidateTested, false); assert.equal(value.m1Passed, false)
  } else if (kind === 'reinstall') assert.equal(value.testCount, 17)
  else if (kind === 'auditBaseline') {
    assert.equal(value.audits.all, 0); assert.equal(value.audits.production, 0)
    for (const file of ['package.json', 'package-lock.json']) assert.equal(value.sourceHashes[file], gate.sourceHashes[file])
  }
  if (kind === 'ui' || kind === 'reinstall') for (const [file, hash] of Object.entries(value.sourceHashes)) assert.equal(gate.sourceHashes[file], hash, 'Proof source mismatch: ' + file)
  if (kind === 'precision') for (const [file, hash] of Object.entries(value.sourceHashes)) if (/^(electron|src|build|dist)\//.test(file) || ['package.json', 'package-lock.json'].includes(file)) assert.equal(gate.sourceHashes[file], hash)
}
module.exports = { validateGate, sourceName, artifact, verifySources, verifyProof, loadGate, REQUIRED, PROOFS, UI_STEPS, sha, root, artifacts }
