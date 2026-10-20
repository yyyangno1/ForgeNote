const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService, normalizeLearningState } = require('../electron/learning')
const { validateBackupStates, loadBackupInput } = require('../electron/restore-input')
const { prepareRestoreCandidate } = require('../electron/restore-candidate')
const { createDataCoordinator } = require('../electron/data-coordinator')
const { createGenerationRepository } = require('../electron/generation-store')
const { createRestoreController } = require('../electron/restore-controller')
const { nodeSpawner } = require('./m1-restore-process-helper.cjs')
const { preserveRawLayout, verifyRawPreservation } = require('../electron/raw-preservation')
const { backupPersonal } = require('../electron/backup')
const { makeCorpus } = require('./m1-fixtures.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
const instant = '2026-10-19T04:00:00.000Z', now = () => new Date(instant)
const manual = { title: '合成反馈任务', minutes: 30, priority: 2, date: null, deadline: null, startTime: null }
let operation = 0
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const value = (task, kind, extra = {}) => ({ taskId: task.id, operationId: `storage-${++operation}`, expectedTaskRevision: task.taskRevision, kind, happenedAt: instant, ...extra })
const current = state => state.tasks[0]
async function setup(options = {}, scenario = {}) {
  await fs.mkdir(artifacts, { recursive: true })
  const holder = await fs.mkdtemp(path.join(artifacts, 'm1-feedback-storage-'))
  const root = scenario.layout ? path.join(holder, scenario.layout) : holder, pair = makeCorpus({ scale: 'empty', seed: scenario.seed || 101 })
  await fs.mkdir(path.join(root, 'learning'), { recursive: true })
  await fs.writeFile(path.join(root, 'notes.json'), JSON.stringify(pair.notes))
  await fs.writeFile(path.join(root, 'learning/learning.json'), JSON.stringify(pair.learning))
  const store = createLocalStore(root, { now })
  const open = () => createLearningService(path.join(root, 'learning'), { store, now, secureStorage: {}, fetchImpl: () => { throw Error('External API forbidden') }, ...options })
  const service = open(), state = await service.saveTask(manual)
  const bytes = () => fs.readFile(path.join(root, 'learning/learning.json'))
  const raw = async () => JSON.parse(await bytes())
  return { root, pair, store, service, open, bytes, raw, task: current(state) }
}

test('首次明确反馈升v3、完整保留v2字节，重开服务读回实际值和事件', async () => {
  const f = await setup(), before = await f.bytes()
  assert.equal((await f.raw()).version, 2)
  let state = await f.service.recordFeedback(value(f.task, 'complete', { actualMinutes: 0 }))
  assert.equal(state.version, 3)
  assert.equal(current(state).completed, true)
  assert.equal(current(state).executionResult.actualMinutes, 0)
  assert.equal(current(state).executionResult.statusAt, instant)
  assert.equal(current(state).minutes, 30)
  assert.deepEqual(await fs.readFile(path.join(f.root, 'learning/learning.json.v2-backup')), before)
  assert.deepEqual(await fs.readFile(path.join(f.root, 'learning/learning.json.previous')), before)
  state = await f.open().getState()
  assert.equal(current(state).execution.events.length, 1)
  assert.equal(current(state).executionStatus, 'completed')
  assert.equal(current(state).taskRevision, f.task.taskRevision + 1)
  assert.equal((await f.raw()).tasks[0].executionResult, undefined, '视图结果不重复写入文件')
})
test('只读旧v1/v2不改盘；旧完成补记实际值仍不知道完成时间', async () => {
  for (const version of [1, 2]) {
    const f = await setup(), raw = await f.raw()
    raw.version = version; raw.tasks[0].completed = true
    if (version === 1) { delete raw.revision; delete raw.tasks[0].fields; delete raw.tasks[0].userFields; delete raw.tasks[0].actionVerified }
    await fs.writeFile(path.join(f.root, 'learning/learning.json'), JSON.stringify(raw))
    const before = await f.bytes(), task = current(await f.open().getState())
    assert.deepEqual(await f.bytes(), before)
    assert.equal(task.executionResult.status, 'completed')
    assert.equal(task.executionResult.statusAt, null)
    assert.equal(task.executionResult.actualMinutes, null)
    const state = await f.open().recordFeedback(value(task, 'report', { actualMinutes: 15 }))
    assert.equal(current(state).executionResult.statusAt, null)
    assert.equal(current(state).executionResult.actualMinutes, 15)
    assert.deepEqual(await fs.readFile(path.join(f.root, `learning/learning.json.v${version}-backup`)), before)
  }
})
test('新反馈与旧toggle重发：文件/previous/任务与全局revision都不变', async () => {
  for (const legacy of [false, true]) {
    const f = await setup()
    const request = legacy ? { id: f.task.id, taskRevision: f.task.taskRevision, completed: true, operationId: 'legacy-once' } : value(f.task, 'complete', { actualMinutes: 20 })
    const method = legacy ? 'toggleTask' : 'recordFeedback'
    const first = await f.service[method](request), bytes = await f.bytes(), previous = await fs.readFile(path.join(f.root, 'learning/learning.json.previous'))
    const reordered = Object.fromEntries(Object.entries(request).reverse())
    const repeat = await f.open()[method](reordered)
    assert.equal(repeat.revision, first.revision)
    assert.equal(current(repeat).taskRevision, current(first).taskRevision)
    assert.equal(current(repeat).execution.events.length, 1)
    assert.deepEqual(await f.bytes(), bytes)
    assert.deepEqual(await fs.readFile(path.join(f.root, 'learning/learning.json.previous')), previous)
  }
})
test('无操作ID的旧toggle兼容生成稳定ID，不能留下无事件完成旁路', async () => {
  const f = await setup(), request = { id: f.task.id, taskRevision: f.task.taskRevision, completed: true }
  await f.service.toggleTask(request); await f.open().toggleTask(request)
  const task = current(await f.open().getState())
  assert.equal(task.execution.events.length, 1)
  assert.equal(task.executionResult.status, 'completed')
  assert.equal(task.executionResult.actualMinutes, null)
})
test('新反馈缺ID、同ID异内容、跨任务复用和过期CAS拒绝且主文件不改', async () => {
  const f = await setup(), first = value(f.task, 'report', { actualMinutes: 10 })
  let state = await f.service.recordFeedback(first), before = await f.bytes()
  for (const request of [{ ...first, actualMinutes: 11 }, value(f.task, 'complete'), value(current(state), 'complete', { operationId: undefined })]) {
    await assert.rejects(f.service.recordFeedback(request))
    assert.deepEqual(await f.bytes(), before)
  }
  state = await f.service.saveTask({ ...manual, title: '另一任务' })
  const other = state.tasks.find(row => row.id !== f.task.id)
  before = await f.bytes()
  await assert.rejects(f.service.recordFeedback(value(other, 'complete', { operationId: first.operationId })))
  assert.deepEqual(await f.bytes(), before)
})
test('取消、补记、重开、清空、再次完成、纠正的实际存储闭环', async () => {
  const f = await setup()
  let state = await f.service.recordFeedback(value(f.task, 'cancel', { actualMinutes: 12, reason: '暂不继续' }))
  assert.equal(current(state).completed, false)
  assert.equal(current(state).executionResult.status, 'cancelled')
  state = await f.open().recordFeedback(value(current(state), 'report', { actualMinutes: 18 }))
  state = await f.open().recordFeedback(value(current(state), 'reopen'))
  assert.equal(current(state).executionResult.actualMinutes, 18)
  assert.equal(current(state).closedReason, undefined)
  state = await f.open().recordFeedback(value(current(state), 'report', { actualMinutes: null }))
  state = await f.open().recordFeedback(value(current(state), 'complete', { actualMinutes: 0 }))
  const completeId = current(state).execution.events.at(-1).operationId
  state = await f.open().recordFeedback(value(current(state), 'correct', { targetEventId: completeId, replacement: { happenedAt: null, actualMinutes: 8, reason: '补正' } }))
  assert.equal(current(state).executionResult.status, 'completed')
  assert.equal(current(state).executionResult.statusAt, null)
  assert.equal(current(state).executionResult.actualMinutes, 8)
  assert.equal(current(state).execution.events.length, 6)
  assert.equal(current(await f.open().getState()).executionResult.actualMinutes, 8)
})
test('改期清除旧时刻、保留截止；纠正不夺回后来人工日期', async () => {
  const f = await setup()
  let state = await f.service.saveTask({ ...manual, id: f.task.id, expectedTaskRevision: f.task.taskRevision, date: '2026-10-20', startTime: '19:00', deadline: '2026-10-21' })
  state = await f.service.recordFeedback(value(current(state), 'postpone', { plannedDate: '2026-10-23' }))
  let task = current(state), postponeId = task.execution.events[0].operationId
  assert.equal(task.date, '2026-10-23'); assert.equal(task.startTime, null); assert.equal(task.endTime, null)
  assert.equal(task.deadline, '2026-10-21'); assert.equal(task.executionScheduleId, postponeId)
  assert.ok(state.warnings.some(note => /晚于/.test(note)))
  state = await f.service.recordFeedback(value(task, 'correct', { targetEventId: postponeId, replacement: { happenedAt: instant, plannedDate: '2026-10-24' } }))
  assert.equal(current(state).date, '2026-10-24')
  state = await f.service.saveTask({ ...manual, id: task.id, expectedTaskRevision: current(state).taskRevision, date: '2026-10-25', deadline: '2026-10-21', changedFields: ['date'] })
  assert.equal(current(state).executionScheduleId, null)
  state = await f.service.recordFeedback(value(current(state), 'correct', { targetEventId: postponeId, replacement: { happenedAt: instant, plannedDate: '2026-10-26' } }))
  assert.equal(current(state).date, '2026-10-25')
  assert.equal(current(state).executionResult.schedule.date, '2026-10-26')
})
test('取消不排程/导入，独立待办副本不改，删除同时移除反馈正文', async () => {
  const f = await setup()
  await f.service.importTask({ id: f.task.id })
  const todosBefore = (await f.store.snapshot()).todos
  let state = await f.service.recordFeedback(value(f.task, 'cancel', { reason: '仅存在于此账本的合成理由' }))
  state = await f.service.schedule()
  assert.equal(current(state).date, null)
  await assert.rejects(f.service.importTask({ id: f.task.id }), /取消/)
  assert.deepEqual((await f.store.snapshot()).todos, todosBefore)
  await f.service.deleteTask({ id: f.task.id, expectedTaskRevision: current(state).taskRevision, operationId: 'delete-feedback' })
  assert.equal((await f.bytes()).toString().includes('仅存在于此账本的合成理由'), false)
  assert.deepEqual((await f.store.snapshot()).todos, todosBefore)
})
for (const corruption of ['mirror', 'binding', 'hash', 'version', 'protection', 'schedule']) test(`普通读与恢复共同拒绝坏反馈：${corruption}`, async () => {
  const f = await setup()
  await f.service.recordFeedback(value(f.task, 'postpone', { plannedDate: '2026-10-21' }))
  const raw = await f.raw(), task = raw.tasks[0]
  if (corruption === 'mirror') task.completed = true
  if (corruption === 'binding') task.execution.taskId = 'wrong'
  if (corruption === 'hash') task.execution.events[0].actualMinutes = 50
  if (corruption === 'version') raw.version = 2
  if (corruption === 'protection') task.userFields = task.userFields.filter(name => name !== 'completed')
  if (corruption === 'schedule') task.date = '2026-10-22'
  const before = JSON.stringify(raw)
  assert.throws(() => normalizeLearningState(raw))
  assert.throws(() => validateBackupStates(awaitNotes(f), raw))
  await fs.writeFile(path.join(f.root, 'learning/learning.json'), before)
  await assert.rejects(f.open().getState())
  assert.equal((await f.bytes()).toString(), before)
})
// Pair used in the synchronous corruption assertion contains only synthetic,
// already-validated empty notes; no asynchronous filesystem read is hidden here.
const awaitNotes = f => f.pair.notes

test('完整备份、候选转换、真实generation恢复与重启保留反馈，拒绝旧epoch', async () => {
  const f = await setup()
  let state = await f.service.recordFeedback(value(f.task, 'postpone', { plannedDate: '2026-10-21' }))
  state = await f.service.recordFeedback(value(current(state), 'cancel', { actualMinutes: 0 }))
  const original = (await f.raw()).tasks[0], backup = await backupPersonal(f.store, f.service, now)
  const loaded = await loadBackupInput(backup.manifestPath)
  assert.equal(loaded.summary.learningVersion, 3)
  assert.equal(loaded.summary.feedbackEvents, 2)
  const candidate = prepareRestoreCandidate(loaded)
  assert.equal(candidate.summary.feedbackEvents, 2)
  assert.equal(candidate.summary.cancelledTasks, 1)
  assert.deepEqual(candidate.learning.tasks[0].execution, original.execution)
  await createGenerationRepository(f.root).initializeLegacy()
  const coordinator = await createDataCoordinator(f.root, { learningOptions: { now }, storeOptions: { now }, secureStorage: {} })
  const old = coordinator.session(), staleRequest = value(current(state), 'reopen')
  await coordinator.withMaintenance(old, async ({ repository, active, assertCurrent }) => {
    const staged = await repository.stage(candidate)
    return repository.commit(staged.token, { expected: active, assertCurrent })
  })
  await assert.rejects(coordinator.invoke(old, 'learning', 'recordFeedback', staleRequest), error => error.code === 'STALE_SESSION')
  state = await coordinator.invoke(coordinator.session(), 'learning', 'getState')
  assert.equal(current(state).executionResult.status, 'cancelled')
  assert.equal(current(state).executionResult.actualMinutes, 0)
  assert.deepEqual(current(state).execution, original.execution)
  const restarted = await createDataCoordinator(f.root, { learningOptions: { now }, storeOptions: { now }, secureStorage: {} })
  assert.deepEqual(current(await restarted.invoke(restarted.session(), 'learning', 'getState')).execution, original.execution)
})
test('raw原件保留同时包含v2升级副本', async () => {
  const f = await setup()
  await f.service.recordFeedback(value(f.task, 'complete'))
  const receipt = await preserveRawLayout(f.root)
  await verifyRawPreservation(receipt)
  assert.deepEqual(await fs.readFile(path.join(receipt.folder, 'learning/learning.json.v2-backup')), await fs.readFile(path.join(f.root, 'learning/learning.json.v2-backup')))
})
for (const mode of ['before', 'after']) test(`实际rename${mode === 'before' ? '前失败' : '成功后报错'}，新服务读回整份并幂等重试`, async () => {
  let armed = false
  const f = await setup({ atomicIO: { rename: async (from, to) => {
    if (!armed) return fs.rename(from, to)
    if (mode === 'after') await fs.rename(from, to)
    throw Object.assign(Error('Synthetic file fault'), { code: 'EIO' })
  } } })
  const before = await f.bytes(), request = value(f.task, 'complete', { actualMinutes: 25 })
  armed = true
  await assert.rejects(f.service.recordFeedback(request))
  let state = await f.open().getState()
  assert.equal(current(state).executionResult.status, mode === 'before' ? 'pending' : 'completed')
  if (mode === 'before') assert.deepEqual(await f.bytes(), before)
  armed = false
  state = await f.open().recordFeedback(request)
  assert.equal(current(state).execution.events.length, 1)
  assert.equal(current(state).executionResult.actualMinutes, 25)
})
for (const mode of ['before', 'after']) test(`真实独立服务进程在提交${mode}退出，无回复重启重试只保留一个事件`, { timeout: 15000 }, async () => {
  const f = await setup(), request = value(f.task, 'cancel', { actualMinutes: 0 }), before = await f.bytes()
  const outcome = await new Promise(resolve => execFile(process.execPath, [path.join(__dirname, 'm1-feedback-crash-worker.cjs'), f.root, mode, JSON.stringify(request)], { windowsHide: true, timeout: 10000, maxBuffer: 65536 }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, signal: error?.signal ?? null, stdout, stderr })))
  assert.equal(outcome.code, 87, outcome.stderr)
  assert.equal(outcome.signal, null)
  const checkpoint = JSON.parse(await fs.readFile(path.join(f.root, 'crash-checkpoint.json'), 'utf8'))
  assert.equal(checkpoint.renamed, mode === 'after'); assert.notEqual(checkpoint.pid, process.pid)
  let state = await f.open().getState()
  if (mode === 'before') assert.deepEqual(await f.bytes(), before)
  assert.equal(current(state).executionResult.status, mode === 'before' ? 'pending' : 'cancelled')
  state = await f.open().recordFeedback(request)
  assert.equal(current(state).execution.events.length, 1)
  assert.equal(current(state).executionResult.actualMinutes, 0)
  assert.equal(current(state).executionResult.status, 'cancelled')
  await fs.writeFile(path.join(f.root, 'feedback-proof.json'), JSON.stringify({ protocol: 'feedback-storage-crash/1', root: f.root, learningPath: path.join(f.root, 'learning/learning.json'), mode, pid: checkpoint.pid, exitCode: outcome.code, beforeHash: sha(before), finalHash: sha(await f.bytes()), ledgerHash: sha(JSON.stringify(current(state).execution)), events: 1, status: 'cancelled', actualMinutes: 0 }), { flag: 'wx' })
})
test('冲突升级副本不覆盖、拒绝保存新反馈，v2原件保持', async () => {
  const f = await setup(), before = await f.bytes(), file = path.join(f.root, 'learning/learning.json.v2-backup')
  await fs.writeFile(file, 'Different preserved data')
  await assert.rejects(f.service.recordFeedback(value(f.task, 'complete')))
  assert.deepEqual(await f.bytes(), before)
  assert.equal(await fs.readFile(file, 'utf8'), 'Different preserved data')
})
for (const suffix of ['.previous', '.v1-backup', '.v2-backup']) test(`主文件和previous均缺失时，仅有${suffix}也不能初始化空清单`, async () => {
  const f = await setup(), primary = path.join(f.root, 'learning/learning.json'), before = await f.bytes()
  const previous = primary + '.previous'
  await fs.rename(primary, primary + '.test-original')
  await fs.rename(previous, previous + '.test-original')
  const survivor = primary + suffix
  await fs.writeFile(survivor, before)
  await assert.rejects(f.open().getState(), /缺失|副本|备份/)
  await assert.rejects(f.open().saveTask(manual))
  assert.deepEqual(await fs.readFile(survivor), before)
  assert.equal(await fs.access(primary).then(() => true, () => false), false)
})
test('反馈操作ID不能被普通编辑/删除拿走，拒绝后原事件仍可幂等重试', async () => {
  const f = await setup(), request = value(f.task, 'report', { actualMinutes: 9 })
  const state = await f.service.recordFeedback(request), before = await f.bytes()
  await assert.rejects(f.service.saveTask({ ...manual, title: '不得覆盖', id: f.task.id, expectedTaskRevision: current(state).taskRevision, operationId: request.operationId }), /操作标识/)
  await assert.rejects(f.service.deleteTask({ id: f.task.id, expectedTaskRevision: current(state).taskRevision, operationId: request.operationId }), /操作标识/)
  await f.open().recordFeedback(request)
  assert.deepEqual(await f.bytes(), before)
})
test('两个并发页面基于相同旧版本提交不同结果，只接受一个', async () => {
  const f = await setup(), results = await Promise.allSettled([
    f.service.recordFeedback(value(f.task, 'complete', { actualMinutes: 20 })),
    f.service.recordFeedback(value(f.task, 'cancel', { actualMinutes: 10 }))
  ])
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(results.filter(row => row.status === 'rejected').length, 1)
  const task = current(await f.open().getState())
  assert.equal(task.execution.events.length, 1)
  assert.equal(task.taskRevision, f.task.taskRevision + 1)
})
test('真实维护在反馈暂存已同步后撤销租约，同epoch新实例也不能接受旧提交', { timeout: 10000 }, async () => {
  const f = await setup()
  await createGenerationRepository(f.root).initializeLegacy()
  let armed = true, entered, release
  const atTemp = new Promise(resolve => { entered = resolve }), gate = new Promise(resolve => { release = resolve })
  const coordinator = await createDataCoordinator(f.root, { createServices: (active, assertWritable) => {
    const store = createLocalStore(active.directory, { now, assertWritable })
    const directory = path.join(active.directory, 'learning')
    const learning = createLearningService(directory, { store, now, secureStorage: {}, assertWritable: async () => {
      assertWritable()
      if (armed && (await fs.readdir(directory)).some(name => name.endsWith('.tmp'))) { entered(); await gate }
      assertWritable()
    } })
    return { store, learning }
  } })
  const old = coordinator.session(), before = await f.bytes()
  const request = value(f.task, 'cancel', { actualMinutes: 0 })
  const pending = coordinator.invoke(old, 'learning', 'recordFeedback', request).then(result => ({ result }), error => ({ error }))
  try {
    await atTemp
    const maintenance = coordinator.withMaintenance(old, async () => null)
    armed = false; release()
    assert.equal((await pending).error?.code, 'STALE_SESSION')
    await maintenance
    assert.equal(coordinator.session().epoch, old.epoch)
    assert.notEqual(coordinator.session().leaseId, old.leaseId)
    assert.deepEqual(await f.bytes(), before)
    const state = await coordinator.invoke(coordinator.session(), 'learning', 'recordFeedback', request)
    assert.equal(current(state).execution.events.length, 1)
  } finally { armed = false; release(); await pending }
})
test('实际写入格式的字节预算：紧凑JSON未超限也不能写出超限漂亮JSON', async () => {
  const f = await setup()
  let state = await f.service.recordFeedback(value(f.task, 'report', { actualMinutes: 3 }))
  const request = value(current(state), 'report', { actualMinutes: 4, reason: '预算用合成文本'.repeat(70) })
  const candidate = await f.raw()
  require('../electron/task-execution').apply(candidate.tasks[0], request, instant)
  candidate.tasks[0].taskRevision++; candidate.revision++
  const compact = Buffer.byteLength(JSON.stringify(candidate)), pretty = Buffer.byteLength(JSON.stringify(candidate, null, 2))
  assert.ok(pretty > compact)
  const boundary = require('../electron/restore-input'), originalLimits = boundary.LIMITS, before = await f.bytes()
  try {
    // Private dependency stub lowers only the writer's byte budget; no runtime
    // option or IPC allows clients to weaken production restoration limits.
    boundary.LIMITS = { ...originalLimits, learningBytes: Math.floor((compact + pretty) / 2) }
    await assert.rejects(f.service.recordFeedback(request), /容量/)
  } finally { boundary.LIMITS = originalLimits }
  assert.deepEqual(await f.bytes(), before)
})
test('已有v2完成回执保持历史未知时间，不倒造反馈事件', async () => {
  const f = await setup(), request = { id: f.task.id, taskRevision: f.task.taskRevision, completed: true, operationId: 'old-receipt' }
  const raw = await f.raw(), task = raw.tasks[0]
  task.completed = true; task.edited = true; task.taskRevision++
  task.userFields.push('completed'); task.fields.completed = { origin: 'user', status: 'verified', evidence: null }
  const payload = createHash('sha256').update(JSON.stringify(['toggleTask', Object.fromEntries(Object.entries(request).filter(([key]) => key !== 'operationId'))])).digest('hex')
  raw.receipts.push({ id: request.operationId, payload })
  await fs.writeFile(path.join(f.root, 'learning/learning.json'), JSON.stringify(raw))
  const before = await f.bytes(), result = await f.open().toggleTask(request)
  assert.deepEqual(await f.bytes(), before)
  assert.equal(current(result).execution, undefined)
  assert.equal(current(result).executionResult.statusAt, null)
})
test('有用户反馈的AI任务不会被来源状态/重新分析复活，反馈理由不外发', async () => {
  const inputs = [], privateReason = '反馈私密理由，不应外发'
  const f = await setup({ fetchImpl: async (_, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content); inputs.push(input)
    let result
    if (input.facts) result = { review: '合成复盘', suggestion: '合成建议', estimates: input.tasks.map(row => ({ taskId: row.taskId, minutes: 30 })) }
    else {
      const source = input.sources.find(row => row.kind === 'diary')
      result = { facts: [], observations: [], tasks: [{ title: '练习Vue', minutes: 30, priority: 2, deadline: null, sources: [{ kind: 'diary', id: source.id, quote: source.content }] }], directionQuestion: null }
    }
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] }))
  } })
  await f.store.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-19', title: '合成计划', content: '我计划明天练习Vue。', summary: '' } })
  await f.service.saveConfig({ baseUrl: 'http://127.0.0.1:1/v1', model: 'fake', maxTokens: 1024, temperature: 0.2, timeoutMs: 15000 })
  let state = await f.service.analyze()
  const task = state.tasks.find(row => row.origin === 'ai')
  assert.ok(task)
  await f.service.recordFeedback(value(task, 'cancel', { actualMinutes: 15, reason: privateReason }))
  state = await f.service.analyze()
  assert.equal(state.tasks.filter(row => row.origin === 'ai').length, 1)
  assert.equal(state.tasks.find(row => row.id === task.id).executionResult.status, 'cancelled')
  assert.equal(JSON.stringify(inputs).includes(privateReason), false)
  assert.equal(inputs.at(-1).tasks.some(row => row.taskId === task.id), false)
})
function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  return value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
}
for (const [seed, layout] of [[101, '普通'], [202, '中文 空格'], [303, "特殊 & 单引号 ' 路径"]]) test(`1000反馈合成历史经真实后台恢复/重启：${seed}/${layout}`, { timeout: 30000 }, async t => {
  const f = await setup({}, { seed, layout }), firstRequest = value(f.task, 'report', { actualMinutes: 0 })
  await f.service.recordFeedback(firstRequest)
  const raw = await f.raw(), task = raw.tasks[0], ledger = task.execution
  // Frozen synthetic history, not a claim of 1000 user clicks or 1000 disk
  // transactions. The public service appends the final cancellation below.
  for (let i = 1; i < 1000; i++) {
    const request = { taskId: task.id, operationId: `fixture-${seed}-${i}`, expectedTaskRevision: ledger.baseTaskRevision + i, kind: 'report', happenedAt: instant, reason: `合成历史${seed}`, actualMinutes: seed * i % 900 }
    ledger.events.push({ ...request, revision: i + 1, recordedAt: instant, requestHash: createHash('sha256').update(JSON.stringify(stable(request))).digest('hex') })
  }
  task.taskRevision = ledger.events.at(-1).expectedTaskRevision + 1
  validateBackupStates(f.pair.notes, raw)
  await fs.writeFile(path.join(f.root, 'learning/learning.json'), JSON.stringify(raw))
  let state = await f.open().getState()
  state = await f.open().recordFeedback(value(current(state), 'cancel', { actualMinutes: seed === 101 ? 0 : seed === 202 ? null : 45 }))
  const expected = current(state).execution, backup = await backupPersonal(f.store, f.open(), now)
  const coordinator = await createDataCoordinator(f.root, { learningOptions: { now }, storeOptions: { now }, secureStorage: {} })
  let workerPid
  const controller = createRestoreController(f.root, coordinator, { spawn: nodeSpawner({ onSpawn: child => { workerPid = child.getPid() } }) })
  t.after(() => controller.dispose())
  const old = coordinator.session(), preview = await controller.preview(old, backup.manifestPath)
  assert.notEqual(workerPid, process.pid)
  assert.equal(preview.summary.feedbackEvents, 1001)
  assert.equal(preview.summary.cancelledTasks, 1)
  assert.equal((await controller.confirm(old, preview.token)).committed, true)
  const reopened = await createDataCoordinator(f.root, { learningOptions: { now }, storeOptions: { now }, secureStorage: {} })
  state = await reopened.invoke(reopened.session(), 'learning', 'getState')
  assert.deepEqual(current(state).execution, expected)
  assert.equal(current(state).executionResult.status, 'cancelled')
  const beforeRevision = state.revision
  state = await reopened.invoke(reopened.session(), 'learning', 'recordFeedback', firstRequest)
  assert.equal(state.revision, beforeRevision)
  assert.equal(current(state).execution.events.length, 1001)
  await assert.rejects(reopened.invoke(old, 'learning', 'recordFeedback', firstRequest), error => error.code === 'STALE_SESSION')
  const active = await createGenerationRepository(f.root).readActive()
  await fs.writeFile(path.join(f.root, 'feedback-proof.json'), JSON.stringify({ protocol: 'feedback-storage-history/1', root: f.root, seed, layout, workerPid, learningPath: path.join(active.directory, 'learning/learning.json'), ledgerHash: sha(JSON.stringify(expected)), events: 1001, status: 'cancelled', actualMinutes: current(state).executionResult.actualMinutes, revision: state.revision }), { flag: 'wx' })
})
