const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createGenerationRepository, GenerationError } = require('../electron/generation-store')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService } = require('../electron/learning')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function fixture(options) {
  await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-generation-'))
  const old = makeCorpus({ scale: 'small', seed: 101 })
  await fs.mkdir(path.join(root, 'learning'))
  await fs.writeFile(path.join(root, 'notes.json'), JSON.stringify(old.notes))
  await fs.writeFile(path.join(root, 'learning/learning.json'), JSON.stringify(old.learning))
  const repo = createGenerationRepository(root, options), expected = await repo.initializeLegacy()
  return { root, repo, expected, old }
}
const restorePair = (scale = 'small', seed = 202) => makeCorpus({ scale, seed })
async function legacyHashes(root) { return Promise.all(['notes.json', 'learning/learning.json'].map(async file => digest((await fs.readFile(path.join(root, file))).toString('base64')))) }
for (const [scale, seed] of [['empty', 101], ['small', 202], ['long', 202], ['target', 101], ['target', 202], ['target', 303]]) {
  test('单次切换两库且旧原件不变：' + scale + '/' + seed, async () => {
    const f = await fixture(), pair = restorePair(scale, seed), original = await legacyHashes(f.root)
    const stage = await f.repo.stage(pair), committed = await f.repo.commit(stage.token, { expected: f.expected })
    assert.equal(committed.committed, true); assert.equal(committed.status, 'committed')
    const active = await createGenerationRepository(f.root).readActive()
    assert.equal(active.epoch, stage.epoch); assert.deepEqual(active.notes, pair.notes); assert.deepEqual(active.learning.tasks, pair.learning.tasks)
    assert.deepEqual(await legacyHashes(f.root), original)
    assert.ok(committed.directorySync.every(result => typeof result.supported === 'boolean'))
    await assert.rejects(f.repo.commit(stage.token, { expected: f.expected }), error => error.code === 'INVALID_TOKEN')
  })
}
test('只有初始化可登记legacy，初始化幂等且不移动原件', async () => {
  const f = await fixture(), before = await legacyHashes(f.root), firstPointer = await fs.readFile(path.join(f.root, 'active.json'))
  const second = await f.repo.initializeLegacy()
  assert.equal(second.epoch, 'legacy'); assert.deepEqual(await fs.readFile(path.join(f.root, 'active.json')), firstPointer)
  assert.deepEqual(await legacyHashes(f.root), before)
  const blank = await fs.mkdtemp(path.join(artifacts, 'm1-generation-uninitialized-')), repo = createGenerationRepository(blank)
  await assert.rejects(repo.stage(restorePair('empty')), error => error.code === 'NOT_INITIALIZED')
  assert.equal((await repo.readActive()).pointerFingerprint, null)
})
test('普通两库保存后可重启，不拿初始ready摘要误报为损坏', async () => {
  const f = await fixture(), stage = await f.repo.stage(restorePair())
  await f.repo.commit(stage.token, { expected: f.expected })
  const active = await f.repo.readActive(), store = createLocalStore(active.directory)
  const service = createLearningService(path.join(active.directory, 'learning'), { store, secureStorage: {} })
  await store.request({ method: 'PUT', url: '/local/settings', data: { nickname: '正常修改' } })
  await service.savePreferences({ ...active.learning.preferences, direction: '正常修改方向' })
  const restarted = await createGenerationRepository(f.root).readActive()
  assert.equal(restarted.notes.settings.nickname, '正常修改'); assert.equal(restarted.learning.preferences.direction, '正常修改方向')
  assert.equal(restarted.epoch, stage.epoch)
})
test('旧指纹、低revision和一次性令牌的边界', async () => {
  const f = await fixture(), first = await f.repo.stage(restorePair()), other = await f.repo.stage(restorePair('empty'))
  await f.repo.commit(first.token, { expected: f.expected })
  await assert.rejects(f.repo.commit(other.token, { expected: f.expected }), error => error.code === 'CONFLICT')
  const active = await f.repo.readActive(), older = restorePair('small', 303); older.learning.revision = 0
  const low = await f.repo.stage(older), switched = await f.repo.commit(low.token, { expected: active })
  assert.equal(switched.status, 'committed'); assert.notEqual(switched.epoch, active.epoch)
  assert.equal((await f.repo.readActive()).learning.revision, 0)
})
test('同仓库同时提交明确BUSY，不以队列晚到再次覆盖', async () => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve }), reached = new Promise(resolve => { entered = resolve })
  const f = await fixture({ checkpoint: async point => { if (point === 'before-switch') { entered(); await gate } } })
  const a = await f.repo.stage(restorePair()), b = await f.repo.stage(restorePair('empty'))
  const first = f.repo.commit(a.token, { expected: f.expected }); await reached
  await assert.rejects(f.repo.commit(b.token, { expected: f.expected }), error => error.code === 'BUSY')
  release(); assert.equal((await first).status, 'committed')
  await assert.rejects(f.repo.commit(b.token, { expected: f.expected }), error => error.code === 'CONFLICT')
})
test('异步lease拒绝发生在切换前，不能当同步检查已完成', async () => {
  const f = await fixture(), stage = await f.repo.stage(restorePair()), original = await fs.readFile(path.join(f.root, 'active.json'))
  await assert.rejects(f.repo.commit(stage.token, { expected: f.expected, assertCurrent: async () => { await new Promise(resolve => setImmediate(resolve)); throw new GenerationError('LEASE_EXPIRED', '旧运行实例') } }), error => error.code === 'LEASE_EXPIRED')
  assert.deepEqual(await fs.readFile(path.join(f.root, 'active.json')), original)
})
for (const type of ['notes', 'learning', 'ready']) test('暂存后篡改不能切换：' + type, async () => {
  const f = await fixture(), stage = await f.repo.stage(restorePair()), folder = path.join(f.root, 'generations', stage.epoch)
  const file = path.join(folder, type === 'learning' ? 'learning/learning.json' : type + '.json')
  const data = JSON.parse(await fs.readFile(file))
  if (type === 'notes') data.settings.nickname = '被替换'
  if (type === 'learning') data.preferences.direction = '被替换'
  if (type === 'ready') data.preparedAt = '2026-10-18T00:00:00.000Z'
  await fs.writeFile(file, JSON.stringify(data))
  await assert.rejects(f.repo.commit(stage.token, { expected: f.expected }), error => error.code === 'STAGE_CHANGED')
  assert.equal((await f.repo.readActive()).epoch, 'legacy')
})
for (const type of ['pointer', 'ready', 'notes', 'learning']) test('活动数据损坏明确阻止，不回退legacy：' + type, async () => {
  const f = await fixture(), stage = await f.repo.stage(restorePair())
  await f.repo.commit(stage.token, { expected: f.expected })
  const folder = path.join(f.root, 'generations', stage.epoch)
  const file = type === 'pointer' ? path.join(f.root, 'active.json') : path.join(folder, type === 'learning' ? 'learning/learning.json' : type + '.json')
  await fs.writeFile(file, '{broken')
  await assert.rejects(createGenerationRepository(f.root).readActive(), error => error instanceof GenerationError)
  await assert.rejects(f.repo.initializeLegacy(), error => error instanceof GenerationError)
  assert.equal(await fs.readFile(file, 'utf8'), '{broken')
})
test('指针丢失而代次存在明确拒绝；孤立暂存不自动启用', async () => {
  const f = await fixture(), stage = await f.repo.stage(restorePair())
  assert.equal((await f.repo.readActive()).epoch, 'legacy')
  await fs.rename(path.join(f.root, 'active.json'), path.join(f.root, 'active.preserved.json'))
  await assert.rejects(f.repo.readActive(), error => error.code === 'MISSING_POINTER')
  await assert.rejects(f.repo.initializeLegacy(), error => error.code === 'MISSING_POINTER')
  assert.ok(stage.epoch)
})
for (const point of ['switched', 'verified']) test('提交后返回失败明确needs-reload：' + point, async () => {
  const f = await fixture({ checkpoint: current => { if (current === point) throw Error('Synthetic return failure') } })
  const stage = await f.repo.stage(restorePair()), result = await f.repo.commit(stage.token, { expected: f.expected })
  assert.equal(result.committed, true); assert.equal(result.status, 'needs-reload')
  assert.equal((await createGenerationRepository(f.root).readActive()).epoch, stage.epoch)
})
test('rename已完成却报错也不能假称未提交', async () => {
  let injected = false
  const io = { ...fs, rename: async (from, to) => { await fs.rename(from, to); if (!from.includes('active-init-')) { injected = true; throw Object.assign(Error('Synthetic post-syscall error'), { code: 'EIO' }) } } }
  const f = await fixture({ io }), stage = await f.repo.stage(restorePair()), result = await f.repo.commit(stage.token, { expected: f.expected })
  assert.equal(injected, true); assert.equal(result.status, 'needs-reload'); assert.equal(result.committed, true)
  assert.equal((await f.repo.readActive()).epoch, stage.epoch)
})
for (const [code, failures] of [['EPERM', 1], ['EPERM', 5], ['ENOSPC', 1]]) test('切换错误有界且保留原件：' + code + '/' + failures, async () => {
  let attempts = 0
  const io = { ...fs, rename: async (from, to) => {
    if (!from.includes('active-init-') && ++attempts <= failures) throw Object.assign(Error('Synthetic switch failure'), { code })
    await fs.rename(from, to)
  } }
  const f = await fixture({ io }), before = await legacyHashes(f.root), stage = await f.repo.stage(restorePair())
  if (code === 'EPERM' && failures === 1) assert.equal((await f.repo.commit(stage.token, { expected: f.expected })).status, 'committed')
  else { await assert.rejects(f.repo.commit(stage.token, { expected: f.expected }), error => error.code === 'SWITCH_FAILED'); assert.equal((await f.repo.readActive()).epoch, 'legacy') }
  assert.equal(attempts, failures === 5 ? 5 : code === 'EPERM' ? 2 : 1)
  assert.deepEqual(await legacyHashes(f.root), before)
})
test('备份候选必须先排除Key、模型、pending和活动请求；迁移显式区分', async () => {
  const f = await fixture()
  for (const mutate of [l => { l.config.model = 'not-enabled' }, l => { l.config.encryptedKey = 'SYNTHETIC' }, l => { l.pending = { question: { text: '方向', options: ['Web', '网络'] } } }, l => { l.runs = [{ id: 'run', stage: 'testing', status: 'running', time: '2026-10-17T00:00:00.000Z' }] }]) {
    const pair = restorePair(); mutate(pair.learning)
    await assert.rejects(f.repo.stage(pair), error => error.code === 'UNPREPARED_RESTORE')
  }
  const local = restorePair(); local.learning.config.encryptedKey = 'SYNTHETIC'; local.learning.config.model = 'local'
  const migration = await f.repo.stage(local, { kind: 'migration' })
  await f.repo.commit(migration.token, { expected: f.expected })
  assert.equal((await f.repo.readActive()).learning.config.encryptedKey, 'SYNTHETIC')
})
test('并行暂存数量受控，失败释放名额，丢弃令牌不删原件', async () => {
  const f = await fixture(), pair = restorePair('empty')
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => f.repo.stage(pair)))
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 4)
  assert.equal(results.filter(item => item.status === 'rejected' && item.reason.code === 'BUSY').length, 1)
  const token = results.find(item => item.status === 'fulfilled').value.token
  assert.equal(f.repo.discard(token), true)
  await assert.rejects(f.repo.commit(token, { expected: f.expected }), error => error.code === 'INVALID_TOKEN')
  assert.ok((await f.repo.stage(pair)).token)
})
test('最后异步guard重新检查lease，不提交已取消的恢复', async () => {
  let expired = false, checks = 0
  const f = await fixture({ checkpoint: point => { if (point === 'before-switch') expired = true } })
  const stage = await f.repo.stage(restorePair())
  await assert.rejects(f.repo.commit(stage.token, { expected: f.expected, assertCurrent: async () => { checks++; await new Promise(resolve => setImmediate(resolve)); if (expired) throw new GenerationError('LEASE_EXPIRED', '已取消') } }), error => error.code === 'LEASE_EXPIRED')
  assert.ok(checks >= 3); assert.equal((await f.repo.readActive()).epoch, 'legacy')
})
test('指针临时文件同步后篡改暂存，最后guard拒绝而不切换', async () => {
  let f
  f = await fixture({ checkpoint: async (point, { epoch }) => {
    if (point === 'pointer-synced') {
      const file = path.join(f.root, 'generations', epoch, 'notes.json'), changed = JSON.parse(await fs.readFile(file))
      changed.settings.nickname = '晚到篡改'; await fs.writeFile(file, JSON.stringify(changed))
    }
  } })
  const stage = await f.repo.stage(restorePair())
  await assert.rejects(f.repo.commit(stage.token, { expected: f.expected }), error => error.code === 'STAGE_CHANGED')
  assert.equal((await f.repo.readActive()).epoch, 'legacy')
})
test('最后guard拒绝同epoch但指针字节变化，不假装CAS已成功', async () => {
  let f
  f = await fixture({ checkpoint: async point => {
    if (point === 'before-switch') {
      const file = path.join(f.root, 'active.json'), bytes = await fs.readFile(file, 'utf8')
      await fs.writeFile(file, '\n' + bytes)
    }
  } })
  const stage = await f.repo.stage(restorePair())
  await assert.rejects(f.repo.commit(stage.token, { expected: f.expected }), error => error.code === 'CONFLICT')
  assert.equal((await f.repo.readActive()).epoch, 'legacy')
})
test('暂存写入部分内容后ENOSPC，原件/活动指针不变，残留不启用', async () => {
  let injected = false
  const io = { ...fs, open: async (file, flags) => {
    const handle = await fs.open(file, flags)
    if (flags !== 'wx' || !file.includes(path.sep + 'generations' + path.sep) || !file.endsWith(path.sep + 'notes.json')) return handle
    return { writeFile: async bytes => { injected = true; await handle.writeFile(bytes.subarray(0, Math.ceil(bytes.length / 2))); throw Object.assign(Error('Synthetic full disk'), { code: 'ENOSPC' }) }, sync: () => handle.sync(), close: () => handle.close() }
  } }
  const f = await fixture({ io }), original = await legacyHashes(f.root), pointer = await fs.readFile(path.join(f.root, 'active.json'))
  await assert.rejects(f.repo.stage(restorePair()), error => error.code === 'ENOSPC')
  assert.equal(injected, true); assert.deepEqual(await legacyHashes(f.root), original)
  assert.deepEqual(await fs.readFile(path.join(f.root, 'active.json')), pointer)
  assert.equal((await f.repo.readActive()).epoch, 'legacy')
  assert.equal((await fs.readdir(path.join(f.root, 'generations'))).length, 1)
})
test('活动ready/数据缺失不能初始化空库，也不悄悄回退', async () => {
  for (const name of ['ready.json', 'notes.json', 'learning/learning.json']) {
    const f = await fixture(), stage = await f.repo.stage(restorePair())
    await f.repo.commit(stage.token, { expected: f.expected })
    const file = path.join(f.root, 'generations', stage.epoch, name)
    await fs.rename(file, file + '.preserved')
    await assert.rejects(f.repo.readActive(), error => error.code === 'ACTIVE_UNREADABLE')
    await assert.rejects(f.repo.initializeLegacy(), error => error.code === 'ACTIVE_UNREADABLE')
    assert.ok(await fs.readFile(file + '.preserved'))
  }
})
