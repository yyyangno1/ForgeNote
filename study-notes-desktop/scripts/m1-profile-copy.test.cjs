const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const { copyProfile, scan, LIMITS } = require('./m1-profile-copy.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function fixture() {
  await fs.mkdir(artifacts, { recursive: true }); const dir = await fs.mkdtemp(path.join(artifacts, 'm1-profile-copy-test-')), source = path.join(dir, 'source')
  await fs.mkdir(path.join(source, 'personal'), { recursive: true }); await fs.writeFile(path.join(source, 'Local State'), 'SYNTHETIC-LOCAL-STATE'); await fs.writeFile(path.join(source, 'personal/notes.json'), 'SYNTHETIC-NOTES')
  return { dir, source, target: path.join(dir, 'target') }
}
test('隔离完整复制保留Local State/正文并验证源与目标，回执无正文', async () => {
  const f = await fixture(), before = await scan(f.source), result = await copyProfile(f.source, f.target)
  assert.equal(result.complete, true); assert.equal(result.files, 2); assert.equal((await scan(f.source)).sourceFingerprint, before.sourceFingerprint); assert.equal((await scan(f.target)).contentFingerprint, before.contentFingerprint)
  assert.equal(await fs.readFile(path.join(f.target, 'Local State'), 'utf8'), 'SYNTHETIC-LOCAL-STATE'); assert.equal(JSON.stringify(result).includes('SYNTHETIC-NOTES'), false)
})
test('复制不得覆盖既有目标或允许重叠/越界目录', async () => {
  const f = await fixture(); await fs.mkdir(f.target); await fs.writeFile(path.join(f.target, 'keep'), 'KEEP')
  await assert.rejects(copyProfile(f.source, f.target), error => error.code === 'TARGET_EXISTS'); assert.equal(await fs.readFile(path.join(f.target, 'keep'), 'utf8'), 'KEEP')
  for (const target of [f.source, path.join(f.source, 'nested'), f.dir, path.resolve(__dirname, '..')]) await assert.rejects(copyProfile(f.source, target), error => error.code === 'UNSAFE_PROFILE')
})
test('真实hardlink/junction均拒绝，外部哨兵保持', async () => {
  const f = await fixture(); await fs.link(path.join(f.source, 'Local State'), path.join(f.dir, 'linked'))
  await assert.rejects(copyProfile(f.source, f.target), error => error.code === 'UNSAFE_PROFILE')
  const g = await fixture(), outside = path.join(g.dir, 'outside'); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'sentinel'), 'KEEP')
  await fs.symlink(outside, path.join(g.source, 'junction'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(copyProfile(g.source, g.target), error => error.code === 'UNSAFE_PROFILE'); assert.equal(await fs.readFile(path.join(outside, 'sentinel'), 'utf8'), 'KEEP')
})
test('复制期间源内容修改或新增文件不产生成功回执', async () => {
  for (const mode of ['change', 'add']) {
    const f = await fixture(); let changed = false
    await assert.rejects(copyProfile(f.source, f.target, { checkpoint: async () => { if (changed) return; changed = true; await fs.writeFile(path.join(f.source, mode === 'change' ? 'Local State' : 'new.json'), 'EXTERNAL-CHANGE') } }), error => error.code === 'PROFILE_CHANGED' || /读取上限|大小/.test(error.message))
    assert.equal(changed, true)
  }
})
test('文件/总量/条目/深度预算及非法增额拒绝', async () => {
  const f = await fixture()
  for (const limits of [{ fileBytes: 1 }, { totalBytes: 1 }, { entries: 1 }, { depth: 1 }, { fileBytes: LIMITS.fileBytes + 1 }, { toString: 1 }]) {
    if (limits.depth) await fs.mkdir(path.join(f.source, 'personal/deeper'))
    await assert.rejects(copyProfile(f.source, f.target, { limits }), error => error.code === 'COPY_TOO_LARGE')
  }
})
test('复制中取消不返回complete，源不变且不清理别人的目标', async () => {
  const f = await fixture(), before = await scan(f.source); let live = true
  await assert.rejects(copyProfile(f.source, f.target, { assertCurrent: () => { if (!live) throw Object.assign(Error('Synthetic cancelled'), { code: 'CANCELLED' }) }, checkpoint: async () => { live = false } }), error => error.code === 'CANCELLED')
  assert.equal((await scan(f.source)).sourceFingerprint, before.sourceFingerprint); assert.ok((await fs.readdir(f.target)).length > 0)
})
