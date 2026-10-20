// Reconstruct the single reviewed PE resource change; never execute the binary.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { NtExecutable, NtExecutableResource, Resource } = require('resedit')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function expectedRuntime(original, integrity) {
  assert.ok(Array.isArray(integrity) && integrity.length > 0)
  const names = new Set()
  for (const entry of integrity) {
    assert.deepEqual(Object.keys(entry).sort(), ['alg', 'file', 'value'])
    assert.match(entry.file, /^resources\\[^\\/:]+\.asar$/); assert.equal(entry.alg, 'SHA256'); assert.match(entry.value, /^[a-f0-9]{64}$/)
    assert.equal(names.has(entry.file), false); names.add(entry.file)
  }
  const executable = NtExecutable.from(original), resources = NtExecutableResource.from(executable)
  assert.equal(resources.entries.some(entry => entry.type === 'INTEGRITY'), false, 'Original runtime unexpectedly already has ASAR bindings')
  const version = Resource.VersionInfo.fromEntries(resources.entries); assert.equal(version.length, 1)
  const languages = version[0].getAllLanguagesForStringValues(); assert.equal(languages.length, 1)
  resources.entries.push({ type: 'INTEGRITY', id: 'ELECTRONASAR', bin: Buffer.from(JSON.stringify(integrity)), lang: languages[0].lang, codepage: languages[0].codepage })
  resources.outputResource(executable)
  return Buffer.from(executable.generate())
}
function verifyRuntime(original, candidate, integrity) {
  const expected = expectedRuntime(original, integrity)
  assert.equal(sha(candidate), sha(expected), 'Candidate runtime differs beyond the reviewed ASAR integrity resource')
  return { originalHash: sha(original), candidateHash: sha(candidate), reconstructedHash: sha(expected), allowedChange: 'Single INTEGRITY/ELECTRONASAR PE resource', integrity }
}
module.exports = { expectedRuntime, verifyRuntime }
