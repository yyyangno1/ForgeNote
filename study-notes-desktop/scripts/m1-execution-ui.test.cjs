const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises'), path = require('node:path')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService } = require('../electron/learning')
const ui = import('../src/utils/execution-ui.mjs')
test('未保存确认由用户操作结束，不能被同次hashchange静默关闭', async () => {
  const { confirmUnsaved } = await import('../src/utils/unsaved-confirm.mjs')
  const captured = []
  const confirm = (...args) => { captured.push(args); return Promise.resolve('confirm') }
  const options = { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑', closeOnHashChange: true }
  assert.equal(await confirmUnsaved(confirm, '草稿', '确认', options), 'confirm')
  assert.deepEqual(captured, [['草稿', '确认', { ...options, closeOnHashChange: false }]])
  assert.equal(options.closeOnHashChange, true)
  const cancelled = () => Promise.reject('cancel')
  await assert.rejects(confirmUnsaved(cancelled, '草稿', '确认'), error => error === 'cancel')
})
const openedAt = '2026-10-19T04:00:00.123Z'
const task = { id: 'ui-task', taskRevision: 8, minutes: 45 }
const form = extra => ({ kind: 'complete', happenedAt: '2026-10-19T12:00:00.123', actualMode: 'keep', actualMinutes: '', reason: '', plannedDate: '', ...extra })
test('表单时间按北京时间转换、保留毫秒，空白是未知而非当前时间', async () => {
  const U = await ui
  assert.equal(U.toBeijingInput(openedAt), '2026-10-19T12:00:00.123')
  assert.equal(U.fromBeijingInput('2026-10-19T12:00:00.123'), openedAt)
  assert.equal(U.fromBeijingInput(''), null)
  assert.equal(U.toBeijingInput(null), '')
  assert.equal(U.fromBeijingInput('2026-01-01T00:10'), '2025-12-31T16:10:00.000Z')
  for (const bad of ['2026-02-29T12:00', '2026-10-19T24:00', '明天', '2026-10-19T12:00+08:00']) assert.throws(() => U.fromBeijingInput(bad))
})
test('不填写实际时不发送估时；0、null与不覆盖三种语义不同', async () => {
  const U = await ui
  const build = value => U.feedbackRequest({ task, form: value, openedAt, operationId: 'op-ui' })
  const keep = build(form())
  assert.equal(Object.hasOwn(keep, 'actualMinutes'), false)
  assert.equal(build(form({ actualMode: 'value', actualMinutes: '0' })).actualMinutes, 0)
  assert.equal(build(form({ actualMode: 'unknown' })).actualMinutes, null)
  assert.throws(() => build(form({ actualMode: 'value', actualMinutes: '' })))
  for (const actualMinutes of ['-1', '1.5', '1e2', '1000001']) assert.throws(() => build(form({ actualMode: 'value', actualMinutes })))
  assert.throws(() => build(form({ kind: 'report', actualMode: 'keep' })))
})
test('纠正用有效替换内容，操作时间与原事件时间分开，版本不重新绑定', async () => {
  const U = await ui
  const target = { operationId: 'original', kind: 'complete' }
  const request = U.feedbackRequest({ task, target, openedAt, operationId: 'fix', form: form({ happenedAt: '', reason: '<img src=x>', actualMode: 'value', actualMinutes: '0' }) })
  assert.equal(request.kind, 'correct'); assert.equal(request.targetEventId, 'original')
  assert.equal(request.happenedAt, openedAt); assert.equal(request.replacement.happenedAt, null)
  assert.equal(request.expectedTaskRevision, 8); assert.equal(request.replacement.actualMinutes, 0)
  assert.equal(request.replacement.reason, '<img src=x>')
})
test('历史只以原动作为行，最新纠正生效；旧正文不伪装最新结果', async () => {
  const U = await ui
  const ledger = { events: [{ operationId: 'first', kind: 'complete', happenedAt: openedAt, reason: '旧', actualMinutes: 20 }, { operationId: 'fix-1', kind: 'correct', targetEventId: 'first', replacement: { happenedAt: null, reason: '更正', actualMinutes: 0 } }, { operationId: 'fix-2', kind: 'correct', targetEventId: 'first', replacement: { happenedAt: null, reason: '最终' } }] }
  const history = U.executionHistory(ledger)
  assert.equal(history.length, 1); assert.equal(history[0].correctionCount, 2)
  assert.equal(history[0].content.reason, '最终')
  assert.equal(Object.hasOwn(history[0].content, 'actualMinutes'), false)
  assert.equal(history[0].operationId, 'first')
})
test('旧取消与新取消均不是待进行；改期只接受绝对日期', async () => {
  const U = await ui
  assert.equal(U.executionStatus({ completed: true, closedReason: 'cancelled' }), 'cancelled')
  assert.equal(U.executionStatus({ completed: false, executionResult: { status: 'cancelled' } }), 'cancelled')
  const request = U.feedbackRequest({ task, openedAt, operationId: 'postpone', form: form({ kind: 'postpone', plannedDate: '2026-10-20' }) })
  assert.equal(request.plannedDate, '2026-10-20')
  assert.throws(() => U.feedbackRequest({ task, openedAt, operationId: 'postpone', form: form({ kind: 'postpone', plannedDate: '2026-02-30' }) }))
})
async function serviceSetup(fetchImpl = () => { throw Error('AI forbidden') }) {
  const artifacts = path.resolve(__dirname, '../ui-artifacts'); await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-execution-summary-')), now = () => new Date('2026-10-19T04:00:01.000Z')
  const store = createLocalStore(root, { now }), service = createLearningService(path.join(root, 'learning'), { store, now, fetchImpl, secureStorage: {} })
  const state = await service.saveTask({ title: '累计实际合成任务', minutes: 45, priority: 2, date: null, deadline: null, startTime: null })
  const record = async (state, kind, extra = {}) => service.recordFeedback({ taskId: state.tasks[0].id, expectedTaskRevision: state.tasks[0].taskRevision, operationId: 'summary-' + state.revision, kind, happenedAt: openedAt, ...extra })
  return { root, now, store, service, state, record }
}
test('无AI概览：日记30、预计45与任务实际0分开，独立副本不重复计数', async () => {
  const f = await serviceSetup()
  await f.store.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-19', title: '合成总时长', content: '今天总共学习了30分钟。', summary: '' } })
  await f.service.savePreferences({ ...f.state.preferences, dailyMinutes: 20, useRecordedMinutes: false })
  let state = await f.service.getState()
  assert.equal(state.feedbackSummary.unknownMinutesTasks, 1); assert.equal(state.feedbackSummary.knownMinutesTasks, 0)
  state = await f.record(state, 'complete', { actualMinutes: 0 })
  await f.service.importTask({ id: state.tasks[0].id })
  state = await f.service.getState()
  assert.equal(state.feedbackSummary.tasks, 1); assert.equal(state.feedbackSummary.completed, 1)
  assert.equal(state.feedbackSummary.knownMinutes, 0); assert.equal(state.feedbackSummary.zeroMinuteTasks, 1)
  assert.equal(state.preferences.dailyMinutes, 20); assert.equal(state.tasks[0].minutes, 45)
  assert.equal((await f.store.snapshot()).todos.length, 1)
  assert.match((await f.store.snapshot()).diaries[0].content, /30分钟/)
})
test('实时概览纠正不重复累计，后续报告优先，取消不算完成或待进行', async () => {
  const f = await serviceSetup()
  let state = await f.record(f.state, 'complete', { actualMinutes: 30 }), first = state.tasks[0].execution.events[0].operationId
  state = await f.record(state, 'reopen')
  state = await f.record(state, 'report', { actualMinutes: 15 })
  state = await f.record(state, 'correct', { targetEventId: first, replacement: { happenedAt: null, actualMinutes: 60, reason: '只纠正早期动作' } })
  assert.equal(state.feedbackSummary.knownMinutes, 15)
  state = await f.record(state, 'cancel', { actualMinutes: null })
  assert.equal(state.feedbackSummary.cancelled, 1); assert.equal(state.feedbackSummary.completed, 0); assert.equal(state.feedbackSummary.pending, 0)
  assert.equal(state.feedbackSummary.knownMinutesTasks, 0); assert.equal(state.feedbackSummary.unknownMinutesTasks, 1)
})
test('历史分析有清单指纹；反馈变化后标记历史，重新规划才更新快照', async () => {
  const f = await serviceSetup(async (_, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content)
    const result = input.facts ? { review: '不采用模型自述', suggestion: '不采用模型自述', estimates: [] } : { facts: [{ text: input.sources[0].content, minutes: null, sources: [{ kind: 'diary', id: input.sources[0].id, quote: input.sources[0].content }] }], observations: [], tasks: [], directionQuestion: null }
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] }))
  })
  await f.store.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-19', title: '合成记录', content: '今天总共学习了30分钟。', summary: '' } })
  await f.service.saveConfig({ baseUrl: 'http://127.0.0.1:1/v1', model: 'fake', maxTokens: 1024, temperature: 0.2, timeoutMs: 15000 })
  let state = await f.service.analyze()
  assert.equal(state.analysis.taskStateStale, false)
  assert.match(state.analysis.taskSnapshotFingerprint, /^[a-f0-9]{64}$/)
  state = await f.record(state, 'complete', { actualMinutes: 10 })
  assert.equal(state.analysis.stale, false); assert.equal(state.analysis.taskStateStale, true)
  assert.equal(state.feedbackSummary.completed, 1)
  state = await f.service.replan()
  assert.equal(state.analysis.taskStateStale, false)
  assert.match(state.analysis.review, /1 件已完成、0 件已取消/)
  assert.match(state.analysis.review, /不与日记每日总时长相加/)
})

for (const field of ['title', 'priority', 'ownership']) test(`任务快照覆盖${field}，重复读、幂等重发及重启不误报`, async () => {
  const fetchImpl = async (_, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content)
    const value = input.facts ? { review: 'mock', suggestion: 'mock', estimates: [] } : { facts: [], observations: [], tasks: [], directionQuestion: null }
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] }))
  }
  const f = await serviceSetup(fetchImpl)
  await f.store.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-19', title: '快照合成日记', content: '今天总共学习了30分钟。', summary: '' } })
  await f.service.saveConfig({ baseUrl: 'http://127.0.0.1:1/v1', model: 'fake', maxTokens: 1024, temperature: 0.2, timeoutMs: 15000 })
  let state = await f.service.analyze()
  assert.equal(state.analysis.taskStateStale, false)
  assert.equal((await f.service.getState()).analysis.taskStateStale, false)
  const task = state.tasks[0], changedFields = [field === 'ownership' ? 'date' : field]
  const request = { id: task.id, title: field === 'title' ? '改名后的合成任务' : task.title, minutes: task.minutes, priority: field === 'priority' ? 1 : task.priority, date: task.date, deadline: task.deadline, startTime: task.startTime, changedFields, expectedTaskRevision: task.taskRevision, operationId: 'snapshot-edit-' + field }
  state = await f.service.saveTask(request)
  assert.equal(state.analysis.taskStateStale, true, field + '真实变化必须使旧复盘过期')
  if (field === 'ownership') {
    assert.equal(state.tasks[0].date, task.date)
    assert.equal(task.userFields.includes('date'), false)
    assert.equal(state.tasks[0].userFields.includes('date'), true)
  }
  state = await f.service.replan()
  assert.equal(state.analysis.taskStateStale, false, '重新规划提交及自动加CAS版本后应是当前快照')
  const fingerprint = state.analysis.taskSnapshotFingerprint
  state = await f.service.saveTask(request)
  assert.equal(state.analysis.taskSnapshotFingerprint, fingerprint)
  assert.equal(state.analysis.taskStateStale, false, '同内容旧版本幂等重发不能造成虚假过期')
  const restarted = createLearningService(path.join(f.root, 'learning'), { store: f.store, now: f.now, fetchImpl, secureStorage: {} })
  assert.equal((await restarted.getState()).analysis.taskStateStale, false, '重启后快照应保持当前')
})
