const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createDataCoordinator, SessionError } = require('../electron/data-coordinator')
const { createGenerationRepository } = require('../electron/generation-store')
const { LocalDataError } = require('../electron/local-store')
const { backupPersonal } = require('../electron/backup')
const { makeCorpus, digest, anchor } = require('./m1-fixtures.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
const now = () => new Date(anchor + 'T04:00:00.000Z')
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const manual = { title: '新实例人工任务', priority: 2, minutes: 30, date: null, startTime: null, deadline: null }
async function disk(directory) {
  const result = {}
  for (const file of ['notes.json', 'notes.previous.json', 'learning/learning.json', 'learning/learning.json.previous', 'learning/learning.json.v1-backup']) {
    try { result[file] = digest((await fs.readFile(path.join(directory, file))).toString('base64')) } catch (error) { if (error.code !== 'ENOENT') throw error; result[file] = null }
  }
  return result
}
async function setup({ scale = 'small', fetchImpl, storeOptions } = {}) {
  await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-coordinator-')), data = makeCorpus({ scale, seed: 101 })
  await fs.mkdir(path.join(root, 'learning'))
  await fs.writeFile(path.join(root, 'notes.json'), JSON.stringify(data.notes))
  await fs.writeFile(path.join(root, 'learning/learning.json'), JSON.stringify(data.learning))
  const repo = createGenerationRepository(root); await repo.initializeLegacy()
  const coordinator = await createDataCoordinator(root, { repository: repo, secureStorage: {}, storeOptions: { now, ...storeOptions }, learningOptions: { now, fetchImpl: fetchImpl || (() => { throw Error('No network allowed') }) } })
  let services
  await coordinator.perform(coordinator.session(), value => { services = value })
  return { root, repo, coordinator, services }
}
const notes = (c, stamp, method, url, data) => c.invoke(stamp, 'local', 'request', { method, url, data })
function response(value) { return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }], usage: { total_tokens: 1 } })) }
for (const scale of ['empty', 'small', 'target']) for (const outcome of ['commit', 'failure']) for (const late of ['success', 'error', 'invalid']) {
  test('真实服务迟到结果隔离：' + scale + '/' + outcome + '/' + late, { timeout: 15000 }, async () => {
    const entered = deferred(), remote = deferred()
    let calls = 0, input
    const f = await setup({ scale, fetchImpl: async (_, options) => { calls++; input = JSON.parse(JSON.parse(options.body).messages[1].content); entered.resolve(); return remote.promise } })
    const c = f.coordinator, oldStamp = c.session()
    await notes(c, oldStamp, 'POST', '/diary', { diaryDate: anchor, title: '隔离学习记录', content: '今天学习Vue半小时。我计划明天练习Vue。', summary: '' })
    await c.invoke(oldStamp, 'learning', 'saveConfig', { baseUrl: 'http://127.0.0.1:1/v1', model: 'synthetic', maxTokens: 1024, temperature: 0.2, timeoutMs: 15000 })
    const running = c.invoke(oldStamp, 'learning', 'analyze').then(value => ({ value }), error => ({ error }))
    await entered.promise
    const before = await disk(f.root)
    let newDirectory
    try {
      const maintenance = c.withMaintenance(oldStamp, async ({ active, repository, assertCurrent }) => {
        assert.equal(active.epoch, 'legacy'); assertCurrent()
        if (outcome === 'failure') throw new LocalDataError('合成维护失败')
        const stage = await repository.stage(makeCorpus({ scale, seed: 202 }))
        return repository.commit(stage.token, { expected: active, assertCurrent })
      })
      if (outcome === 'failure') await assert.rejects(maintenance, error => error.code === 'MAINTENANCE_FAILED' && error.committed === false && error.reloadRequired)
      else assert.equal((await maintenance).value.committed, true)
      // Maintenance finished without waiting for an intentionally unresolved fetch.
      assert.equal(c.status().phase, 'ready'); assert.equal(calls, 1)
      assert.notEqual(c.session().leaseId, oldStamp.leaseId)
      assert.equal(c.session().epoch === oldStamp.epoch, outcome === 'failure')
      assert.deepEqual(await disk(f.root), before, 'Maintenance must not rewrite old service files')
      const newStamp = c.session()
      await notes(c, newStamp, 'POST', '/diary', { diaryDate: anchor, title: '新实例已确认保存', content: '不得被旧结果覆盖。', summary: '' })
      await c.invoke(newStamp, 'learning', 'saveTask', manual)
      newDirectory = (await f.repo.readActive()).directory
      const newBeforeLate = await disk(newDirectory)
      const source = input.sources.find(row => row.kind === 'diary')
      if (late === 'error') remote.reject(Error('Synthetic late transport failure'))
      else if (late === 'invalid') remote.resolve(new Response('not-json'))
      else remote.resolve(response({ facts: [], observations: [], tasks: [{ title: '练习Vue', priority: 2, minutes: 30, deadline: null, sources: [{ kind: 'diary', id: source.id, quote: source.content }] }], directionQuestion: null }))
      const settled = await running
      assert.equal(settled.error?.code, 'STALE_SESSION')
      assert.deepEqual(await disk(newDirectory), newBeforeLate, 'Late success/error/finally must not overwrite current files or previous copies')
      if (outcome === 'commit') assert.deepEqual(await disk(f.root), before)
      assert.equal((await notes(c, newStamp, 'GET', '/diary/' + anchor)).title, '新实例已确认保存')
      assert.ok((await c.invoke(newStamp, 'learning', 'getState')).tasks.some(task => task.title === manual.title))
      await assert.rejects(f.services.store.request({ method: 'PUT', url: '/local/settings', data: { nickname: '旧实例' } }), error => error.code === 'STALE_SESSION')
      await assert.rejects(f.services.learning.savePreferences(makeCorpus({ scale: 'empty' }).learning.preferences), error => error.code === 'STALE_SESSION')
      await assert.rejects(c.invoke(oldStamp, 'local', 'info'), error => error.code === 'STALE_SESSION')
      assert.deepEqual(await disk(newDirectory), newBeforeLate)
    } finally {
      remote.resolve(response({ facts: [], observations: [], tasks: [], directionQuestion: null }))
      await running
    }
  })
}
test('旧独立/完整备份和导入副本不可写，新实例备份仍正常', async () => {
  const f = await setup(), c = f.coordinator, old = c.session()
  await c.withMaintenance(old, async () => null)
  const before = await disk(f.root)
  await assert.rejects(f.services.store.backup(), error => error.code === 'STALE_SESSION')
  await assert.rejects(f.services.learning.backup(), error => error.code === 'STALE_SESSION')
  await assert.rejects(backupPersonal(f.services.store, f.services.learning), error => error.code === 'STALE_SESSION')
  await assert.rejects(f.services.store.importLearningTask({ id: 'old-import', title: '旧副本', priority: 2, manualTask: true, sources: [], fields: {}, completed: false }), error => error.code === 'STALE_SESSION')
  assert.deepEqual(await disk(f.root), before)
  assert.equal(await fs.access(path.join(f.root, 'backups')).then(() => true, () => false), false)
  const good = await c.perform(c.session(), ({ store, learning }) => backupPersonal(store, learning))
  assert.equal(JSON.parse(await fs.readFile(good.manifestPath)).complete, true)
})
test('等待日记快照的学习短队列能排空，不反向持锁死锁', { timeout: 10000 }, async () => {
  const entered = deferred(), gate = deferred(); let hold = false
  const io = { ...fs, readFile: async (...args) => { if (hold && args[0].endsWith('notes.json')) { entered.resolve(); await gate.promise } return fs.readFile(...args) } }
  const f = await setup({ storeOptions: { io } }), c = f.coordinator, stamp = c.session()
  hold = true
  const read = notes(c, stamp, 'GET', '/diary/list').then(value => ({ value }), error => ({ error }))
  await entered.promise
  const schedule = c.invoke(stamp, 'learning', 'schedule').then(value => ({ value }), error => ({ error }))
  const maintenance = c.withMaintenance(stamp, async () => 'drained')
  gate.resolve(); hold = false
  assert.equal((await read).error?.code, 'STALE_SESSION'); assert.equal((await schedule).error?.code, 'STALE_SESSION')
  assert.equal((await maintenance).value, 'drained'); assert.equal(c.status().phase, 'ready')
})
test('短读取返回前检查lease，维护等待短调用完成而非回显旧值', async () => {
  const f = await setup(), c = f.coordinator, old = c.session(), gate = deferred()
  const read = c.perform(old, () => gate.promise).then(value => ({ value }), error => ({ error }))
  let called = false
  const maintenance = c.withMaintenance(old, async () => { called = true })
  await new Promise(resolve => setImmediate(resolve)); assert.equal(called, false)
  gate.resolve('old data')
  assert.equal((await read).error.code, 'STALE_SESSION'); await maintenance
  assert.equal(called, true)
})
test('维护重复点击与非公开服务方法拒绝，维护结束旧guard永久失效', async () => {
  const f = await setup(), c = f.coordinator, old = c.session(), gate = deferred(), reached = deferred()
  const maintenance = c.withMaintenance(old, async () => { reached.resolve(); await gate.promise })
  await reached.promise
  await assert.rejects(c.withMaintenance(old, async () => null), error => error.code === 'MAINTENANCE_BUSY')
  await assert.rejects(c.invoke(old, 'local', 'request', { method: 'GET', url: '/diary/list' }), error => ['STALE_SESSION', 'MAINTENANCE_BUSY'].includes(error.code))
  gate.resolve(); await maintenance
  await assert.rejects(c.invoke(c.session(), 'learning', 'drain'), error => error.code === 'INVALID_OPERATION')
  await assert.rejects(c.invoke(c.session(), 'local', 'backup'), error => error.code === 'INVALID_OPERATION')
  assert.throws(() => f.services.store.assertWritable(), error => error.code === 'STALE_SESSION')
})
test('维护action异常但指针已切换，返回已提交需重载', async () => {
  const f = await setup(), c = f.coordinator
  const result = await c.withMaintenance(c.session(), async ({ active, repository, assertCurrent }) => {
    const stage = await repository.stage(makeCorpus({ scale: 'empty', seed: 202 }))
    await repository.commit(stage.token, { expected: active, assertCurrent })
    throw Error('Synthetic post-commit worker error')
  })
  assert.equal(result.changedEpoch, true); assert.equal(result.value.committed, true)
  assert.equal(result.value.status, 'needs-reload'); assert.equal(c.status().phase, 'ready')
})
test('真实坏指针进入恢复态，不创建新指针或清空业务资料', async () => {
  const f = await setup(), before = await disk(f.root), pointer = path.join(f.root, 'active.json')
  await fs.writeFile(pointer, '{bad-pointer')
  const c = await createDataCoordinator(f.root, { secureStorage: {} })
  assert.equal(c.status().phase, 'recovery')
  await assert.rejects(c.invoke(c.session(), 'local', 'request', { method: 'PUT', url: '/local/settings', data: { nickname: '不应写入' } }), error => error.code === 'STORAGE_UNAVAILABLE')
  let reached = false
  const result = await c.withMaintenance(c.session(), async () => { reached = true; return 'Independent recovery control can run' })
  assert.equal(reached, true); assert.equal(result.phase, 'recovery')
  assert.deepEqual(await disk(f.root), before); assert.equal(await fs.readFile(pointer, 'utf8'), '{bad-pointer')
})
for (const [file, mode] of [['notes.json', 'invalid'], ['learning/learning.json', 'invalid'], ['notes.json', 'missing'], ['learning/learning.json', 'missing']]) test('legacy启动成对校验：' + file + '/' + mode, async () => {
  const f = await setup(), name = path.join(f.root, file)
  if (mode === 'missing') {
    if (file === 'notes.json') await f.services.store.request({ method: 'PUT', url: '/local/settings', data: { nickname: '存在上一版' } })
    else await f.services.learning.savePreferences({ ...makeCorpus({ scale: 'small' }).learning.preferences, direction: '存在上一版' })
    await fs.rename(name, name + '.preserved')
  } else await fs.writeFile(name, '{broken-legacy')
  const before = await disk(f.root), c = await createDataCoordinator(f.root, { secureStorage: {} })
  assert.equal(c.status().phase, 'recovery')
  await assert.rejects(c.invoke(c.session(), 'learning', 'saveTask', manual), error => error.code === 'STORAGE_UNAVAILABLE')
  assert.deepEqual(await disk(f.root), before)
  if (mode === 'invalid') assert.equal(await fs.readFile(name, 'utf8'), '{broken-legacy')
  else assert.ok(await fs.readFile(name + '.preserved'))
})
