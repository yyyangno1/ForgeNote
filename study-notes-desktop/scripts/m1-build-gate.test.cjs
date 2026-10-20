const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const { validateGate, sourceName, artifact, verifySources, verifyProof, REQUIRED, PROOFS, UI_STEPS, sha, root, artifacts } = require('./m1-build-gate.cjs')
const clone = value => JSON.parse(JSON.stringify(value))
const fixture = () => ({ protocol: 'm1-build-gate/2', passed: true, completed: true, sourceHashAlgorithm: 'sha256-bytes', audits: { all: 0, production: 0, kind: 'historical-lock-snapshot' }, sourceHashes: Object.fromEntries(REQUIRED.map(file => [file, 'a'.repeat(64)])), proofs: PROOFS.map(kind => ({ kind, path: path.join(artifacts, kind + '.json'), sha256: 'b'.repeat(64) })), uiSteps: UI_STEPS.map(file => ({ file, path: path.join(artifacts, file + '.json'), sha256: 'c'.repeat(64) })) })
test('当前构建门有效结构保留全部必需来源和证据项', () => { const gate = fixture(); assert.equal(validateGate(gate), gate); for (const file of REQUIRED) assert.equal(sourceName(file), file) })
test('构建门未完成/失败/协议或算法错误不得晋级', () => {
  for (const change of [{ passed: false }, { completed: false }, { protocol: 'legacy' }, { sourceHashAlgorithm: 'object-hash' }]) assert.throws(() => validateGate(Object.assign(fixture(), change)))
})
test('构建门缺必需来源、非法摘要与越界路径拒绝', () => {
  for (const name of REQUIRED) { const gate = fixture(); delete gate.sourceHashes[name]; assert.throws(() => validateGate(gate)) }
  for (const name of ['../secret', '/absolute', 'C:/secret', 'electron/../file', 'electron//file', 'electron\\main.js']) assert.throws(() => sourceName(name))
  const gate = fixture(); gate.sourceHashes['electron/main.js'] = 'not-sha'; assert.throws(() => validateGate(gate))
})
test('构建门缺/重复/错证据与错误审计范围拒绝', () => {
  for (const mutate of [g => g.proofs.pop(), g => { g.proofs[0] = clone(g.proofs[1]) }, g => { g.proofs[0].sha256 = 'bad' }, g => { g.proofs[0].path = 'relative.json' }, g => { g.audits.kind = 'fresh-audit' }, g => { g.audits.all = 1 }, g => g.uiSteps.pop(), g => { g.uiSteps[0].sha256 = 'bad' }]) { const gate = fixture(); mutate(gate); assert.throws(() => validateGate(gate)) }
})
test('构建证据实际文件受范围/链接/大小/JSON约束', async () => {
  await fs.mkdir(artifacts, { recursive: true }); const dir = await fs.mkdtemp(path.join(artifacts, 'm1-gate-test-')), file = path.join(dir, 'evidence.json')
  await fs.writeFile(file, '{"synthetic":true}'); const read = await artifact(file); assert.equal(read.sha256, sha(read.bytes)); assert.equal(JSON.parse(read.bytes).synthetic, true)
  await assert.rejects(artifact(path.join(root, 'package.json')))
  await fs.link(file, path.join(dir, 'hardlink.json')); await assert.rejects(artifact(file))
  const large = path.join(dir, 'large.json'); await fs.writeFile(large, Buffer.alloc(4 * 1024 * 1024 + 1)); await assert.rejects(artifact(large))
  const bad = path.join(dir, 'bad.json'); await fs.writeFile(bad, '{'); assert.throws(() => JSON.parse('{'))
  assert.equal((await artifact(bad)).bytes.toString(), '{'); assert.throws(() => verifyProof('ui', Buffer.from('{'), fixture()))
})
test('当前源字节漂移及失败/旧版本界面或TAP证据拒绝', async () => {
  const bytes = await fs.readFile(path.join(root, 'package.json')); await verifySources({ 'package.json': sha(bytes) })
  await assert.rejects(verifySources({ 'package.json': '0'.repeat(64) })); await assert.rejects(verifySources({ '../outside': 'a'.repeat(64) }))
  const gate = fixture(), valid = { passed: true, completed: true, windowMode: 'hidden', steps: UI_STEPS.map(file => ({ file, passed: true })), sourceHashes: {} }
  verifyProof('ui', Buffer.from(JSON.stringify(valid)), gate)
  for (const mutate of [v => { v.steps[0].passed = false }, v => { v.steps.pop() }, v => { v.windowMode = 'visible' }, v => { v.sourceHashes['package.json'] = 'f'.repeat(64) }]) { const value = clone(valid); mutate(value); assert.throws(() => verifyProof('ui', Buffer.from(JSON.stringify(value)), gate)) }
  const tap = Object.entries({ tests: 540, pass: 540, fail: 0, cancelled: 0, skipped: 0, todo: 0 }).map(([key, value]) => '# ' + key + ' ' + value).join('\n')
  verifyProof('regression', Buffer.from(tap), gate); assert.throws(() => verifyProof('regression', Buffer.from(tap.replace('pass 540', 'pass 539')), gate)); assert.throws(() => verifyProof('regression', Buffer.from(tap + '\n# fail 0'), gate))
})
