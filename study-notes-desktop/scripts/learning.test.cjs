const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService, scheduleTasks, planWarnings, sourceRows, validateConfig, recordedDuration } = require('../electron/learning')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
const now = () => new Date(2026, 9, 15, 12)
const secureStorage = { isEncryptionAvailable: () => true, encryptString: key => Buffer.from('protected:' + key), decryptString: buffer => buffer.toString().replace('protected:', '') }
const config = { baseUrl: 'https://example.test/v1', model: 'test-model', apiKey: 'test-only-not-a-real-key', maxTokens: 6000, temperature: 0.2, timeoutMs: 15000 }
const call = (store, method, url, data) => store.request({ method, url, data })
const manual = { title: '手动目标', minutes: 30, date: null, startTime: null, deadline: null, priority: 2 }
function extraction(input, question = false) {
  const source = input.sources.find(row => row.kind === 'diary') || input.sources[0]
  const sources = [{ kind: source.kind, id: source.id, quote: source.content }]
  return { facts: [{ text: '记录了半小时学习', minutes: 30, sources }], observations: [{ text: '近期记录主要是基础学习', uncertainty: '仅代表所选记录', sources }], tasks: [{ title: '继续学习 Vue', minutes: 30, deadline: null, priority: 2, sources }], directionQuestion: question ? { text: '接下来希望围绕哪个学习目标安排？', reason: '记录同时涉及网络和页面开发', sources, options: ['完成一个 Web 项目', '系统学习计算机网络', '继续探索，暂不固定方向'] } : null }
}
async function setup(mode = {}) {
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'learning-test-'))
  const store = createLocalStore(path.join(directory, 'personal'), { now })
  const calls = []
  const fetchImpl = mode.fetchImpl || (async (url, options) => {
    const body = JSON.parse(options.body), input = JSON.parse(body.messages[1].content)
    calls.push({ url, body, input })
    if (mode.error) return new Response('', { status: mode.error })
    let value
    if (input.action === 'connection_test') value = { ok: true }
    else if (input.facts) value = { review: '记录显示完成了基础学习，遗留任务待继续。', suggestion: '按目前的时间安排继续推进。', estimates: input.tasks.map(row => ({ taskId: row.taskId, minutes: 30 })) }
    else { value = extraction(input, mode.question); if (mode.invalidSource) value.facts[0].sources[0].id = 999; if (mode.invalidQuote) value.facts[0].sources[0].quote = '这句话不存在' }
    return new Response(JSON.stringify({ choices: [{ finish_reason: mode.truncated ? 'length' : 'stop', message: { content: mode.badJSON ? 'not json' : JSON.stringify(value) } }], usage: { total_tokens: 123 } }))
  })
  const reopen = () => createLearningService(path.join(directory, 'personal/learning'), { store, secureStorage, now, fetchImpl })
  const service = reopen()
  const diary = async (content = '今天学习 Vue 半小时，明天继续学习 Vue。' + (mode.question ? '今天也学习了计算机网络。' : '')) => call(store, 'POST', '/diary', { diaryDate: '2026-10-15', title: '学习记录', content, summary: '' })
  return { directory, store, calls, service, reopen, diary }
}

test('无 AI 配置时手动清单可以增改删、完成、重启读取和本地安排', async () => {
  const { service, reopen, calls } = await setup()
  let state = await service.saveTask(manual)
  const id = state.tasks[0].id
  state = await service.schedule()
  assert.equal(state.tasks[0].date, '2026-10-16'); assert.equal(state.tasks[0].startTime, '19:00')
  state = await service.saveTask({ ...manual, id, expectedTaskRevision: (await service.getState()).tasks.find(task => task.id === id).taskRevision, title: '修改后的目标', minutes: 45, date: '2026-10-17', startTime: '20:00' })
  assert.equal(state.tasks[0].endTime, '20:45')
  await service.toggleTask({ id, taskRevision: (await service.getState()).tasks.find(task => task.id === id).taskRevision, completed: !(await service.getState()).tasks.find(task => task.id === id).completed })
  assert.equal((await reopen().getState()).tasks[0].completed, true)
  await service.deleteTask({ id, taskRevision: (await service.getState()).tasks.find(task => task.id === id).taskRevision })
  assert.equal((await reopen().getState()).tasks.length, 0); assert.equal(calls.length, 0)
})
test('配置不向页面返回密钥；备份不含密钥，连接测试使用兼容格式', async () => {
  const { service, calls } = await setup()
  const value = await service.saveConfig(config)
  assert.equal(value.config.hasKey, true); assert.equal(value.config.encryptedKey, undefined); assert.equal(JSON.stringify(value).includes(config.apiKey), false)
  await service.testConnection()
  assert.equal(calls[0].url, 'https://example.test/v1/chat/completions')
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' })
  const backup = JSON.parse(await fs.readFile(await service.backup(), 'utf8'))
  assert.equal(backup.config.encryptedKey, ''); assert.equal(JSON.stringify(backup).includes(config.apiKey), false)
  await service.saveConfig({ ...config, apiKey: '', clearKey: true })
  assert.equal((await service.getState()).config.hasKey, false)
})
test('方向明确时自动提取、复盘和排程，不要求逐项确认', async () => {
  const { service, calls, diary } = await setup({ question: true })
  await diary(); await service.saveConfig(config)
  await service.savePreferences({ ...(await service.getState()).preferences, direction: '学习 Vue，完成个人博客' })
  const state = await service.analyze()
  assert.equal(calls.length, 2); assert.equal(state.pending, null)
  assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].date, '2026-10-16')
  assert.ok(state.analysis.review); assert.equal(state.analysis.facts[0].minutes, 30)
  assert.equal(state.runs[0].status, 'success'); assert.equal(state.runs[0].tokens, 246)
})
test('方向不明确时只问方向，重启保留问题，支持自由输入后继续', async () => {
  const { service, calls, diary, reopen } = await setup({ question: true })
  await diary(); await service.saveConfig(config)
  const pending = await service.analyze()
  assert.equal(calls.length, 1); assert.ok(pending.pending); assert.equal(pending.tasks.length, 1)
  const reopened = reopen(); assert.ok((await reopened.getState()).pending)
  const planned = await reopened.continueAnalysis({ direction: '学习 Vue，完成个人博客' })
  assert.equal(planned.pending, null); assert.equal(planned.preferences.direction, '学习 Vue，完成个人博客'); assert.ok(planned.analysis.review)
})
test('手动改名、时长、日期与完成状态不会被重新分析覆盖，也不会重复生成原任务', async () => {
  const { service, diary } = await setup()
  await diary(); await service.saveConfig(config)
  const initial = await service.analyze(); const id = initial.tasks[0].id
  await service.saveTask({ ...manual, id, expectedTaskRevision: (await service.getState()).tasks.find(task => task.id === id).taskRevision, title: '我的 Vue 练习', minutes: 45, date: '2026-10-18', startTime: '20:00' })
  let state = await service.analyze()
  assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].title, '我的 Vue 练习'); assert.equal(state.tasks[0].minutes, 45); assert.equal(state.tasks[0].date, '2026-10-18')
  await service.toggleTask({ id, taskRevision: (await service.getState()).tasks.find(task => task.id === id).taskRevision, completed: !(await service.getState()).tasks.find(task => task.id === id).completed }); state = await service.analyze(); assert.equal(state.tasks[0].completed, true); assert.equal(state.tasks.length, 1)
})
test('未完成待办强制参与提取，采用真实截止日期；已完成任务不会重复加入', async () => {
  const { service, diary, store } = await setup()
  await diary(); await call(store, 'POST', '/todo', { content: '读完网络协议', priority: 1, dueDate: '2026-10-16', operationId: 'create-network' }); await service.saveConfig(config)
  const state = await service.analyze()
  const fromTodo = state.tasks.find(task => task.sourceTodoId)
  assert.equal(fromTodo.title, '读完网络协议'); assert.equal(fromTodo.deadline, '2026-10-16'); assert.equal(fromTodo.imported, true)
})
test('引用不存在的来源或虚构原文时拒绝采用，原有清单仍保留', async () => {
  for (const mode of [{ invalidSource: true }, { invalidQuote: true }]) {
    const { service, diary } = await setup(mode)
    await diary(); await service.saveConfig(config); await service.saveTask(manual)
    await assert.rejects(service.analyze(), /不存在|原文不符/)
    const state = await service.getState(); assert.equal(state.tasks.length, 1); assert.equal(state.analysis, null); assert.equal(state.runs[0].status, 'error')
  }
})
test('修改或删除日记使旧依据失效，阻止旧结果继续规划；重新分析更新来源', async () => {
  const { service, diary, store } = await setup()
  await diary(); await service.saveConfig(config); await service.analyze()
  await diary('今天学习 Vue 半小时，下一次继续学习 Vue。')
  assert.equal((await service.getState()).analysis.stale, true)
  await assert.rejects(service.replan(), /已修改/)
  let state = await service.analyze(); assert.equal(state.analysis.stale, false); assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].stale, false)
  const snapshot = await store.snapshot(); await call(store, 'DELETE', '/diary/' + snapshot.diaries[0].id)
  state = await service.getState(); assert.equal(state.tasks[0].stale, true)
  await assert.rejects(service.importTask({ id: state.tasks[0].id }), /来源已变更/)
})
test('待办导入在并发与重试下不重复创建', async () => {
  const { service, store } = await setup()
  const state = await service.saveTask(manual); const id = state.tasks[0].id
  await Promise.all(Array.from({ length: 15 }, () => service.importTask({ id })))
  assert.equal((await store.snapshot()).todos.length, 1)
  assert.equal((await service.getState()).tasks[0].imported, true)
})
test('接口错误、截断、非法 JSON 都保留已保存的任务', async () => {
  for (const mode of [{ error: 401 }, { error: 429 }, { error: 500 }, { truncated: true }, { badJSON: true }]) {
    const { service, diary } = await setup(mode)
    await diary(); await service.saveConfig(config); await service.saveTask(manual)
    await assert.rejects(service.analyze())
    assert.equal((await service.getState()).tasks[0].title, manual.title)
  }
})
test('分析可取消，取消后保留任务并允许后续操作', async () => {
  let started
  const ready = new Promise(resolve => { started = resolve })
  const { service, diary } = await setup({ fetchImpl: async (url, options) => new Promise((resolve, reject) => { started(); options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }) }) })
  await diary(); await service.saveConfig(config); await service.saveTask(manual)
  const running = service.analyze(); await ready
  assert.equal((await service.getState()).active.stage, 'extracting')
  await assert.rejects(service.savePreferences((await service.getState()).preferences), /正在分析/)
  service.cancel(); await assert.rejects(running, /取消/)
  assert.equal((await service.getState()).runs[0].status, 'cancelled')
  await service.saveTask({ ...manual, title: '取消后仍可保存' })
})
test('排程保留固定安排、限制容量、不重叠、超额留在清单并报告冲突', () => {
  const preferences = { planDays: 1, dailyMinutes: 60, windowStart: '19:00', windowEnd: '21:00' }
  const tasks = [
    { id: 'fixed', title: '固定任务', edited: true, completed: false, date: '2026-10-16', startTime: '19:00', minutes: 30, priority: 2 },
    { id: 'a', title: '任务A', edited: false, completed: false, minutes: 30, priority: 2, deadline: '2026-10-16' },
    { id: 'b', title: '任务B', edited: false, completed: false, minutes: 30, priority: 2 }
  ]
  const result = scheduleTasks(tasks, preferences, '2026-10-15')
  assert.equal(result.tasks[0].startTime, '19:00'); assert.equal(result.tasks[1].startTime, '19:40'); assert.equal(result.tasks[2].date, null); assert.equal(result.warnings.length, 1)
  assert.match(planWarnings(result.tasks.map(task => task.id === 'a' ? { ...task, deadline: '2026-10-15' } : task), preferences).join(''), /晚于截止/)
  const collision = [{ ...result.tasks[0], minutes: 60 }, { ...result.tasks[1], startTime: '19:10', minutes: 30 }]
  const warnings = planWarnings(collision, preferences).join(''); assert.match(warnings, /重叠/); assert.match(warnings, /每日上限/)
})
test('输入限制日期范围和字符量，配置拒绝远端明文 HTTP', () => {
  const snapshot = { diaries: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, diaryDate: `2026-10-${String(i + 1).padStart(2, '0')}`, title: '长记录', content: '字'.repeat(20000), summary: '' })), todos: [] }
  const result = sourceRows(snapshot, { lookbackDays: 7 }, '2026-10-15')
  assert.equal(result.from, '2026-10-09'); assert.equal(result.truncated, true); assert.ok(result.sources.reduce((sum, row) => sum + row.content.length, 0) <= 60000)
  assert.throws(() => validateConfig({ ...config, baseUrl: 'http://example.test/v1' }), /HTTPS/)
  assert.equal(validateConfig({ ...config, baseUrl: 'http://127.0.0.1:8000/v1' }).model, config.model)
})
test('学习时长只统计明确日期，重复同日去重、冲突排除、未知不算零', () => {
  const fact = (date, minutes) => ({ minutes, eventDate: date, kind: 'actual_duration', verification: 'rule_supported', sources: [{ kind: 'diary', date }] })
  assert.deepEqual(recordedDuration([fact('2026-10-13', 30), fact('2026-10-14', 30), fact('2026-10-15', null)]), { minutes: 30, days: 2, conflictingDays: 0 })
  assert.deepEqual(recordedDuration([fact('2026-10-13', 30), fact('2026-10-13', 30), fact('2026-10-14', 60), fact('2026-10-14', 20)]), { minutes: 30, days: 1, conflictingDays: 1 })
  assert.deepEqual(recordedDuration([fact('2026-10-15', 0)]), { minutes: 0, days: 1, conflictingDays: 0 })
})
test('手动学习上限不会被记录时长覆盖，删除的 AI 建议不会重新加入', async () => {
  const { service, diary } = await setup(); await diary(); await service.saveConfig(config)
  await service.savePreferences({ ...(await service.getState()).preferences, dailyMinutes: 45, useRecordedMinutes: false })
  let state = await service.analyze(); assert.equal(state.preferences.dailyMinutes, 45)
  await service.deleteTask({ id: state.tasks[0].id, taskRevision: state.tasks[0].taskRevision }); state = await service.analyze(); assert.equal(state.tasks.length, 0)
})
test('由清单导入的待办副本不会再次生成为重复学习任务', async () => {
  const { service, diary } = await setup(); await diary(); await service.saveConfig(config)
  let state = await service.saveTask(manual); const id = state.tasks[0].id
  await service.importTask({ id }); await service.toggleTask({ id, taskRevision: (await service.getState()).tasks.find(task => task.id === id).taskRevision, completed: !(await service.getState()).tasks.find(task => task.id === id).completed })
  state = await service.analyze()
  assert.equal(state.tasks.filter(task => task.title === manual.title).length, 1)
  assert.equal(state.tasks.find(task => task.id === id).completed, true)
})
test('日记与待办中的同名目标合并，保留待办的真实截止日期', async () => {
  const { service, store, diary } = await setup(); await diary(); await service.saveConfig(config)
  await call(store, 'POST', '/todo', { content: '继续学习 Vue', priority: 1, dueDate: '2026-10-16', operationId: 'create-vue' })
  const state = await service.analyze(); assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].deadline, '2026-10-16'); assert.equal(state.tasks[0].imported, true)
})
test('本机兼容模型可不填密钥，远端模型仍要求密钥', async () => {
  const { service } = await setup()
  await service.saveConfig({ ...config, baseUrl: 'http://127.0.0.1:8000/v1', apiKey: '' })
  assert.equal((await service.getState()).config.ready, true); await service.testConnection()
  await service.saveConfig({ ...config, apiKey: '' })
  assert.equal((await service.getState()).config.ready, false); await assert.rejects(service.testConnection(), /API Key/)
})
test('重复保存相同日记不使分析失效；等待方向时真实修改会拒绝旧规划', async () => {
  const { service, diary } = await setup({ question: true }); await diary(); await service.saveConfig(config); await service.analyze()
  await diary(); assert.equal((await service.getState()).analysis.stale, false)
  await diary('新的学习安排。'); await assert.rejects(service.continueAnalysis({ direction: '学习 Web' }), /已修改/)
  assert.ok((await service.getState()).pending)
})
test('损坏的学习清单不被覆盖；清单文件缺失但备份仍在时停止写入', async () => {
  const { service } = await setup(); await service.saveTask(manual)
  await fs.writeFile(service.statePath, '{ broken', 'utf8')
  await assert.rejects(service.saveTask(manual), /无法读取/)
  assert.equal(await fs.readFile(service.statePath, 'utf8'), '{ broken')
  await fs.writeFile(service.statePath + '.previous', '{}'); await fs.unlink(service.statePath)
  await assert.rejects(service.saveTask(manual), /主文件缺失/)
})
