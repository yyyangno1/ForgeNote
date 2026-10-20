const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const { argumentsFor, classifySources, metadata, readCandidate, TEST_CHANGES, ADDITIONS } = require('./m1-candidate-input.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts'), h = 'a'.repeat(64), changed = 'b'.repeat(64)
const fixture = () => ({ protocol: 'm1-directory-candidate/1', passed: true, completed: true, sourceHashAlgorithm: 'sha256-bytes', sourceHashes: Object.fromEntries(['package.json', 'package-lock.json', 'electron/main.js', 'electron/preload.js', 'electron/file-identity.js', 'dist/index.html'].map(file => [file, h])), asar: { path: path.join(artifacts, 'synthetic.asar'), sha256: h, size: 1, unpackedFiles: 0 }, runtime: { version: '44.8.0', originalExe: { sha256: '35e415b035c9b1e68a390e3162afcfda8e4b4c4262b4824b5aa58f050f233572' }, candidateExe: { sha256: h } }, gatePath: path.join(artifacts, 'synthetic-gate.json') })
test('候选必须显式选择，未知/重复参数或IPC快速开关拒绝', () => {
  assert.deepEqual(argumentsFor(['--candidate', 'ui-artifacts/report.json', '--quick']), { candidate: path.resolve('ui-artifacts/report.json'), quick: true })
  for (const args of [[], ['--candidate'], ['--quick'], ['--candidate', 'x', '--candidate', 'y'], ['--candidate', 'x', '--quick', '--quick'], ['--candidate', 'x', '--force']]) assert.throws(() => argumentsFor(args))
  assert.throws(() => argumentsFor(['--candidate', 'x', '--quick'], false))
})
test('仅三个已声明测试驱动差异可单独登记，业务或其他脚本漂移拒绝', () => {
  for (const file of TEST_CHANGES) assert.deepEqual(classifySources({ [file]: h }, { [file]: changed }), [{ file, constructionHash: h, currentHash: changed }])
  for (const file of ['electron/main.js', 'src/main.js', 'package.json', 'package-lock.json', 'scripts/m1-asar-test-entry.cjs', 'scripts/unrelated.cjs']) assert.throws(() => classifySources({ [file]: h }, { [file]: changed }))
})
test('来源缺项、非法SHA、越界或未登记新增测试文件拒绝', () => {
  assert.throws(() => classifySources({ 'electron/main.js': h }, {})); assert.throws(() => classifySources({ '../outside': h }, { '../outside': h }))
  assert.throws(() => classifySources({ 'electron/main.js': 'bad' }, { 'electron/main.js': 'bad' }))
  assert.throws(() => classifySources({}, { 'scripts/new-arbitrary.cjs': h }))
  assert.deepEqual(classifySources({}, Object.fromEntries(ADDITIONS.map(file => [file, h]))), [])
})
test('候选报告实际普通文件可读，越界/硬链接/坏JSON/未通过拒绝', async () => {
  await fs.mkdir(artifacts, { recursive: true }); const dir = await fs.mkdtemp(path.join(artifacts, 'm1-candidate-input-test-')), file = path.join(dir, 'report.json')
  await fs.writeFile(file, JSON.stringify(fixture())); assert.equal((await readCandidate(file)).candidate.completed, true)
  await assert.rejects(readCandidate(path.resolve(__dirname, '../package.json')))
  await fs.link(file, path.join(dir, 'linked.json')); await assert.rejects(readCandidate(file))
  const bad = path.join(dir, 'bad.json'); await fs.writeFile(bad, '{'); await assert.rejects(readCandidate(bad))
  await fs.writeFile(bad, JSON.stringify({ ...fixture(), passed: false })); await assert.rejects(readCandidate(bad))
})
test('候选协议、完成、必需模块、大小和运行时元数据严格拒绝', () => {
  assert.equal(metadata(fixture()).passed, true)
  for (const change of [v => { v.protocol = 'unknown' }, v => { v.completed = false }, v => { delete v.sourceHashes['electron/file-identity.js'] }, v => { v.asar.size = 0 }, v => { v.asar.size = 129 * 1024 * 1024 }, v => { v.asar.unpackedFiles = 1 }, v => { v.runtime.version = '30' }, v => { v.runtime.originalExe.sha256 = h }]) { const value = fixture(); change(value); assert.throws(() => metadata(value)) }
})
