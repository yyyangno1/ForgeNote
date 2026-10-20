const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { createGenerationRepository } = require('../electron/generation-store')
const { createLocalStore } = require('../electron/local-store')
const { backupPersonal } = require('../electron/backup')
const { createLearningService } = require('../electron/learning')
const { loadBackupInput, validateBackupStates } = require('../electron/restore-input')
const { prepareRestoreCandidate } = require('../electron/restore-candidate')
const { createDataCoordinator } = require('../electron/data-coordinator')
const { createRestoreController } = require('../electron/restore-controller')
const { nodeSpawner } = require('./m1-restore-process-helper.cjs')
const { makeCorpus } = require('./m1-fixtures.cjs')
const { preserveRawLayout, verifyRawPreservation } = require('../electron/raw-preservation')
const mutations = require('../electron/todo-mutations')
const artifacts = path.resolve(__dirname, '../ui-artifacts'), now = () => new Date('2026-10-19T04:00:00.000Z')
const create = (operationId = 'create-1') => ({ content: '合成待办', dueDate: null, priority: 2, operationId })
const complete = (expectedRevision = 1, status = 1, operationId = 'complete-1') => ({ expectedRevision, status, operationId })
const send = (store, method, url, data) => store.request({ method, url, data })
async function setup(options = {}, scenario = {}) {
  await fs.mkdir(artifacts, { recursive: true })
  const holder = await fs.mkdtemp(path.join(artifacts, 'm1-todo-guarded-'))
  const root = scenario.layout ? path.join(holder, scenario.layout) : holder, initial = makeCorpus({ scale: scenario.scale || 'empty', seed: scenario.seed || 101 })
  await fs.mkdir(path.join(root, 'learning'), { recursive: true })
  await fs.writeFile(path.join(root, 'notes.json'), JSON.stringify(initial.notes))
  await fs.writeFile(path.join(root, 'learning/learning.json'), JSON.stringify(initial.learning))
  const open = () => createLocalStore(root, { now, ...options }), store = open()
  const bytes = () => fs.readFile(path.join(root, 'notes.json'))
  const row = async () => (await send(open(), 'GET', '/todo/list')).records[0]
  return { root, store, open, bytes, row, initial }
}
test('v1只读原样，首次守护创建升v2并保留完整v1副本', async () => {
  const f = await setup(), before = await f.bytes()
  await send(f.store, 'GET', '/todo/list')
  assert.deepEqual(await f.bytes(), before)
  const result = await send(f.store, 'POST', '/todo', create())
  assert.equal(result.id, 1); assert.equal(result.todoRevision, 1)
  assert.equal(JSON.parse(await f.bytes()).version, 2)
  assert.deepEqual(await fs.readFile(path.join(f.root, 'notes.v1-backup.json')), before)
  assert.equal((await f.row()).todoRevision, 1)
})
test('完成/重开发目标状态，重复与键乱序不改主文件或previous', async () => {
  const f = await setup()
  await send(f.store, 'POST', '/todo', create())
  const request = complete()
  await send(f.store, 'PUT', '/todo/1/complete', request)
  const before = await f.bytes(), previous = await fs.readFile(path.join(f.root, 'notes.previous.json'))
  await send(f.open(), 'PUT', '/todo/1/complete', Object.fromEntries(Object.entries(request).reverse()))
  assert.deepEqual(await f.bytes(), before)
  assert.deepEqual(await fs.readFile(path.join(f.root, 'notes.previous.json')), previous)
  assert.equal((await f.row()).status, 1); assert.equal((await f.row()).todoRevision, 2)
  await send(f.open(), 'PUT', '/todo/1/complete', complete(2, 0, 'reopen'))
  assert.equal((await f.row()).status, 0); assert.equal((await f.row()).todoRevision, 3)
})
test('创建/编辑/删除均长期幂等，删除后原创建重试不复活', async () => {
  const f = await setup()
  await send(f.store, 'POST', '/todo', create()); await send(f.open(), 'POST', '/todo', create())
  assert.equal((await f.store.snapshot()).todos.length, 1)
  const update = { ...create('edit'), expectedRevision: 1, content: '修改后合成待办' }
  await send(f.store, 'PUT', '/todo/1', update); await send(f.open(), 'PUT', '/todo/1', update)
  const deletion = { expectedRevision: 2, operationId: 'delete' }
  await send(f.store, 'DELETE', '/todo/1', deletion)
  const before = await f.bytes()
  await send(f.open(), 'DELETE', '/todo/1', deletion)
  await send(f.open(), 'POST', '/todo', create())
  assert.deepEqual(await f.bytes(), before)
  assert.equal((await f.store.snapshot()).todos.length, 0)
  assert.equal((await f.store.snapshot()).nextIds.todo, 2)
})
test('无目标旧完成接口和缺CAS/ID的旧编辑/删除拒绝', async () => {
  const f = await setup()
  await send(f.store, 'POST', '/todo', create())
  const before = await f.bytes()
  for (const [method, url, data] of [['PUT', '/todo/1/complete', undefined], ['PUT', '/todo/1', { content: '旧编辑', dueDate: null, priority: 2 }], ['DELETE', '/todo/1', undefined], ['POST', '/todo', { content: '无ID创建' }]]) {
    await assert.rejects(send(f.store, method, url, data))
    assert.deepEqual(await f.bytes(), before)
  }
})
test('旧v1待办revision=0，首次编辑后为1且不擅自确认旧日期', async () => {
  const f = await setup(), state = f.initial.notes
  state.todos.push({ id: 1, content: '旧独立副本', status: 0, priority: 2, dueDate: '2026-10-18', deadlineOrigin: 'legacy_import' }); state.nextIds.todo = 2
  await fs.writeFile(path.join(f.root, 'notes.json'), JSON.stringify(state))
  assert.equal((await f.row()).todoRevision, 0)
  await send(f.store, 'PUT', '/todo/1', { content: '只改名称', priority: 2, dueDate: '2026-10-18', expectedRevision: 0, operationId: 'edit-old' })
  assert.equal((await f.row()).todoRevision, 1)
  assert.equal((await f.row()).effectiveDeadline, null)
})
test('同ID异内容/跨类型/跨待办、旧编辑/删除与同目标旧CAS拒绝', async () => {
  const f = await setup()
  await send(f.store, 'POST', '/todo', create())
  await send(f.store, 'POST', '/todo', create('create-2'))
  await send(f.store, 'PUT', '/todo/1/complete', complete())
  const before = await f.bytes()
  for (const [method, url, data] of [
    ['POST', '/todo', { ...create(), content: '复用ID' }],
    ['PUT', '/todo/2/complete', complete()],
    ['DELETE', '/todo/1', { expectedRevision: 2, operationId: 'complete-1' }],
    ['PUT', '/todo/1/complete', complete(1, 1, 'stale-same-target')],
    ['PUT', '/todo/1', { ...create('stale-edit'), expectedRevision: 1 }],
    ['DELETE', '/todo/1', { expectedRevision: 1, operationId: 'stale-delete' }]
  ]) { await assert.rejects(send(f.store, method, url, data)); assert.deepEqual(await f.bytes(), before) }
})
test('两个页面并发旧CAS只提交一次；不是靠忙碌按钮保护', async () => {
  const f = await setup(); await send(f.store, 'POST', '/todo', create())
  const result = await Promise.allSettled([send(f.store, 'PUT', '/todo/1/complete', complete()), send(f.store, 'DELETE', '/todo/1', { expectedRevision: 1, operationId: 'other-page' })])
  assert.equal(result.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(result.filter(row => row.status === 'rejected').length, 1)
  assert.equal((await f.row()).status, 1)
})
for (const mode of ['before', 'after']) test(`真实替换${mode}异常，重试不重做业务`, async () => {
  let armed = false
  const f = await setup({ io: { ...fs, rename: async (from, to) => {
    if (!armed) return fs.rename(from, to)
    if (mode === 'after') await fs.rename(from, to)
    throw Object.assign(Error('Synthetic todo failure'), { code: 'EIO' })
  } } })
  await send(f.store, 'POST', '/todo', create())
  const before = await f.bytes(), request = complete()
  armed = true; await assert.rejects(send(f.store, 'PUT', '/todo/1/complete', request)); armed = false
  if (mode === 'before') assert.deepEqual(await f.bytes(), before)
  await send(f.open(), 'PUT', '/todo/1/complete', request)
  assert.equal((await f.row()).status, 1); assert.equal((await f.row()).todoRevision, 2)
  assert.equal((await f.store.snapshot()).todoOperations.length, 2)
})
test('严格拒绝未知字段/非法状态/版本/ID，不部分提交', async () => {
  const f = await setup(); await send(f.store, 'POST', '/todo', create())
  const before = await f.bytes()
  for (const data of [complete(1, '1'), complete(-1), complete(1, 2), { ...complete(), operationId: '' }, { ...complete(), extra: true }, { ...complete(), expectedRevision: NaN }]) {
    await assert.rejects(send(f.store, 'PUT', '/todo/1/complete', data)); assert.deepEqual(await f.bytes(), before)
  }
})
for (const suffix of ['notes.previous.json', 'notes.v1-backup.json']) test(`仅剩${suffix}拒绝空初始化`, async () => {
  const f = await setup(), before = await f.bytes()
  await fs.rename(path.join(f.root, 'notes.json'), path.join(f.root, 'notes.test-original.json'))
  await fs.writeFile(path.join(f.root, suffix), before)
  await assert.rejects(send(f.store, 'GET', '/todo/list'))
  await assert.rejects(send(f.store, 'POST', '/todo', create()))
  assert.deepEqual(await fs.readFile(path.join(f.root, suffix)), before)
})
test('原件副本冲突拒绝升级，保留两份字节', async () => {
  const f = await setup(), before = await f.bytes()
  await fs.writeFile(path.join(f.root, 'notes.v1-backup.json'), 'Conflicting test copy')
  await assert.rejects(send(f.store, 'POST', '/todo', create()))
  assert.deepEqual(await f.bytes(), before)
  assert.equal(await fs.readFile(path.join(f.root, 'notes.v1-backup.json'), 'utf8'), 'Conflicting test copy')
})
test('完整备份/真实后台恢复保留待办回执与CAS，旧epoch不能改新状态', { timeout: 20000 }, async t => {
  const f = await setup(); await send(f.store, 'POST', '/todo', create())
  await send(f.store, 'PUT', '/todo/1/complete', complete())
  const expected = await f.store.snapshot()
  const learning = createLearningService(path.join(f.root, 'learning'), { store: f.store, secureStorage: {}, now })
  const backup = await backupPersonal(f.store, learning, now), loaded = await loadBackupInput(backup.manifestPath)
  assert.equal(loaded.summary.notesVersion, 2)
  assert.deepEqual(prepareRestoreCandidate(loaded).notes.todoOperations, expected.todoOperations)
  const coordinator = await createDataCoordinator(f.root), controller = createRestoreController(f.root, coordinator, { spawn: nodeSpawner() })
  t.after(() => controller.dispose())
  const old = coordinator.session(), preview = await controller.preview(old, backup.manifestPath)
  assert.equal((await controller.confirm(old, preview.token)).committed, true)
  const current = coordinator.session()
  const after = await coordinator.invoke(current, 'local', 'request', { method: 'GET', url: '/todo/list' })
  assert.equal(after.records[0].status, 1); assert.equal(after.records[0].todoRevision, 2)
  await coordinator.invoke(current, 'local', 'request', { method: 'POST', url: '/todo', data: create() })
  await assert.rejects(coordinator.invoke(old, 'local', 'request', { method: 'PUT', url: '/todo/1/complete', data: complete(2, 0, 'old-epoch') }), error => error.code === 'STALE_SESSION')
  assert.equal((await coordinator.invoke(current, 'local', 'request', { method: 'GET', url: '/todo/list' })).total, 1)
})
test('损坏回执/重复ID/删除后复活/版本降级普通读和恢复都拒绝', async () => {
  const f = await setup(); await send(f.store, 'POST', '/todo', create())
  const good = await f.store.snapshot(), learning = makeCorpus({ scale: 'empty' }).learning
  for (const corrupt of [state => { state.version = 1 }, state => { state.todoOperations.push(state.todoOperations[0]) }, state => { state.todoOperations[0].requestHash = 'bad' }, state => { state.todos[0].todoRevision = 0 }, state => { state.todoOperations[0].kind = 'delete' }, state => { state.unexpected = 'unsupported' }]) {
    const state = JSON.parse(JSON.stringify(good)); corrupt(state)
    assert.throws(() => validateBackupStates(state, learning))
    await fs.writeFile(path.join(f.root, 'notes.json'), JSON.stringify(state))
    await assert.rejects(send(f.open(), 'GET', '/todo/list'))
  }
})
test('超过旧200条回执窗口后原创建仍幂等；这是合成历史非260次用户点击', async () => {
  const f = await setup(); let state = f.initial.notes
  state = mutations.apply(state, 'POST', '/todo', create(), now().toISOString()).state
  for (let i = 1; i <= 260; i++) state = mutations.apply(state, 'PUT', '/todo/1/complete', complete(i, i % 2, `history-${i}`), now().toISOString()).state
  await fs.writeFile(path.join(f.root, 'notes.json'), JSON.stringify(state))
  const before = await f.bytes()
  await send(f.store, 'POST', '/todo', create())
  assert.deepEqual(await f.bytes(), before)
  assert.equal((await f.store.snapshot()).todoOperations.length, 261)
})
test('100,000回执上限不裁剪历史，仍允许最早请求重试', () => {
  assert.equal(mutations.MAX_OPERATIONS, 100000)
  let state = makeCorpus({ scale: 'empty' }).notes
  state = mutations.apply(state, 'POST', '/todo', create(), now().toISOString()).state
  for (let i = 1; i < 100000; i++) state.todoOperations.push({ operationId: `cap-${i}`, requestHash: 'a'.repeat(64), kind: 'setStatus', todoId: 1, revision: 1 })
  const duplicate = mutations.apply(state, 'POST', '/todo', create(), now().toISOString())
  assert.equal(duplicate.duplicate, true); assert.equal(duplicate.state.todoOperations.length, 100000)
  assert.throws(() => mutations.apply(state, 'PUT', '/todo/1/complete', complete(), now().toISOString()), error => error.code === 'TODO_CAPACITY')
  assert.equal(state.todos[0].status, 0)
})
test('请求访问器/原型/符号键拒绝，未执行用户getter', () => {
  const accessor = complete()
  Object.defineProperty(accessor, 'status', { enumerable: true, get() { throw Error('Getter must not run') } })
  const inherited = Object.assign(Object.create({ hidden: 1 }), complete())
  const symbol = complete(); symbol[Symbol('hidden')] = true
  for (const data of [accessor, inherited, symbol]) assert.throws(() => mutations.normalize('PUT', '/todo/1/complete', data), mutations.TodoMutationError)
})
test('raw保留纳入notes v1副本；活动日记/打卡/配置仍正确写入', async () => {
  const f = await setup(), original = await f.bytes()
  await send(f.store, 'POST', '/todo', create())
  await send(f.store, 'POST', '/diary', { diaryDate: '2026-10-19', title: '合成日记', content: '待办升级不影响记录', summary: '' })
  await send(f.store, 'POST', '/checkin')
  await send(f.store, 'PUT', '/local/settings', { nickname: '合成昵称' })
  const receipt = await preserveRawLayout(f.root)
  await verifyRawPreservation(receipt)
  assert.deepEqual(await fs.readFile(path.join(receipt.folder, 'notes.v1-backup.json')), original)
  const state = await f.store.snapshot()
  assert.equal(state.settings.nickname, '合成昵称'); assert.equal(state.diaries.length, 1); assert.equal(state.checkins.length, 1)
})
test('回执与当前修订必须精确对应，不能暗增revision或跳过修订', () => {
  const good = mutations.apply(makeCorpus({ scale: 'empty' }).notes, 'POST', '/todo', create(), now().toISOString()).state
  const inflated = JSON.parse(JSON.stringify(good)); inflated.todos[0].todoRevision = 20
  assert.throws(() => mutations.validateMetadata(inflated))
  const gap = JSON.parse(JSON.stringify(good)); gap.todos[0].todoRevision = 3
  gap.todoOperations.push({ operationId: 'gap', requestHash: 'a'.repeat(64), kind: 'setStatus', todoId: 1, revision: 3 })
  assert.throws(() => mutations.validateMetadata(gap))
})
test('已成功删除重发不再改写派生清单文件及previous', async () => {
  const f = await setup(); await send(f.store, 'POST', '/todo', create())
  const c = await createDataCoordinator(f.root), stamp = c.session(), request = { method: 'DELETE', url: '/todo/1', data: { expectedRevision: 1, operationId: 'delete-once' } }
  await c.invoke(stamp, 'local', 'request', request)
  const learningFile = path.join(f.root, 'learning/learning.json'), before = await fs.readFile(learningFile)
  const previous = await fs.readFile(learningFile + '.previous').catch(error => { if (error.code === 'ENOENT') return null; throw error })
  await c.invoke(stamp, 'local', 'request', request)
  assert.deepEqual(await fs.readFile(learningFile), before)
  assert.deepEqual(await fs.readFile(learningFile + '.previous').catch(error => { if (error.code === 'ENOENT') return null; throw error }), previous)
})
for (const [seed, layout] of [[101, '普通'], [202, '中文 空格'], [303, "特殊 & 单引号 ' 路径"]]) test(`多样本notes v2完整恢复与删除后重发：${seed}/${layout}`, { timeout: 20000 }, async t => {
  const f = await setup({}, { seed, layout, scale: 'small' }), baseline = await f.bytes(), id = f.initial.notes.nextIds.todo
  const request = create(`seed-${seed}-create`)
  await send(f.store, 'POST', '/todo', request)
  await send(f.store, 'PUT', `/todo/${id}/complete`, complete(1, 1, `seed-${seed}-complete`))
  await send(f.store, 'PUT', `/todo/${id}`, { content: `seed-${seed}-编辑`, dueDate: null, priority: 1, expectedRevision: 2, operationId: `seed-${seed}-edit` })
  await send(f.store, 'DELETE', `/todo/${id}`, { expectedRevision: 3, operationId: `seed-${seed}-delete` })
  const expected = await f.store.snapshot(), learning = createLearningService(path.join(f.root, 'learning'), { store: f.store, now, secureStorage: {} })
  const backup = await backupPersonal(f.store, learning, now), c = await createDataCoordinator(f.root)
  let workerPid
  const controller = createRestoreController(f.root, c, { spawn: nodeSpawner({ onSpawn: child => { workerPid = child.getPid() } }) }); t.after(() => controller.dispose())
  const old = c.session(), preview = await controller.preview(old, backup.manifestPath)
  assert.equal(preview.summary.notesVersion, 2)
  assert.equal((await controller.confirm(old, preview.token)).committed, true)
  const restarted = await createDataCoordinator(f.root), current = restarted.session()
  await restarted.invoke(current, 'local', 'request', { method: 'POST', url: '/todo', data: request })
  const active = await createGenerationRepository(f.root).readActive()
  assert.deepEqual(active.notes, expected)
  assert.equal(active.notes.todos.some(row => row.id === id), false)
  assert.equal(active.notes.todoOperations.length, 4)
  assert.deepEqual(await fs.readFile(path.join(f.root, 'notes.v1-backup.json')), baseline)
  assert.notEqual(workerPid, process.pid)
  await assert.rejects(restarted.invoke(old, 'local', 'request', { method: 'POST', url: '/todo', data: request }), error => error.code === 'STALE_SESSION')
  const notesPath = path.join(active.directory, 'notes.json'), sha = bytes => createHash('sha256').update(bytes).digest('hex')
  await fs.writeFile(path.join(f.root, 'todo-proof.json'), JSON.stringify({ protocol: 'todo-seeded-restore/1', root: f.root, seed, layout, workerPid, notesPath, notesHash: sha(await fs.readFile(notesPath)), baselineHash: sha(baseline), operations: 4, deletedId: id, todos: expected.todos.length, nextTodoId: expected.nextIds.todo }), { flag: 'wx' })
})
