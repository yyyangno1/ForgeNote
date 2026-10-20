const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { prepareToolchain, PATCH, hash } = require('./m1-toolchain-prepare.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function fixture(version = PATCH.version) {
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-tool-patch-')); await fs.mkdir(path.join(directory, 'out'))
  const prepared = await fs.readFile(path.resolve(__dirname, '../node_modules/builder-util-runtime/out/httpExecutor.js'))
  assert.equal(hash(prepared), PATCH.afterHash)
  let source = prepared.toString('utf8'); for (const [before, after] of PATCH.replacements) source = source.replace(after, before); source = source.trimEnd()
  assert.equal(hash(source), PATCH.beforeHash)
  await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({ version })); await fs.writeFile(path.join(directory, 'out/httpExecutor.js'), source)
  return { directory, file: path.join(directory, 'out/httpExecutor.js'), source, prepared }
}
test('发布原件只应用已审核两行补丁，幂等不重写已准备文件', async () => {
  const f = await fixture(); assert.equal((await prepareToolchain({ runtimeDirectory: f.directory })).status, 'prepared'); assert.deepEqual(await fs.readFile(f.file), f.prepared)
  const before = await fs.stat(f.file, { bigint: true }); assert.equal((await prepareToolchain({ runtimeDirectory: f.directory })).status, 'already-prepared'); const after = await fs.stat(f.file, { bigint: true })
  assert.equal(after.ino, before.ino); assert.equal(after.mtimeNs, before.mtimeNs); assert.deepEqual(await fs.readdir(path.dirname(f.file)), ['httpExecutor.js'])
})
test('未来版本、意外源内容或链接拒绝且保留原件', async () => {
  const version = await fixture('9.8.0'); await assert.rejects(prepareToolchain({ runtimeDirectory: version.directory })); assert.equal(await fs.readFile(version.file, 'utf8'), version.source)
  const changed = await fixture(); await fs.writeFile(changed.file, 'SYNTHETIC-UNREVIEWED'); await assert.rejects(prepareToolchain({ runtimeDirectory: changed.directory })); assert.equal(await fs.readFile(changed.file, 'utf8'), 'SYNTHETIC-UNREVIEWED')
  const linked = await fixture(); await fs.link(linked.file, path.join(linked.directory, 'linked.js')); await assert.rejects(prepareToolchain({ runtimeDirectory: linked.directory })); assert.equal(await fs.readFile(linked.file, 'utf8'), linked.source)
})
test('有限替换失败不删除原目标，清理自己的临时文件', async () => {
  const f = await fixture(); let renames = 0, waits = 0
  const io = { ...fs, rename: async () => { renames++; throw Object.assign(Error('Synthetic sharing violation'), { code: 'EPERM' }) } }
  await assert.rejects(prepareToolchain({ runtimeDirectory: f.directory, io, sleep: async () => { waits++ } }), { code: 'EPERM' })
  assert.equal(renames, 5); assert.equal(waits, 4); assert.equal(await fs.readFile(f.file, 'utf8'), f.source); assert.deepEqual(await fs.readdir(path.dirname(f.file)), ['httpExecutor.js'])
})
test('复制/同步期间原目标变化时拒绝，不覆盖其他进程内容', async () => {
  const f = await fixture(); let checks = 0
  const io = { ...fs, readFile: async (...args) => { const bytes = await fs.readFile(...args); if (args[0] === f.file && ++checks === 1) await fs.writeFile(f.file, 'SYNTHETIC-LATER-WRITE'); return bytes } }
  await assert.rejects(prepareToolchain({ runtimeDirectory: f.directory, io })); assert.equal(await fs.readFile(f.file, 'utf8'), 'SYNTHETIC-LATER-WRITE')
})
test('并行准备最终为相同固定补丁，不遗留临时文件', async () => {
  const f = await fixture(); const results = await Promise.all([prepareToolchain({ runtimeDirectory: f.directory }), prepareToolchain({ runtimeDirectory: f.directory })])
  assert.ok(results.every(value => ['prepared', 'already-prepared'].includes(value.status))); assert.equal(hash(await fs.readFile(f.file)), PATCH.afterHash); assert.deepEqual(await fs.readdir(path.dirname(f.file)), ['httpExecutor.js'])
})

test('读stat后另一个准备已完成，同一已审核补丁仍应幂等而非随机失败', async () => {
  const f = await fixture(); let enter, release, paused = false
  const entered = new Promise(resolve => { enter = resolve }), gate = new Promise(resolve => { release = resolve })
  const io = { ...fs, lstat: async (...args) => { const stat = await fs.lstat(...args); if (args[0] === f.file && !paused) { paused = true; enter(); await gate }; return stat } }
  const first = prepareToolchain({ runtimeDirectory: f.directory, io }); first.catch(() => {})
  await entered; assert.equal((await prepareToolchain({ runtimeDirectory: f.directory })).status, 'prepared'); release()
  assert.equal((await first).status, 'already-prepared'); assert.equal(hash(await fs.readFile(f.file)), PATCH.afterHash)
})
