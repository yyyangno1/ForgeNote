const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createGenerationRepository } = require('../electron/generation-store')
const { createDataCoordinator } = require('../electron/data-coordinator')
const { LocalDataError } = require('../electron/local-store')
const { makeCorpus, digest, anchor } = require('./m1-fixtures.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function fixture({ scale = 'small', seed = 101, pointer = 'bad', options = {} } = {}) {
  await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-recovery-')), pair = makeCorpus({ scale, seed })
  await fs.mkdir(path.join(root, 'learning')); await fs.writeFile(path.join(root, 'notes.json'), JSON.stringify(pair.notes)); await fs.writeFile(path.join(root, 'learning/learning.json'), JSON.stringify(pair.learning))
  if (pointer === 'bad') await fs.writeFile(path.join(root, 'active.json'), '{BAD-POINTER\u0000')
  return { root, repo: createGenerationRepository(root, options), pair }
}
const alive = () => {}
const raw = async root => Promise.all(['notes.json', 'learning/learning.json', 'active.json'].map(async file => fs.readFile(path.join(root, file)).then(bytes => digest(bytes.toString('base64')), error => { if (error.code === 'ENOENT') return null; throw error })))
for (const [scale, seed] of [['empty', 101], ['small', 101], ['long', 101], ['target', 101], ['target', 202], ['target', 303]]) test('坏指针受控恢复，原字节和独立副本均保留：' + scale + '/' + seed, { timeout: 20000 }, async () => {
  const f = await fixture({ scale, seed }), before = await raw(f.root)
  await assert.rejects(f.repo.readActive()); await assert.rejects(f.repo.initializeLegacy())
  await assert.rejects(f.repo.stage(makeCorpus({ scale, seed: 404 })))
  const permit = await f.repo.preserveForRestore({ assertCurrent: alive })
  const stage = await f.repo.stageRecovery(makeCorpus({ scale, seed: 404 }), permit.token)
  await assert.rejects(f.repo.stageRecovery(f.pair, permit.token), error => error.code === 'INVALID_PRESERVATION')
  const result = await f.repo.commit(stage.token)
  assert.equal(result.status, 'committed'); assert.equal(result.committed, true)
  const active = await createGenerationRepository(f.root).readActive()
  assert.equal(active.epoch, stage.epoch); assert.equal(digest(active.notes), digest(makeCorpus({ scale, seed: 404 }).notes))
  assert.deepEqual((await raw(f.root)).slice(0, 2), before.slice(0, 2))
  assert.deepEqual(await raw(permit.folder), before)
  assert.equal(await fs.readFile(path.join(permit.folder, 'active.json'), 'utf8'), '{BAD-POINTER\u0000')
})
test('缺指针且存在多代次/孤立暂存仍可恢复，不猜旧版本不删除它们', async () => {
  const f = await fixture({ pointer: 'missing' }), ids = [randomUUID(), randomUUID()]
  for (const id of ids) { await fs.mkdir(path.join(f.root, 'generations', id), { recursive: true }); await fs.writeFile(path.join(f.root, 'generations', id, 'notes.json'), 'UNPARSEABLE-' + id) }
  await assert.rejects(f.repo.readActive(), error => error.code === 'MISSING_POINTER')
  const permit = await f.repo.preserveForRestore({ assertCurrent: alive }), stage = await f.repo.stageRecovery(makeCorpus({ scale: 'empty' }), permit.token)
  assert.equal((await f.repo.commit(stage.token)).status, 'committed')
  for (const id of ids) {
    assert.equal(await fs.readFile(path.join(f.root, 'generations', id, 'notes.json'), 'utf8'), 'UNPARSEABLE-' + id)
    assert.equal(await fs.readFile(path.join(permit.folder, 'generations', id, 'notes.json'), 'utf8'), 'UNPARSEABLE-' + id)
  }
})
test('保留许可不可伪造、不可跨仓库，普通force参数不能跳过坏指针', async () => {
  const a = await fixture(), b = await fixture(), pair = makeCorpus({ scale: 'empty' })
  await assert.rejects(a.repo.stageRecovery(pair, randomUUID()), error => error.code === 'INVALID_PRESERVATION')
  await assert.rejects(a.repo.stage(pair, { kind: 'restore', force: true }))
  const permit = await a.repo.preserveForRestore({ assertCurrent: alive })
  await assert.rejects(b.repo.stageRecovery(pair, permit.token), error => error.code === 'INVALID_PRESERVATION')
  const stage = await a.repo.stageRecovery(pair, permit.token); assert.equal((await a.repo.commit(stage.token)).committed, true)
})
for (const afterStage of [false, true]) test('许可过期不覆盖坏指针：afterStage=' + afterStage, async () => {
  let time = 1000
  const f = await fixture({ options: { clock: () => time } }), before = await raw(f.root), pair = makeCorpus({ scale: 'empty' })
  const permit = await f.repo.preserveForRestore({ assertCurrent: alive })
  const stage = afterStage ? await f.repo.stageRecovery(pair, permit.token) : null
  time += 300001
  await assert.rejects(afterStage ? f.repo.commit(stage.token) : f.repo.stageRecovery(pair, permit.token), error => ['INVALID_PRESERVATION', 'INVALID_PRESERVATION'].includes(error.code))
  assert.deepEqual(await raw(f.root), before)
})
for (const mode of ['source', 'manifest', 'copy']) test('保留后变化不能提交：' + mode, async () => {
  const f = await fixture(), permit = await f.repo.preserveForRestore({ assertCurrent: alive })
  const file = mode === 'source' ? path.join(f.root, 'notes.json') : path.join(permit.folder, mode === 'manifest' ? 'raw-manifest.json' : 'notes.json')
  await fs.appendFile(file, 'CHANGED')
  await assert.rejects(f.repo.stageRecovery(makeCorpus({ scale: 'empty' }), permit.token), error => ['RAW_CHANGED', 'PRESERVATION_CHANGED'].includes(error.code))
  assert.equal(await fs.readFile(path.join(f.root, 'active.json'), 'utf8'), '{BAD-POINTER\u0000')
})
test('暂存后的外来代次不能被当作自己的新目录排除', async () => {
  const f = await fixture(), permit = await f.repo.preserveForRestore({ assertCurrent: alive }), stage = await f.repo.stageRecovery(makeCorpus({ scale: 'empty' }), permit.token)
  await fs.mkdir(path.join(f.root, 'generations', randomUUID()))
  await assert.rejects(f.repo.commit(stage.token), error => error.code === 'RAW_CHANGED')
  assert.equal(await fs.readFile(path.join(f.root, 'active.json'), 'utf8'), '{BAD-POINTER\u0000')
})
test('原维护guard失效后，调用方传入新noop也不能继续提交', async () => {
  let live = true
  const f = await fixture(), before = await raw(f.root), permit = await f.repo.preserveForRestore({ assertCurrent: () => { if (!live) throw new LocalDataError('Original maintenance revoked') } })
  const stage = await f.repo.stageRecovery(makeCorpus({ scale: 'empty' }), permit.token); live = false
  await assert.rejects(f.repo.commit(stage.token, { assertCurrent: alive }), /revoked/)
  assert.deepEqual(await raw(f.root), before)
})
test('真实协调器从两库坏原件恢复到可读新代次，不先读取坏业务快照', async () => {
  const f = await fixture(); await fs.writeFile(path.join(f.root, 'notes.json'), '{BAD-NOTES'); await fs.writeFile(path.join(f.root, 'learning/learning.json'), '{BAD-LEARNING')
  const c = await createDataCoordinator(f.root, { secureStorage: {}, repository: f.repo }), old = c.session(), before = await raw(f.root)
  assert.equal(c.status().phase, 'recovery')
  const result = await c.withMaintenance(old, async ({ repository, assertCurrent }) => {
    const permit = await repository.preserveForRestore({ assertCurrent })
    const stage = await repository.stageRecovery(makeCorpus({ scale: 'small', seed: 404 }), permit.token)
    return repository.commit(stage.token, { assertCurrent })
  })
  assert.equal(result.value.status, 'committed'); assert.equal(c.status().phase, 'ready')
  assert.equal((await c.invoke(c.session(), 'local', 'request', { method: 'GET', url: '/diary/' + anchor })).title, '合成日记 31')
  assert.deepEqual((await raw(f.root)).slice(0, 2), before.slice(0, 2))
  await assert.rejects(c.invoke(old, 'local', 'info'), error => error.code === 'STALE_SESSION')
})
test('全新空目录无需先创建legacy指针也能凭保留许可恢复', async () => {
  await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-recovery-new-')), repo = createGenerationRepository(root)
  const permit = await repo.preserveForRestore({ assertCurrent: alive })
  assert.equal(permit.summary.files, 0); assert.equal(permit.summary.missing, 9)
  const rawManifest = JSON.parse(await fs.readFile(path.join(permit.folder, 'raw-manifest.json')))
  assert.deepEqual(rawManifest.layout.files.find(file => file.path === 'restore-running.json'), { path: 'restore-running.json', exists: false })
  assert.deepEqual(rawManifest.layout.files.find(file => file.path === 'learning/learning.json.v2-backup'), { path: 'learning/learning.json.v2-backup', exists: false })
  assert.deepEqual(rawManifest.layout.files.find(file => file.path === 'notes.v1-backup.json'), { path: 'notes.v1-backup.json', exists: false })
  const stage = await repo.stageRecovery(makeCorpus({ scale: 'small' }), permit.token)
  assert.equal((await repo.commit(stage.token)).status, 'committed')
  assert.equal((await repo.readActive()).notes.diaries.length, 31)
})
for (const [code, failures] of [['EPERM', 1], ['EPERM', 5], ['EIO', 1]]) test('recovery切换失败有界、原件与副本不动：' + code + '/' + failures, async () => {
  let attempts = 0
  const io = { ...fs, rename: async (from, to) => { if (++attempts <= failures) throw Object.assign(Error('Synthetic rename failure'), { code }); return fs.rename(from, to) } }
  const f = await fixture({ options: { io } }), before = await raw(f.root), permit = await f.repo.preserveForRestore({ assertCurrent: alive }), stage = await f.repo.stageRecovery(makeCorpus({ scale: 'empty' }), permit.token)
  if (code === 'EPERM' && failures === 1) assert.equal((await f.repo.commit(stage.token)).committed, true)
  else { await assert.rejects(f.repo.commit(stage.token), error => error.code === 'SWITCH_FAILED'); assert.deepEqual(await raw(f.root), before) }
  assert.equal(attempts, failures === 5 ? 5 : code === 'EPERM' ? 2 : 1)
  assert.deepEqual(await raw(permit.folder), before)
})
test('recovery rename已完成却报错仍返回已提交需重载', async () => {
  const io = { ...fs, rename: async (from, to) => { await fs.rename(from, to); throw Object.assign(Error('Synthetic post-syscall EIO'), { code: 'EIO' }) } }
  const f = await fixture({ options: { io } }), before = await raw(f.root), permit = await f.repo.preserveForRestore({ assertCurrent: alive }), stage = await f.repo.stageRecovery(makeCorpus({ scale: 'empty' }), permit.token)
  const result = await f.repo.commit(stage.token)
  assert.equal(result.committed, true); assert.equal(result.status, 'needs-reload')
  assert.equal((await f.repo.readActive()).epoch, stage.epoch); assert.deepEqual(await raw(permit.folder), before)
})
test('最终切换前原始字节变化再次拒绝，不只检查保留时的一次摘要', async () => {
  let f
  f = await fixture({ options: { checkpoint: async point => { if (point === 'before-switch') await fs.appendFile(path.join(f.root, 'notes.json'), 'LATE-EXTERNAL-CHANGE') } } })
  const permit = await f.repo.preserveForRestore({ assertCurrent: alive }), stage = await f.repo.stageRecovery(makeCorpus({ scale: 'empty' }), permit.token)
  await assert.rejects(f.repo.commit(stage.token), error => error.code === 'RAW_CHANGED')
  assert.equal(await fs.readFile(path.join(f.root, 'active.json'), 'utf8'), '{BAD-POINTER\u0000')
})
test('rename退避中维护撤销，不再开始下一次提交尝试', async () => {
  let live = true, attempts = 0
  const io = { ...fs, rename: async () => { attempts++; live = false; throw Object.assign(Error('Synthetic busy'), { code: 'EPERM' }) } }
  const f = await fixture({ options: { io } }), before = await raw(f.root)
  const permit = await f.repo.preserveForRestore({ assertCurrent: () => { if (!live) throw new LocalDataError('Original maintenance cancelled') } }), stage = await f.repo.stageRecovery(makeCorpus({ scale: 'empty' }), permit.token)
  await assert.rejects(f.repo.commit(stage.token), /cancelled/)
  assert.equal(attempts, 1); assert.deepEqual(await raw(f.root), before); assert.deepEqual(await raw(permit.folder), before)
})
