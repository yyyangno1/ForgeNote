const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const P = require('../electron/learning-policy')
const { createLocalStore } = require('../electron/local-store')
const { validateExtraction, createLearningService, scheduleTasks, inputFingerprint } = require('../electron/learning')
const { backupPersonal } = require('../electron/backup')
const root = path.resolve(__dirname, '../ui-artifacts')
const now = () => new Date(2026, 9, 15, 12)
const source = (content, id = 1, date = '2026-10-15', extra = {}) => ({ kind: 'diary', id, date, title: '', content, revision: 'fixture', ...extra })
const raw = (row, extra = {}) => ({ facts: [{ text: 'AI 编造的全部完成', minutes: 120, sources: [{ kind: row.kind, id: row.id, quote: row.content }] }], observations: [], tasks: [{ title: '练习Vue', minutes: 30, deadline: '2026-10-16', priority: 2, sources: [{ kind: row.kind, id: row.id, quote: row.content }] }], directionQuestion: null, ...extra })
const validate = (row, extra = {}, sources = [row]) => validateExtraction(raw(row, extra), { sources, to: '2026-10-15', completedTitles: [] }, '')
const pref = { direction: '学习Vue', lookbackDays: 7, planDays: 3, dailyMinutes: 60, useRecordedMinutes: false, windowStart: '19:00', windowEnd: '22:00' }
const manual = { title: '个人任务', minutes: 30, date: null, startTime: null, deadline: null, priority: 2 }
async function setup(transport) {
  await fs.mkdir(root, { recursive: true })
  const directory = await fs.mkdtemp(path.join(root, 'reliability-test-'))
  const store = createLocalStore(path.join(directory, 'personal'), { now })
  const response = value => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] }))
  const fetchImpl = async (url, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content)
    if (transport) { const value = await transport(input, options); if (value) return response(value) }
    return response(input.facts ? { review: '连续七天每天120分钟，全部课程已完成', suggestion: '所有事项均排入明天', estimates: input.tasks.map(task => ({ taskId: task.taskId, minutes: 30 })) } : raw(input.sources.find(row => row.kind === 'diary')))
  }
  const reopen = () => createLearningService(path.join(directory, 'personal/learning'), { store, secureStorage: null, now, fetchImpl })
  const service = reopen()
  await service.saveConfig({ ...(await service.getState()).config, baseUrl: 'http://127.0.0.1:8000/v1', model: 'fixture' })
  await service.savePreferences(pref)
  const diary = (content = '今天学习30分钟，明天继续练习Vue。', date = '2026-10-15') => store.request({ method: 'POST', url: '/diary', data: { diaryDate: date, title: '', content, summary: '' } })
  return { directory, store, service, reopen, diary }
}
for (const [input, expected] of [
  ['计划学习120分钟，实际只学习30分钟。', 30],
  ['今天学习半小时。', 30],
  ['今天学习了30分钟，完成了Vue组件基础练习，但Vue Router练习还未完成，明天继续。', 30],
  ['今天一共学习一小时。', 60],
  ['今天学习0分钟。', 0],
  ['今天学习约30分钟。', null],
  ['今天学习20到40分钟。', null],
  ['上午学习30分钟。', null],
  ['明天学习30分钟。', null],
  ['最近学习30分钟。', null],
  ['周末学习30分钟。', null],
  ['补记2月30日，学习30分钟。', null],
  ['累计学习120分钟。', null],
  ['今天学习30分钟。这只是示例。', null],
  ['例如今天学习30分钟。', null],
  ['今天学习30分钟，实际上没有学习。', null],
  ['实际玩游戏30分钟。', null],
  ['# 示例\n今天学习30分钟。', null],
  ['计划：\n学习30分钟。', null],
  ['```\n今天学习30分钟。\n```', null],
  ['> 今天学习30分钟。', null]
]) test('实际时长语义：' + input, () => assert.equal(P.stats(P.actualFacts({ sources: [source(input)], to: '2026-10-15' })).minutes, expected))
test('F01/F10 意向、否定、疑问、假设和截断不能成为硬截止，完整上下文保留', () => {
  for (const input of ['明天继续练习Vue。', '练习Vue不是必须在周五前完成。', '练习Vue不要求明天完成。', '练习Vue是否必须明天完成？', '假如练习Vue必须明天完成。']) assert.equal(validate(source(input)).tasks[0]?.deadline ?? null, null)
  const clipped = source('练习Vue不是必须在周五前完成，先继续练习即可。')
  const value = raw(clipped); value.tasks[0].sources[0].quote = '必须在周五前完成'
  const task = validateExtraction(value, { sources: [clipped], completedTitles: [] }, '').tasks[0]
  assert.equal(task.deadline, null); assert.match(task.sources[0].quote, /不是/)
  assert.equal(validate(source('练习Vue必须明天完成。', 1, '2026-10-15', { truncated: true })).tasks[0].deadline, null)
})
test('真正明确截止仍生效，并按日记日期换算，不把其他任务日期串给本任务', () => {
  assert.equal(validate(source('练习Vue必须明天完成。')).tasks[0].deadline, '2026-10-16')
  assert.equal(validate(source('练习Vue最晚周五完成。')).tasks[0].deadline, '2026-10-16')
  assert.equal(validate(source('练习Vue必须周五前完成。')).tasks[0].deadline, '2026-10-15')
  assert.equal(validate(source('练习Vue必须明天完成。', 1, '2026-10-12')).tasks[0].deadline, '2026-10-13')
  assert.equal(validate(source('写Java必须明天完成，之后继续练习Vue。')).tasks[0].deadline, null)
})
test('F02/F03/F06 模型数字和相反改写不进入事实；补记以事件日期去重', () => {
  assert.equal(P.stats(validate(source('计划学习120分钟，实际只学习30分钟。')).facts).minutes, 30)
  const rows = [source('今天学习30分钟。', 1, '2026-10-14'), source('补记昨天，学习30分钟。', 2)]
  assert.equal(P.stats(P.actualFacts({ sources: rows, to: '2026-10-15' })).days, 1)
  const facts = validate(source('今天没完成登录页。')).facts
  assert.equal(facts[0].text, '今天没完成登录页。'); assert.equal(facts[0].minutes, null)
})
test('F04 最新完成或取消不再生成未完成清单；复习是不同的行动', () => {
  assert.equal(validate(source('今天已经完成Vue。')).tasks.length, 0)
  assert.equal(validate(source('取消练习Vue。')).tasks.length, 0)
  const rows = [source('明天继续练习Vue。', 1, '2026-10-14'), source('今天完成Vue。', 2)]
  assert.equal(validate(rows[0], {}, rows).tasks.length, 0)
  assert.equal(validate(source('已完成Vue，明天复习Vue。'), { tasks: [{ title: '复习Vue', minutes: null, priority: 2, deadline: null, sources: [{ kind: 'diary', id: 1, quote: '明天复习Vue。' }] }] }).tasks[0].actionVerified, true)
})
test('F05 只产生程序定义的大方向问题，不回显模型任意问题', () => {
  const row = source('今天学习Vue，也学习计算机网络。')
  const q = { text: '你有多懒？', reason: '恶意问题', options: ['Web项目', '计算机网络'], sources: [{ kind: 'diary', id: 1, quote: row.content }] }
  assert.equal(validate(row, { directionQuestion: q }).question.text, '接下来更希望围绕哪个学习方向安排？')
  assert.equal(validate(row, { directionQuestion: { ...q, options: ['30分钟', '60分钟'] } }).question, null)
})
test('同名多个待办或引用多个待办时不任选绑定；各真实待办保留', () => {
  const row = source('明天继续练习Vue。')
  const todos = [1, 2].map(id => ({ kind: 'todo', id, title: '练习Vue', content: '练习Vue', status: 0, date: '2026-10-16', priority: 2, revision: 'todo-' + id }))
  const value = validate(row, {}, [row, ...todos])
  assert.deepEqual(value.tasks.map(task => task.sourceTodoId).sort(), [1, 2])
})
test('F07 计划和截止分开导入；未验证日期不会提升为可信截止', async () => {
  const { store, service } = await setup()
  let state = await service.saveTask({ ...manual, date: '2026-10-18', deadline: '2026-10-16' })
  await service.importTask({ id: state.tasks[0].id })
  let row = (await store.snapshot()).todos[0]
  assert.equal(row.plannedDate, '2026-10-18'); assert.equal(row.dueDate, '2026-10-16')
  state = await service.saveTask({ ...manual, title: '软安排', date: '2026-10-18' })
  await service.importTask({ id: state.tasks[1].id }); row = (await store.snapshot()).todos[1]
  assert.equal(row.dueDate, null); assert.equal(row.plannedDate, '2026-10-18')
})
test('F08 只改时长保护该字段，清空日期/时长也不会自动填回；可主动交回排程', async () => {
  const { service, diary } = await setup(); await diary()
  let state = await service.analyze(), row = state.tasks[0]
  state = await service.saveTask({ ...row, minutes: 45 }); row = state.tasks[0]
  assert.deepEqual(row.userFields, ['minutes'])
  state = await service.analyze(); assert.equal(state.tasks[0].minutes, 45); assert.equal(state.tasks[0].deadline, null)
  state = await service.saveTask({ ...state.tasks[0], date: null, startTime: null, minutes: null }); row = state.tasks[0]
  state = await service.analyze(); assert.equal(state.tasks[0].date, null); assert.equal(state.tasks[0].minutes, null)
  await service.saveTask({ ...state.tasks[0], minutes: 30, releaseSchedule: true })
  state = await service.schedule(); assert.ok(state.tasks[0].date)
})
test('F09 自由复盘不能引入无依据的连续天数/时长或完成声明', async () => {
  const { service, diary } = await setup(); await diary()
  const state = await service.analyze()
  assert.doesNotMatch(state.analysis.review, /七天|120|全部课程/); assert.match(state.analysis.review, /30 分钟/)
})
test('新的来源加入和完成状态改变都会使旧结果失效', async () => {
  const { service, diary, store } = await setup(); await diary(); await service.analyze()
  await diary('今天学习30分钟。', '2026-10-14')
  assert.equal((await service.getState()).analysis.stale, true)
  await assert.rejects(service.replan(), /新增或删除/)
  const snapshot = await store.snapshot(), range = { from: '2026-10-09', to: '2026-10-15' }
  const fingerprint = inputFingerprint(snapshot, range)
  await store.request({ method: 'POST', url: '/todo', data: { content: '新待办', dueDate: null, priority: 2, operationId: 'create-new' } })
  assert.notEqual(inputFingerprint(await store.snapshot(), range), fingerprint)
})
test('传输期间新增日记，旧提取不能提交', async () => {
  let storeRef
  const { service, diary, store } = await setup(async input => {
    if (!input.facts) await storeRef.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-14', title: '', content: '新增记录', summary: '' } })
  }); storeRef = store
  await diary(); await assert.rejects(service.analyze(), /新增或删除/)
  assert.equal((await service.getState()).analysis, null)
})
test('编辑时长不能绕过失效来源导入；个人采纳不确认旧截止', async () => {
  const { service, diary, store } = await setup(); await diary('练习Vue必须明天完成。')
  let state = await service.analyze(); await service.saveTask({ ...state.tasks[0], minutes: 45 })
  await diary('取消练习Vue。')
  state = await service.getState(); assert.equal(state.tasks[0].deadline, null)
  await assert.rejects(service.importTask({ id: state.tasks[0].id }), /来源已变更/)
  state = await service.saveTask({ ...state.tasks[0], changedFields: [], adopt: true })
  await service.importTask({ id: state.tasks[0].id }); assert.equal((await store.snapshot()).todos[0].dueDate, null)
})
test('导入后的原文截止也会随来源变更失效，而手工待办不受影响', async () => {
  const { service, diary, store } = await setup(); await diary('练习Vue必须明天完成。')
  const state = await service.analyze(); await service.importTask({ id: state.tasks[0].id })
  let data = await store.request({ method: 'GET', url: '/todo/list' }); assert.equal(data.records[0].effectiveDeadline, '2026-10-16')
  await diary('明天继续练习Vue。')
  data = await store.request({ method: 'GET', url: '/todo/list' }); assert.equal(data.records[0].effectiveDeadline, null)
})
test('旧版迁移只读不落盘，保留旧值及用户修改；首次写入保留不可覆盖v1备份', async () => {
  const { service, reopen } = await setup(); const state = await service.getState()
  const legacy = { ...state, version: 1, tasks: [{ id: 'old', title: '旧版手动改名', minutes: 45, date: '2026-10-16', startTime: '19:00', deadline: '2026-10-16', priority: 2, completed: false, edited: true, origin: 'ai', sources: [] }] }
  delete legacy.revision
  await fs.writeFile(service.statePath, JSON.stringify(legacy))
  const migrated = await reopen().getState(); assert.equal(migrated.tasks[0].legacyProtected, true); assert.equal(migrated.tasks[0].legacyDeadline, '2026-10-16'); assert.equal(migrated.tasks[0].deadline, null)
  assert.equal(JSON.parse(await fs.readFile(service.statePath)).version, 1)
  await reopen().savePreferences(pref); await reopen().savePreferences(pref)
  assert.equal(JSON.parse(await fs.readFile(service.statePath + '.v1-backup')).version, 1)
})
test('旧导入日期不会误报逾期，修改其他字段不等于确认日期', async () => {
  const { store } = await setup()
  await store.importLearningTask({ id: 'old', title: '旧导入', date: null, deadline: null, priority: 2, completed: false })
  const snapshot = await store.snapshot(); snapshot.todos[0].dueDate = '2026-10-14'; delete snapshot.todos[0].deadlineOrigin
  await fs.writeFile(path.join(store.directory, 'notes.json'), JSON.stringify(snapshot))
  let data = await store.request({ method: 'GET', url: '/todo/list' }); assert.equal(data.records[0].deadlineStatus, 'legacy')
  assert.equal((await store.request({ method: 'GET', url: '/todo/today' })).length, 0)
  await store.request({ method: 'PUT', url: '/todo/1', data: { content: '只改名', dueDate: '2026-10-14', priority: 2, expectedRevision: 0, operationId: 'edit-name' } })
  data = await store.request({ method: 'GET', url: '/todo/list' }); assert.equal(data.records[0].effectiveDeadline, null)
  await store.request({ method: 'PUT', url: '/todo/1', data: { content: '只改名', dueDate: '2026-10-14', priority: 2, confirmDeadline: true, expectedRevision: 1, operationId: 'confirm-deadline' } })
  data = await store.request({ method: 'GET', url: '/todo/list' }); assert.equal(data.records[0].effectiveDeadline, '2026-10-14')
})
test('排程不把未知占用算零，使用空隙且不安排到硬截止之后', () => {
  const fixed = { ...manual, id: 'fixed', date: '2026-10-16', startTime: '20:00', userFields: ['date', 'startTime'], actionVerified: true }
  let result = scheduleTasks([fixed, { ...manual, id: 'auto', edited: false, actionVerified: true }], pref, '2026-10-15')
  assert.equal(result.tasks[1].startTime, '19:00')
  result = scheduleTasks([{ ...fixed, minutes: null }, { ...manual, actionVerified: true }], { ...pref, planDays: 1 }, '2026-10-15')
  assert.equal(result.tasks[1].date, null); assert.match(result.warnings.join(''), /用时未定/)
  result = scheduleTasks([{ ...manual, deadline: '2026-10-15', actionVerified: true }], pref, '2026-10-15')
  assert.equal(result.tasks[0].date, null); assert.match(result.warnings.join(''), /截止前/)
})
test('备份两文件一致、清单无密钥并有完成清单；持续变化时不伪造成功', async () => {
  const { store, service } = await setup(); await service.saveTask(manual)
  const output = await backupPersonal(store, service, now)
  const manifest = JSON.parse(await fs.readFile(output.manifestPath))
  assert.equal(manifest.complete, true)
  assert.equal(JSON.parse(await fs.readFile(output.learningPath)).config.encryptedKey, '')
  for (const file of manifest.files) assert.equal(P.digest(JSON.parse(await fs.readFile(path.join(path.dirname(output.manifestPath), file.name)))), file.sha256)
  let n = 0
  await assert.rejects(backupPersonal({ snapshot: async () => ({ revision: ++n }) }, { snapshot: async () => ({ revision: ++n }) }), /频繁更新/)
})

test('名称前缀相同的不同模块不能互相获得硬截止', () => {
  const row = source('练习Vue Router必须明天完成，之后继续练习Vue。')
  assert.equal(validate(row).tasks[0].deadline, null)
})
test('取消发生在传输结束但提交前，结果仍不能写入', async () => {
  let release, started
  const ready = new Promise(resolve => { started = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const { service, diary } = await setup(async input => { if (!input.facts) { started(); await gate } })
  await diary(); const running = service.analyze(); await ready
  service.cancel(); release()
  await assert.rejects(running, /取消/)
  const state = await service.getState(); assert.equal(state.analysis, null); assert.equal(state.tasks.length, 0)
})
test('规划返回重复任务ID时拒绝采用，并保留提取清单', async () => {
  const { service, diary } = await setup(async input => {
    if (input.facts) return { review: '错误', suggestion: '错误', estimates: [{ taskId: input.tasks[0].taskId, minutes: 30 }, { taskId: input.tasks[0].taskId, minutes: 90 }] }
  })
  await diary(); await assert.rejects(service.analyze(), /重复引用/)
  assert.equal((await service.getState()).tasks.length, 1)
  assert.notEqual((await service.getState()).runs[0].validation?.planning, 'passed')
})
test('落盘入口再次检查来源，阻止检查与写入之间的失效窗口', async () => {
  const { service, diary, store } = await setup(); await diary()
  const state = await service.analyze()
  await diary('取消练习Vue。')
  await assert.rejects(store.importLearningTask(state.tasks[0]), /来源已变更/)
  assert.equal((await store.snapshot()).todos.length, 0)
})
test('跨天不会继续将昨天的分析视为当前结果', async () => {
  const { service, store, diary } = await setup(); await diary(); await service.analyze()
  const nextDay = createLearningService(path.dirname(service.statePath), { store, secureStorage: null, now: () => new Date(2026, 9, 16, 12) })
  assert.equal((await nextDay.getState()).analysis.stale, true)
  await assert.rejects(nextDay.replan(), /重新分析/)
})
test('删除后的同一来源任务不因增加关联日记而重新加入', async () => {
  const { service, diary } = await setup(); await diary()
  let state = await service.analyze(); await service.deleteTask({ id: state.tasks[0].id, taskRevision: state.tasks[0].taskRevision })
  await diary('明天继续练习Vue。', '2026-10-14')
  state = await service.analyze(); assert.equal(state.tasks.length, 0)
})
test('部分完成不是全部完成，不会错误删除剩余学习事项', () => {
  const task = validate(source('Vue部分完成。')).tasks[0]
  assert.equal(task.actionVerified, true)
})
test('同段落里的事后示例说明不能被截掉后作为真截止', () => {
  const row = source('练习Vue必须明天完成。这只是示例。')
  const task = validate(row).tasks[0]
  assert.equal(task.deadline, null); assert.equal(task.actionVerified, false)
})
test('旧版未编辑任务重新分析更新原条目，不因缺少新版关联字段重复创建', async () => {
  const { service, diary } = await setup(); await diary(); await service.analyze()
  const legacy = JSON.parse(await fs.readFile(service.statePath))
  legacy.version = 1; delete legacy.revision
  for (const task of legacy.tasks) for (const name of ['fields', 'userFields', 'subject', 'actionKind', 'originKey', 'actionVerified', 'manualTask']) delete task[name]
  const id = legacy.tasks[0].id
  await fs.writeFile(service.statePath, JSON.stringify(legacy))
  const state = await service.analyze()
  assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].id, id); assert.equal(state.tasks[0].actionVerified, true)
})
test('相对年份不能被换算成分析当年的错误截止；范围外补记不计入近期时长', () => {
  assert.equal(P.resolveDate('必须明年1月1日完成', '2026-12-31'), '2027-01-01')
  assert.equal(P.resolveDate('补记去年10月15日', '2026-10-16'), '2025-10-15')
  const facts = P.actualFacts({ sources: [source('补记去年10月15日，学习30分钟。')], from: '2026-10-09', to: '2026-10-15' })
  assert.equal(P.stats(facts).days, 0)
})
test('改名为另一个目标不能携带原目标截止，也不会在再分析时填回', async () => {
  const { service, diary } = await setup(); await diary('练习Vue必须明天完成。')
  let state = await service.analyze(); assert.equal(state.tasks[0].deadline, '2026-10-16')
  state = await service.saveTask({ ...state.tasks[0], title: '练习Python', changedFields: ['title'] })
  assert.equal(state.tasks[0].deadline, null); assert.equal(state.tasks[0].manualTask, true)
  state = await service.analyze(); assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].deadline, null); assert.equal(state.tasks[0].title, '练习Python')
})
test('明确采纳后的个人任务不再被模型降为未核验或重新填入截止', async () => {
  const { service, diary } = await setup(); await diary('随便看看Vue。')
  let state = await service.analyze(); assert.equal(state.tasks[0].actionVerified, false)
  state = await service.saveTask({ ...state.tasks[0], changedFields: [], adopt: true })
  state = await service.analyze(); assert.equal(state.tasks[0].actionVerified, true); assert.equal(state.tasks[0].manualTask, true); assert.equal(state.tasks[0].deadline, null)
})






