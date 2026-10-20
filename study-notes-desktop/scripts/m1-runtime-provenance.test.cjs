const { test } = require('node:test')
const assert = require('node:assert/strict')
const { NtExecutable, NtExecutableResource, Resource } = require('resedit')
const { expectedRuntime, verifyRuntime } = require('./m1-runtime-provenance.cjs')
function original() {
  const executable = NtExecutable.createEmpty(false), resources = NtExecutableResource.from(executable)
  const version = Resource.VersionInfo.create({ lang: 1033, fixedInfo: {}, strings: [{ lang: 1033, codepage: 1200, values: { FileVersion: '44.8.0', FileDescription: 'SYNTHETIC-NONEXECUTABLE-FIXTURE' } }] })
  version.outputToResourceEntries(resources.entries); resources.outputResource(executable)
  return Buffer.from(executable.generate())
}
const bindings = [{ file: 'resources\\app.asar', alg: 'SHA256', value: 'a'.repeat(64) }]
test('只增加精确ASAR摘要资源的合成PE可追溯到原件', () => {
  const source = original(), before = Buffer.from(source), candidate = expectedRuntime(source, bindings)
  const result = verifyRuntime(source, candidate, bindings)
  assert.equal(result.candidateHash, result.reconstructedHash); assert.notEqual(result.originalHash, result.candidateHash); assert.deepEqual(source, before)
})
test('摘要错/漏/额外绑定及重复或越界资源名拒绝', () => {
  const source = original(), candidate = expectedRuntime(source, bindings)
  for (const value of [[{ ...bindings[0], value: 'b'.repeat(64) }], [...bindings, { ...bindings[0], file: 'resources\\extra.asar' }], [], [...bindings, ...bindings], [{ ...bindings[0], file: '..\\app.asar' }]]) assert.throws(() => verifyRuntime(source, candidate, value))
})
test('摘要不变但PE其他字节变化不能通过', () => {
  const source = original(), candidate = expectedRuntime(source, bindings), changed = Buffer.from(candidate)
  changed[20] ^= 1
  assert.throws(() => verifyRuntime(source, changed, bindings), /differs beyond/)
})
test('增加额外资源或使用另一原件都不能冒充仅摘要变化', () => {
  const source = original(), candidate = expectedRuntime(source, bindings), executable = NtExecutable.from(candidate), resources = NtExecutableResource.from(executable)
  resources.entries.push({ type: 'EXTRA', id: 'UNREVIEWED', lang: 1033, codepage: 1200, bin: Buffer.from('SYNTHETIC') }); resources.outputResource(executable)
  assert.throws(() => verifyRuntime(source, Buffer.from(executable.generate()), bindings), /differs beyond/)
  const changed = Buffer.from(source); changed[20] ^= 1
  assert.throws(() => verifyRuntime(changed, candidate, bindings), /differs beyond/)
})
