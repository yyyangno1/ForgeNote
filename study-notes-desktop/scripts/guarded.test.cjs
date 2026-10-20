const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const L = require('../electron/learning')
const P = require('../electron/learning-policy')
const G = require('../electron/learning-guards')
const { createLocalStore } = require('../electron/local-store')
const now = () => new Date('2026-10-15T04:00:00Z')
const prefs = { direction: '学习Vue', lookbackDays: 7, planDays: 3, dailyMinutes: 60, useRecordedMinutes: false, windowStart: '19:00', windowEnd: '22:00' }
const manual = { title: '个人任务', minutes: 30, date: '2026-10-16', startTime: '19:00', deadline: null, priority: 2 }
const source = (content, id = 1, date = '2026-10-15') => ({ kind: 'diary', id, date, title: '', content, revision: 'synthetic-' + id })
const raw = (row, title = '练习Vue') => ({ facts: [], observations: [], tasks: [{ title, minutes: 30, deadline: null, priority: 2, sources: [{ kind: row.kind, id: row.id, quote: row.content }] }], directionQuestion: null })
const inputs = row => ({ sources: [row], from: '2026-10-09', to: '2026-10-15', completedTitles: [] })
async function setup(mode = {}) {
  const parent = path.resolve(__dirname, '../ui-artifacts')
  await fs.mkdir(parent, { recursive: true })
  const folder = await fs.mkdtemp(path.join(parent, 'guarded-test-'))
  const store = createLocalStore(path.join(folder, 'personal'), { now })
  const calls = []
  const secureStorage = { isEncryptionAvailable: () => true, encryptString: key => Buffer.from('test:' + key), decryptString: bytes => bytes.toString().slice(5) }
  const fetchImpl = async (url, options) => {
    const request = JSON.parse(options.body), input = JSON.parse(request.messages[1].content)
    calls.push({ url, input, authorized: Boolean(options.headers.Authorization) })
    if (mode.gate) await mode.gate(input)
    let value = input.action ? { ok: true } : input.facts ? { review: '', suggestion: '', estimates: input.tasks.map(task => ({ taskId: task.taskId, minutes: 30 })) } : mode.empty ? { facts: [], observations: [], tasks: [] } : raw(input.sources.find(row => row.kind === 'diary'))
    if (mode.transform) value = mode.transform(value, input)
    return new Response(JSON.stringify({ choices: [{ finish_reason: mode.reason || 'stop', message: { content: mode.content === undefined ? JSON.stringify(value) : mode.content } }], usage: { total_tokens: 123 } }))
  }
  const reopen = () => L.createLearningService(path.join(folder, 'personal/learning'), { store, secureStorage, now, fetchImpl })
  const service = reopen()
  await service.saveConfig({ ...(await service.getState()).config, baseUrl: 'http://127.0.0.1:8000/v1', model: 'mock-only', apiKey: '' })
  await service.savePreferences(prefs)
  const diary = (content = '明天练习Vue。', diaryDate = '2026-10-15') => store.request({ method: 'POST', url: '/diary', data: { diaryDate, title: '', content, summary: '' } })
  return { folder, service, store, calls, diary, reopen }
}
for (const content of ['小王明天练习Vue。', '张伟明天练习Vue。', '张伟学习30分钟，明天练习Vue。', '我希望明天练习Vue。', '我们明天一起练习Vue。']) test('A01–A03 非本人/愿望不自动采纳：' + content, () => {
  const row = source(content), task = L.validateExtraction(raw(row), inputs(row), 'Vue').tasks[0]
  assert.equal(task.actionVerified, false)
  assert.ok(task.owner); assert.ok(task.intentType)
  const planned = L.scheduleTasks([{ ...task, completed: false }], prefs, '2026-10-15')
  assert.equal(planned.tasks[0].date, null)
})
test('A02 他人实际时长不影响本人上限；正常省略我仍可统计', () => {
  for (const content of ['小王今天学习30分钟。', '张伟学习30分钟。']) assert.equal(P.stats(P.actualFacts(inputs(source(content)))).minutes, null)
  for (const content of ['今天学习30分钟。', '今天一共学习一小时。', '我今天学习30分钟。']) assert.ok(P.stats(P.actualFacts(inputs(source(content)))).minutes > 0)
})
test('A04 下周的周五、补记和年末相对日期遵循原始日期', () => {
  assert.equal(P.resolveDate('下周的周五', '2026-10-15'), '2026-10-23')
  assert.equal(P.resolveDate('下周星期五', '2026-10-15'), '2026-10-23')
  assert.equal(P.resolveDate('下下周五', '2026-10-15'), '2026-10-30')
  assert.equal(P.resolveDate('上周五', '2026-10-15'), '2026-10-09')
  assert.equal(P.resolveDate('下个月周五', '2026-10-15'), null)
  assert.equal(P.resolveDate('明天或后天', '2026-10-15'), null)
  assert.equal(P.resolveDate('明天', '2026-12-31'), '2027-01-01')
  const row = source('练习Vue必须下周的周五完成。')
  assert.equal(L.validateExtraction(raw(row), inputs(row), 'Vue').tasks[0].deadline, '2026-10-23')
})
test('A05 北京时间业务日不随操作系统时区漂移', () => {
  const script = "process.stdout.write(require('./electron/learning-guards').businessDate(new Date('2026-10-15T16:30:00Z')))"
  for (const TZ of ['UTC', 'Asia/Shanghai', 'America/Los_Angeles']) {
    const result = spawnSync(process.execPath, ['-e', script], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, TZ }, encoding: 'utf8' })
    assert.equal(result.status, 0); assert.equal(result.stdout, '2026-10-16')
  }
})
test('A06 所有结构化待办进入本地必入集合，紧急条目优先传给模型', () => {
  const todos = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, content: '任务' + i, status: 0, priority: i === 129 ? 1 : 2, dueDate: i === 129 ? '2026-10-15' : null }))
  const result = L.sourceRows({ diaries: [], todos }, prefs, '2026-10-15')
  assert.equal(result.sources.length, 130); assert.equal(result.modelSources.length, 100)
  assert.equal(result.modelSources[0].id, 130); assert.equal(result.omittedFromModel, 30)
  assert.equal(L.validateExtraction({ facts: [], observations: [], tasks: [] }, result, 'Vue').tasks.length, 130)
})
test('A07 跨来源窗口延续同一任务保留ID和人工字段', async () => {
  const { service, diary } = await setup()
  await diary('明天练习Vue。', '2026-10-14')
  let state = await service.analyze(), task = state.tasks[0]
  await service.saveTask({ ...task, minutes: 45, changedFields: ['minutes'] })
  await service.savePreferences({ ...prefs, lookbackDays: 1 }); await diary()
  state = await service.analyze()
  assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].id, task.id); assert.equal(state.tasks[0].minutes, 45)
})
test('A08 动词别名归并，但学习和复习仍区分', () => {
  const row = source('明天继续练习Vue。'), value = raw(row)
  value.tasks.push({ ...value.tasks[0], title: '继续Vue' })
  assert.equal(L.validateExtraction(value, inputs(row), 'Vue').tasks.length, 1)
  assert.notEqual(P.actionKind('复习Vue'), P.actionKind('继续Vue'))
  const scoped = { subject: 'vue', actionKind: 'learn', sources: [{ kind: 'diary', id: 1, quote: '项目A明天练习Vue。' }] }
  assert.equal(P.taskKey({ ...scoped, projectScope: '' }), 'record:' + P.digest([['diary:1'], 'vue', 'learn']).slice(0, 24))
  assert.equal(P.taskKey(scoped, true), P.taskKey({ ...scoped, projectScope: '' }))
})
test('同一分析窗口的多个项目同名事项保持候选，不误报为一个已核验行动', () => {
  const rows = [source('项目A明天练习Vue。', 1), source('项目B明天练习Vue。', 2)]
  const task = L.validateExtraction(raw(rows[0]), { ...inputs(rows[0]), sources: rows }, 'Vue').tasks[0]
  assert.equal(task.actionVerified, false); assert.match(task.candidateReason, /多个项目/)
})
test('项目A的完成状态不关闭项目B同名任务，也不阻止其继续', async () => {
  const { service, diary } = await setup()
  await diary('项目A明天练习Vue。', '2026-10-14')
  let state = await service.analyze(), firstId = state.tasks[0].id
  await service.savePreferences({ ...prefs, lookbackDays: 1 }); await diary('项目B明天练习Vue。')
  state = await service.analyze(); assert.equal(state.tasks.length, 2)
  await diary('项目A今天已经完成Vue。', '2026-10-14')
  state = await service.analyze()
  assert.equal(state.tasks.length, 2); assert.equal(state.tasks.find(task => task.id === firstId).completed, true)
  assert.equal(state.tasks.find(task => task.id !== firstId).completed, false)
})
test('跨项目不凭同名合并，已完成任务不复活，明确新尝试允许新增', async () => {
  const fixture = await setup(); await fixture.diary('项目A明天练习Vue。', '2026-10-14'); let state = await fixture.service.analyze()
  await fixture.service.savePreferences({ ...prefs, lookbackDays: 1 }); await fixture.diary('项目B明天练习Vue。')
  state = await fixture.service.analyze(); assert.equal(state.tasks.length, 2)
  const other = await setup(); await other.diary(); state = await other.service.analyze()
  let task = state.tasks[0]
  await other.service.toggleTask({ id: task.id, taskRevision: task.taskRevision, completed: true })
  await other.diary('明天继续练习Vue。', '2026-10-14')
  state = await other.service.analyze(); assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].completed, true)
  await other.service.savePreferences({ ...prefs, lookbackDays: 1 }); await other.diary('新一轮明天练习Vue。')
  state = await other.service.analyze(); assert.equal(state.tasks.length, 2)
})
test('A09–A10 越界人工日期保留且报告，未知用时不是检查通过', async () => {
  const { service } = await setup()
  let state = await service.saveTask({ ...manual, date: '2026-11-10', minutes: null })
  assert.equal(state.tasks[0].date, '2026-11-10'); assert.equal(state.planValidation.status, 'conflict')
  assert.ok(state.planValidation.unknownTaskIds.length)
  state = await service.saveTask({ ...state.tasks[0], date: '2026-10-16' })
  assert.equal(state.planValidation.status, 'unknown'); assert.match(state.warnings.join(''), /缺少/)
})
test('完成记录位于缩短的回看窗口外，不会被后续普通同名提取复活', async () => {
  const { service, diary } = await setup()
  await diary('明天练习Vue。', '2026-10-12')
  let state = await service.analyze(), id = state.tasks[0].id
  await diary('今天已完成Vue。', '2026-10-13')
  await diary('明天继续练习Vue。', '2026-10-15')
  await service.savePreferences({ ...prefs, lookbackDays: 1 })
  state = await service.analyze()
  assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].id, id); assert.equal(state.tasks[0].completed, true)
})
test('A11 旧版本更新被拒绝且文件不变；无版本也不能覆盖', async () => {
  const { service } = await setup()
  let state = await service.saveTask(manual), baseline = state.tasks[0]
  await service.saveTask({ ...baseline, date: null, startTime: null, changedFields: ['date', 'startTime'] })
  const before = await fs.readFile(service.statePath, 'utf8')
  await assert.rejects(service.saveTask({ ...baseline, startTime: '20:00', changedFields: ['startTime'] }), /版本/)
  await assert.rejects(service.saveTask({ ...manual, id: baseline.id }), /版本/)
  assert.equal(await fs.readFile(service.statePath, 'utf8'), before)
})
test('A11 合并后完整校验拦截无日期的时间，事务不落盘', async () => {
  const { service } = await setup()
  let state = await service.saveTask({ ...manual, date: null, startTime: null })
  const before = await fs.readFile(service.statePath, 'utf8')
  await assert.rejects(service.saveTask({ ...state.tasks[0], date: '2026-10-16', startTime: '20:00', changedFields: ['startTime'] }), /合并后的任务时间无效/)
  assert.equal(await fs.readFile(service.statePath, 'utf8'), before)
})
test('A12 交回排程原子保存其他编辑，清空日期时也能交回', async () => {
  const { service } = await setup(); const initial = await service.saveTask(manual)
  const state = await service.saveTask({ ...initial.tasks[0], title: '新标题', minutes: 45, date: null, changedFields: [], releaseSchedule: true })
  assert.equal(state.tasks[0].title, '新标题'); assert.equal(state.tasks[0].minutes, 45)
  assert.equal(state.tasks[0].date, null); assert.equal(state.tasks[0].startTime, null); assert.equal(state.tasks[0].userFields.includes('date'), false)
})
test('A13 删除后当前引用/备份不含原文，用户任务保留，旧独立备份不删除', async () => {
  const { service, store, diary, reopen } = await setup()
  const marker = 'PRIVATE-SYNTHETIC-MARKER'
  await diary('明天练习Vue，' + marker + '。'); let state = await service.analyze()
  const backup = await service.backup(), original = await fs.readFile(backup, 'utf8')
  const id = (await store.snapshot()).diaries[0].id
  await store.request({ method: 'DELETE', url: '/diary/' + id })
  state = await service.getState()
  assert.equal(JSON.stringify(state).includes(marker), false); assert.equal(state.tasks.length, 1); assert.equal(state.analysis.stale, true)
  await assert.rejects(service.replan(), /已修改|删除|重新分析/)
  await service.reconcileSources()
  assert.equal((await fs.readFile(service.statePath, 'utf8')).includes(marker), false)
  assert.equal(JSON.stringify(await reopen().getState()).includes(marker), false)
  assert.equal(JSON.stringify(await service.snapshot()).includes(marker), false)
  assert.equal(await fs.readFile(backup, 'utf8'), original)
})
test('A14 脱敏运行清单有输入/模板/规则/任务版本，无原文和密钥', async () => {
  const { service, diary } = await setup(); await diary('明天练习Vue。'); const state = await service.analyze(), run = state.runs[0]
  for (const key of ['inputFingerprint', 'sourceVersions', 'schemaVersion', 'ruleVersion', 'promptVersion', 'taskVersions', 'configFingerprint', 'preferencesHash', 'validation']) assert.ok(run[key], key)
  assert.equal(JSON.stringify(run).includes('明天练习Vue'), false)
  assert.equal(run.calls, 2); assert.equal(run.tokens, 246)
})
for (const reason of ['content_filter', 'length', 'tool_calls', 'unknown']) test('A15/C02 非正常结束拒绝且保存已知消耗：' + reason, async () => {
  const { service, diary } = await setup({ reason }); await diary(); const initial = await service.saveTask(manual)
  await assert.rejects(service.analyze(), /未正常结束|截断/)
  const state = await service.getState()
  assert.equal(state.tasks[0].id, initial.tasks[0].id); assert.equal(state.analysis, null)
  assert.equal(state.runs[0].status, 'error'); assert.equal(state.runs[0].tokens, 123)
})
test('A16 空业务结果为依据不足，保留已有分析，不再发起第二次调用', async () => {
  const mode = {}, { service, diary, calls } = await setup(mode); await diary(); let state = await service.analyze()
  const oldId = state.analysis.id
  mode.empty = true; state = await service.analyze()
  assert.equal(state.runs[0].status, 'insufficient_evidence'); assert.equal(state.analysis.id, oldId); assert.equal(calls.length, 3)
})
for (const [field, value] of [['priority', 'highest'], ['minutes', '30'], ['sources', []], ['unexpected', true]]) test('A17 严格 Schema 拒绝非法字段：' + field, () => {
  const row = source('明天练习Vue。'), valueRaw = raw(row)
  valueRaw.tasks[0][field] = value
  assert.throws(() => L.validateExtraction(valueRaw, inputs(row), 'Vue'), /Schema/)
})
test('A18 密钥绑定来源，换域名不携带，显式新密钥才可调用', async () => {
  const { service, calls } = await setup()
  let config = (await service.getState()).config
  await service.saveConfig({ ...config, baseUrl: 'https://a.example/v1', apiKey: 'fake-a-only' })
  await service.saveConfig({ ...config, baseUrl: 'https://a.example/v2', apiKey: '' })
  assert.equal((await service.getState()).config.hasKey, true)
  await service.saveConfig({ ...config, baseUrl: 'https://b.example/v1', apiKey: '' })
  assert.equal((await service.getState()).config.hasKey, false)
  await assert.rejects(service.testConnection(), /API Key/); assert.equal(calls.length, 0)
  await service.saveConfig({ ...config, baseUrl: 'https://b.example/v1', apiKey: 'fake-b-only' })
  await service.testConnection(); assert.equal(calls.length, 1)
  assert.equal(new URL(calls[0].url).hostname, 'b.example')
})
test('操作幂等：重复创建/完成只提交一次，同ID异载荷拒绝，重启仍有效', async () => {
  const { service, reopen } = await setup()
  const create = { ...manual, operationId: 'create-once' }
  let state = await service.saveTask(create)
  await service.saveTask(create); state = await service.getState(); assert.equal(state.tasks.length, 1)
  const task = state.tasks[0], complete = { id: task.id, taskRevision: task.taskRevision, operationId: 'complete-once', completed: true }
  await service.toggleTask(complete); await reopen().toggleTask(complete)
  state = await service.getState(); assert.equal(state.tasks[0].completed, true)
  await assert.rejects(service.toggleTask({ ...complete, completed: false }), /操作标识/)
})
test('全新用户不配置AI也能用带幂等标识的真实界面请求保存任务', async () => {
  const { folder, store } = await setup()
  const service = L.createLearningService(path.join(folder, 'fresh-no-config'), { store, now, secureStorage: {} })
  const request = { ...manual, operationId: 'fresh-create' }
  await service.saveTask(request); const state = await service.saveTask(request)
  assert.equal(state.tasks.length, 1); assert.equal(state.config.hasKey, false)
})
test('C01 空内容失败，C03 少量长任务仍会过载', async () => {
  const { service, diary } = await setup({ content: '' }); await diary(); await assert.rejects(service.analyze(), /空内容/)
  const planned = L.scheduleTasks([{ ...manual, date: null, startTime: null, minutes: 600, completed: false, actionVerified: true }], prefs, '2026-10-15')
  assert.equal(planned.tasks[0].date, null); assert.ok(planned.warnings.length)
})
test('C04–C05 模型等待不阻塞日记；十次并发只接受一次，调用不超两次', async () => {
  let started, release
  const ready = new Promise(resolve => { started = resolve }), gate = new Promise(resolve => { release = resolve })
  const { service, diary, store, calls } = await setup({ gate: async input => { if (!input.facts) { started(); await gate } } })
  await diary(); const run = service.analyze().catch(error => error)
  await ready
  const extra = await Promise.allSettled(Array.from({ length: 9 }, () => service.analyze()))
  assert.equal(extra.filter(row => row.status === 'rejected').length, 9)
  await diary('本地仍可保存', '2026-10-14'); assert.equal((await store.snapshot()).diaries.length, 2)
  release(); await run; assert.ok(calls.length <= 2)
})
test('窗口外历史状态在传输期间变化，旧快照也不能提交', async () => {
  let enabled = false, started, release
  const ready = new Promise(resolve => { started = resolve }), gate = new Promise(resolve => { release = resolve })
  const { service, diary } = await setup({ gate: async input => { if (enabled && !input.facts) { started(); await gate } } })
  await diary('明天练习Vue。', '2026-10-12')
  const initial = await service.analyze()
  await service.savePreferences({ ...prefs, lookbackDays: 1 }); await diary()
  enabled = true
  const pending = service.analyze()
  await ready
  await diary('今天取消练习Vue。', '2026-10-13')
  release()
  await assert.rejects(pending, /已修改|新增|删除/)
  const state = await service.getState()
  assert.equal(state.analysis.id, initial.analysis.id); assert.equal(state.analysis.stale, true)
})
