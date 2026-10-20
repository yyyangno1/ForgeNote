const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { prepareRestoreCandidate } = require('../electron/restore-candidate')
const { validateBackupStates, loadBackupInput } = require('../electron/restore-input')
const { createDataCoordinator } = require('../electron/data-coordinator')
const { backupPersonal } = require('../electron/backup')
const policy = require('../electron/learning-policy')
const { makeCorpus, digest, anchor } = require('./m1-fixtures.cjs')
const clone = value => JSON.parse(JSON.stringify(value))
function fixture(content = '今天学习了30分钟。明天学习Vue。', date = anchor) {
  const pair = makeCorpus({ scale: 'empty' })
  pair.notes.diaries.push({ id: 1, diaryDate: date, title: '合成记录', content, summary: '', createTime: date + 'T04:00:00.000Z', updateTime: date + 'T04:00:00.000Z' }); pair.notes.nextIds.diary = 2
  return pair
}
function source(pair, id = 1) {
  const row = pair.notes.diaries.find(row => row.id === id)
  return { kind: 'diary', id, date: row.diaryDate, title: row.title, content: row.title + '\n' + row.content + '\n' + row.summary, revision: policy.sourceRevision(row, 'diary'), truncated: false }
}
function ref(pair, quote, id = 1) { const s = source(pair, id); return policy.reference(s, quote || pair.notes.diaries.find(row => row.id === id).content) }
function task(pair, change = {}) {
  const row = { id: 'ai-task', title: '学习Vue', minutes: 30, date: '2026-10-18', startTime: '19:00', endTime: '19:30', deadline: null, priority: 2, completed: false, edited: false, manualTask: false, actionVerified: true, fields: { title: policy.field('record'), minutes: policy.field('estimate', 'suggested'), deadline: policy.field('unknown', 'unknown') }, userFields: [], sources: [ref(pair)], sourceTodoId: null, taskRevision: 7, origin: 'ai', ...change }
  pair.learning.tasks.push(row); return row
}
function analysis(pair, change = {}) {
  const row = { id: 'historic', time: '2026-10-17T04:00:00.000Z', from: anchor, to: anchor, facts: [], observations: [], inputSources: [source(pair)], fingerprint: 'FORGED-HISTORY-FINGERPRINT', recordedDuration: { days: 7, minutes: 888 }, review: 'FORGED-PERSONALITY-JUDGEMENT', suggestion: 'FORGED-AUTO-PLAN', supplement: 'USER-SUPPLEMENT', ...change }
  pair.learning.analysis = row; return row
}
function check(pair) {
  const before = digest(pair), result = prepareRestoreCandidate(pair)
  assert.equal(digest(pair), before); validateBackupStates(result.notes, result.learning)
  const again = prepareRestoreCandidate(result)
  assert.equal(digest(again.notes), digest(result.notes), 'notes conversion is idempotent'); assert.equal(digest(again.learning), digest(result.learning), 'learning conversion is idempotent')
  return result
}
for (const [scale, seed] of [['empty', 101], ['small', 101], ['long', 101], ['target', 101], ['target', 202], ['target', 303]]) test('候选纯转换/校验/幂等和人工任务保留：' + scale + '/' + seed, () => {
  const pair = makeCorpus({ scale, seed }), result = check(pair)
  assert.equal(digest(result.notes), digest(pair.notes)); assert.equal(digest(result.learning.tasks), digest(pair.learning.tasks), 'manual tasks are unchanged')
  assert.deepEqual(result.learning.receipts, pair.learning.receipts); assert.equal(result.learning.config.model, '')
})
test('排除备份Key/提供商/pending，摘要无端点/凭据/标题/正文哨兵', () => {
  const pair = fixture('PRIVATE-BODY-SENTINEL'), config = pair.learning.config
  Object.assign(config, { baseUrl: 'https://private-provider.invalid/v1', model: 'PRIVATE-MODEL-SENTINEL', encryptedKey: 'PRIVATE-KEY-SENTINEL', credentialOrigin: 'https://private-provider.invalid' })
  pair.learning.pending = { question: { text: 'PRIVATE-QUESTION', options: ['A', 'B'] } }
  task(pair, { title: 'PRIVATE-TASK-SENTINEL', manualTask: true })
  const result = check(pair), summary = JSON.stringify(result.summary)
  assert.equal(result.learning.config.encryptedKey, ''); assert.equal(result.learning.config.model, ''); assert.equal(result.learning.config.credentialOrigin, null)
  assert.equal(result.learning.config.baseUrl, 'https://api.deepseek.com/v1'); assert.equal(result.learning.pending, null)
  assert.equal(result.summary.credentialExcluded, true); assert.equal(result.summary.pendingDiscarded, true)
  for (const value of ['PRIVATE-', 'private-provider', 'https:', 'apiKey', 'encryptedKey', 'manifestPath']) assert.equal(summary.includes(value), false)
})
test('活动/等待运行转interrupted，已有成功/取消/未知用量保留，不捏造结束时间', () => {
  const pair = fixture()
  pair.learning.runs = ['running', 'awaiting_direction', 'success', 'error', 'cancelled', 'interrupted', 'insufficient_evidence'].map((status, i) => ({ id: 'run-' + i, status, stage: 'extracting', time: '2026-10-16T04:00:00.000Z', durationMs: i, tokens: i % 2 ? 0 : null, calls: 1, model: 'historical-model', sourceCount: 1, error: '' }))
  const result = check(pair)
  assert.deepEqual(result.learning.runs.map(run => run.status), ['interrupted', 'interrupted', 'success', 'error', 'cancelled', 'interrupted', 'insufficient_evidence'])
  for (let i = 0; i < pair.learning.runs.length; i++) {
    const run = result.learning.runs[i], old = pair.learning.runs[i]
    for (const key of ['time', 'durationMs', 'tokens', 'calls', 'model']) assert.equal(run[key], old[key])
    assert.equal(Object.hasOwn(run, 'endedAt'), false)
  }
})
for (const content of ['明天学习Vue。', '我计划明天学习Vue。']) test('正确本人行动可以核验，旧自动排程转为建议：' + content, () => {
  const pair = fixture(content); task(pair)
  const t = check(pair).learning.tasks[0]
  assert.equal(t.actionVerified, true); assert.equal(t.date, null); assert.equal(t.startTime, null); assert.equal(t.suggestedDate, '2026-10-18')
  assert.equal(t.fields.minutes.status, 'suggested'); assert.equal(t.taskRevision, 7)
})
for (const content of ['小王明天学习Vue。', '我希望明天学习Vue。', '今天已经完成学习Vue。', '取消学习Vue。', '项目A明天学习Vue。项目B明天学习Vue。']) test('旧actionVerified不能把非待进行本人事项升级：' + content, () => {
  const pair = fixture(content); task(pair, { deadline: '2026-10-19' })
  const t = check(pair).learning.tasks[0]
  assert.equal(t.actionVerified, false); assert.equal(t.deadline, null); assert.equal(t.legacyDeadline, '2026-10-19'); assert.equal(t.completed, false)
})
test('无引用/假引用/修改或删除来源均不采用旧核验，并且不保留旧引文正文', () => {
  for (const mode of ['none', 'quote', 'changed', 'deleted']) {
    const pair = fixture('明天学习Vue。'), t = task(pair)
    if (mode === 'none') t.sources = []
    if (mode === 'quote') t.sources[0].quote = 'OLD-FAKE-QUOTE'
    if (mode === 'changed') pair.notes.diaries[0].content = 'NEW-CONTENT'
    if (mode === 'deleted') pair.notes.diaries = []
    const result = check(pair).learning.tasks[0]
    assert.equal(result.actionVerified, false); assert.equal(JSON.stringify(result.sources).includes('OLD-FAKE-QUOTE'), false)
    if (['changed', 'deleted'].includes(mode)) assert.equal(JSON.stringify(result.sources).includes('明天学习Vue'), false)
  }
})
test('人工采纳任务/人工字段与历史完成取消、未知分钟保留，不用当前时间补历史', () => {
  const pair = fixture('今天已经完成学习Vue。')
  const manual = task(pair, { id: 'manual', manualTask: true, minutes: null, completed: true, closedReason: 'cancelled', userFields: ['title', 'minutes', 'date', 'startTime', 'deadline', 'completed'], deadline: '2026-10-20' })
  manual.startTime = null; manual.endTime = null
  const edited = task(pair, { id: 'edited', minutes: null, deadline: '2026-10-21', completed: true, fields: { title: policy.field('user'), deadline: policy.field('user'), minutes: policy.field('user'), completed: policy.field('user') }, userFields: ['title', 'minutes', 'deadline', 'completed'] })
  const result = check(pair).learning.tasks
  for (const key of ['title', 'minutes', 'date', 'deadline', 'completed', 'closedReason', 'taskRevision']) assert.equal(result[0][key], manual[key])
  for (const key of ['title', 'minutes', 'deadline', 'completed', 'taskRevision']) assert.equal(result[1][key], edited[key])
  assert.equal(result.some(row => Object.hasOwn(row, 'completedAt')), false)
})
test('用户只改时刻时保留日期依赖；坏人工跨午夜明确拒绝，不悄悄修复', () => {
  const pair = fixture('小王明天学习Vue。'); task(pair, { userFields: ['startTime'], fields: { startTime: policy.field('user') } })
  const t = check(pair).learning.tasks[0]; assert.equal(t.date, '2026-10-18'); assert.equal(t.startTime, '19:00'); assert.equal(t.actionVerified, false)
  for (const manualTask of [true, false]) {
    const bad = fixture(); task(bad, { manualTask, startTime: '23:30', endTime: null, minutes: 60 })
    const before = digest(bad); assert.throws(() => prepareRestoreCandidate(bad), /跨午夜/); assert.equal(digest(bad), before)
  }
})
test('v1人工与旧已编辑保护沿用迁移，不虚构已确认字段', () => {
  const pair = fixture(); pair.learning.version = 1; pair.learning.revision = undefined
  const t = task(pair, { edited: true, origin: 'ai', deadline: '2026-10-20' }); delete t.fields; delete t.userFields
  const m = clone(t); Object.assign(m, { id: 'manual-v1', origin: 'manual', sources: [], minutes: null }); pair.learning.tasks.push(m)
  const result = check(pair).learning.tasks
  assert.equal(result[0].legacyProtected, true); assert.equal(result[0].deadline, null); assert.equal(result[0].legacyDeadline, '2026-10-20'); assert.equal(result[0].actionVerified, false); assert.deepEqual(result[0].userFields, [])
  assert.equal(result[1].manualTask, true); assert.equal(result[1].minutes, null); assert.equal(result[1].deadline, '2026-10-20')
})
test('结构化todo仅接受正确同版未完成引用，不借同名任务复活已完成事项', () => {
  for (const mode of ['correct', 'completed', 'wrong-id', 'wrong-title']) {
    const pair = fixture(); pair.notes.todos = [{ id: 1, content: '学习Vue', priority: 2, status: mode === 'completed' ? 1 : 0, dueDate: '2026-10-20', deadlineOrigin: 'user' }]; pair.notes.nextIds.todo = 2
    const todo = pair.notes.todos[0], s = { kind: 'todo', id: 1, title: todo.content, content: todo.content, date: todo.dueDate, revision: policy.sourceRevision(todo, 'todo') }
    task(pair, { sourceTodoId: mode === 'wrong-id' ? 2 : 1, title: mode === 'wrong-title' ? '学习React' : '学习Vue', sources: [policy.reference(s, s.content)], deadline: '2026-10-20' })
    assert.equal(check(pair).learning.tasks[0].actionVerified, mode === 'correct')
  }
})
test('人工截止不改；记录派生截止按语义重核，不把原数值当硬截止', () => {
  const pair = fixture('学习Vue必须2026-10-20完成。'), evidence = ref(pair)
  pair.notes.todos = [
    { id: 1, content: '学习Vue', dueDate: '2026-10-20', priority: 2, status: 0, deadlineOrigin: 'record', deadlineEvidence: evidence },
    { id: 2, content: '学习React', dueDate: '2026-10-20', priority: 2, status: 0, deadlineOrigin: 'record', deadlineEvidence: evidence },
    { id: 3, content: '自己设置', dueDate: '2026-10-21', priority: 2, status: 0, deadlineOrigin: 'user' }
  ]; pair.notes.nextIds.todo = 4
  const result = check(pair)
  assert.equal(policy.deadlineInfo(result.notes.todos[0], result.notes).value, '2026-10-20')
  assert.equal(result.notes.todos[1].dueDate, '2026-10-20'); assert.equal(policy.deadlineInfo(result.notes.todos[1], result.notes).value, null)
  assert.deepEqual(result.notes.todos[2], pair.notes.todos[2])
  task(pair, { deadline: '2026-10-20' }); assert.equal(check(pair).learning.tasks[0].deadline, '2026-10-20')
})
test('派生身份按标题/原文重建，伪主题/项目/关联键不能接管其他事项', () => {
  const pair = fixture('项目A明天学习Vue。')
  task(pair, { subject: 'react', actionKind: 'review', projectScope: '项目b', originKey: 'todo:999', aiIdentity: 'FORGED-IDENTITY', explicitRestart: true })
  const restored = check(pair).learning.tasks[0]
  assert.equal(restored.subject, policy.subjectOf(restored.title)); assert.equal(restored.actionKind, policy.actionKind(restored.title)); assert.equal(restored.projectScope, '项目a'); assert.equal(restored.explicitRestart, false)
  assert.equal(restored.aiIdentity, policy.taskKey(restored)); assert.equal(restored.originKey, restored.aiIdentity); assert.equal(restored.actionVerified, true)
})
test('完成后普通同名不自动重开，原文明确重新开始才有新尝试', () => {
  for (const [content, expected] of [['今天已经完成学习Vue。明天学习Vue。', false], ['今天已经完成学习Vue。明天重新开始学习Vue。', true]]) {
    const pair = fixture(content); task(pair)
    const restored = check(pair).learning.tasks[0]
    assert.equal(restored.actionVerified, expected); assert.equal(restored.explicitRestart, expected)
  }
})
test('共享来源引用使用半开区间，第二句不能误绑定前句完成/主体/日期', () => {
  for (const [content, quote] of [['已完成Vue。明天学习React。', '明天学习React。'], ['小王学Vue。我要学React。', '我要学React。'], ['今天学Vue。\n明天学React。', '明天学React。'], ['今天学Vue，明天学React。', '明天学React。']]) {
    const source = { kind: 'diary', id: 1, date: anchor, title: '', content, revision: 'synthetic' }
    const reference = policy.reference(source, quote)
    assert.equal(reference.quote.includes(quote), true); assert.equal(content.slice(reference.start, reference.end), reference.quote)
    if (!content.includes('，')) assert.equal(reference.quote.startsWith('明天') || reference.quote.startsWith('我要'), true)
  }
})
test('历史分析忽略缓存正文/自评/模型人格判断，按原文重算30分钟并保留用户补充', () => {
  const pair = fixture(), a = analysis(pair)
  a.inputSources[0].content = 'FORGED-CACHED-30HOURS'; a.facts = [{ text: 'FORGED-1200-MINUTES', minutes: 1200, verification: 'rule_supported', kind: 'actual_duration', eventDate: anchor, sources: [ref(pair)] }]
  a.observations = [{ text: 'FORGED-LAZY-JUDGEMENT', uncertainty: 'FORGED-CERTAIN', sources: [ref(pair)] }]
  const result = check(pair), restored = result.learning.analysis
  assert.equal(restored.recordedDuration.minutes, 30); assert.equal(restored.facts[0].minutes, 30); assert.equal(restored.fingerprint, null); assert.equal(restored.supplement, 'USER-SUPPLEMENT')
  assert.equal(JSON.stringify(restored).includes('FORGED'), false); assert.equal(restored.restoreHistorical, true)
})
test('规则中零分钟与未知不混淆，愿望/他人/近似时长不升级', () => {
  for (const [content, expected] of [['今天学习0分钟。', 0], ['今天没写学习时间。', null], ['小王今天学习30分钟。', null], ['我希望每天学习30分钟。', null], ['今天大概学习30分钟。', null]]) {
    const pair = fixture(content); analysis(pair)
    assert.equal(check(pair).learning.analysis.recordedDuration.minutes, expected)
  }
})
test('分析来源过期/删除/引用造假或无有效日期范围时不保留虚假事实与旧正文', () => {
  for (const mode of ['changed', 'deleted', 'quote', 'range']) {
    const pair = fixture(), a = analysis(pair); a.facts = [{ text: 'FAKE-FACT', minutes: 999, sources: [ref(pair)] }]
    if (mode === 'changed') pair.notes.diaries[0].content = 'NEW-PRIVATE'
    if (mode === 'deleted') pair.notes.diaries = []
    if (mode === 'quote') a.facts[0].sources[0].quote = 'FAKE-QUOTE'
    if (mode === 'range') a.from = 'not-a-date'
    const restored = check(pair).learning.analysis
    assert.equal(JSON.stringify(restored).includes('FAKE-'), false)
    if (mode !== 'quote') { assert.deepEqual(restored.facts, []); assert.deepEqual(restored.inputSources, []); assert.equal(restored.recordedDuration.minutes, null) }
  }
})
test('分析有效摘录保留但未知时长不猜，历史时间缺失不补现在', () => {
  const pair = fixture('我今天阅读了Vue文档。'), a = analysis(pair, { time: undefined })
  a.facts = [{ text: 'UNTRUSTED-PARAPHRASE', minutes: 300, sources: [ref(pair)] }]
  const result = check(pair).learning.analysis
  assert.equal(result.time, null); assert.equal(result.facts.length, 1); assert.equal(result.facts[0].minutes, null); assert.equal(result.facts[0].verification, 'verbatim'); assert.equal(result.facts[0].text.includes('Vue文档'), true)
})
test('长文/重复来源按引用正文预算截断，不通过重复引用放大模型上下文', () => {
  const pair = makeCorpus({ scale: 'small' })
  for (const row of pair.notes.diaries) row.content = 'x'.repeat(20000)
  const sources = pair.notes.diaries.map(row => source(pair, row.id)); analysis(pair, { from: pair.notes.diaries[0].diaryDate, to: anchor, inputSources: [...sources, ...sources] })
  const result = check(pair)
  assert.ok(result.learning.analysis.inputSources.reduce((sum, source) => sum + source.content.length, 0) <= 60000)
  assert.equal(new Set(result.learning.analysis.inputSources.map(s => s.id)).size, result.learning.analysis.inputSources.length)
  assert.equal(result.summary.analysisTruncated, true); assert.equal(result.learning.analysis.recordedDuration.minutes, null)
})
test('转换取消和非法Schema均保留输入，不产生半候选', () => {
  const pair = fixture(); task(pair); const before = digest(pair); let checks = 0
  assert.throws(() => prepareRestoreCandidate(pair, { assertCurrent: () => { if (++checks === 3) throw Error('Synthetic cancellation') } }), /cancellation/)
  assert.equal(digest(pair), before)
  const bad = clone(pair); bad.learning.tasks[0].actionVerified = 'true'; assert.throws(() => prepareRestoreCandidate(bad), /校验失败/)
})
test('纯转换不能悄悄忽略异步guard Promise或其拒绝', async () => {
  const pair = fixture(), before = digest(pair)
  for (const assertCurrent of [async () => {}, async () => { throw Error('Synthetic async revoked') }]) assert.throws(() => prepareRestoreCandidate(pair, { assertCurrent }), /同步取消检查/)
  await new Promise(resolve => setImmediate(resolve)); assert.equal(digest(pair), before)
})
test('候选→真实受控提交→新服务读取→完整备份→再次载入转换，无网络/凭据启用', async () => {
  const artifacts = path.resolve(__dirname, '../ui-artifacts'); await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-candidate-roundtrip-'))
  await fs.writeFile(path.join(root, 'active.json'), '{BAD-POINTER')
  const input = fixture(); task(input); analysis(input); input.learning.runs = [{ id: 'old-run', time: '2026-10-16T04:00:00.000Z', status: 'running', stage: 'extracting', durationMs: 0, tokens: null }]
  const candidate = check(input); let networkCalls = 0
  const c = await createDataCoordinator(root, { learningOptions: { fetchImpl: async () => { networkCalls++; throw Error('No network allowed') } } })
  await c.withMaintenance(c.session(), async ({ repository, assertCurrent }) => {
    const permit = await repository.preserveForRestore({ assertCurrent }), staged = await repository.stageRecovery(candidate, permit.token)
    return repository.commit(staged.token, { assertCurrent })
  })
  const state = await c.invoke(c.session(), 'learning', 'getState')
  assert.equal(state.config.hasKey, false); assert.equal(state.config.ready, false); assert.equal(state.runs[0].status, 'interrupted'); assert.equal(state.analysis.stale, true)
  await assert.rejects(c.invoke(c.session(), 'learning', 'replan'), /重新分析/)
  const backup = await c.perform(c.session(), ({ store, learning }) => backupPersonal(store, learning))
  const loaded = await loadBackupInput(backup.manifestPath || backup.filePath)
  const again = prepareRestoreCandidate(loaded)
  assert.equal(again.learning.runs.find(run => run.id === 'old-run').status, 'interrupted'); assert.equal(again.learning.config.encryptedKey, ''); assert.equal(networkCalls, 0)
  const manifestPath = backup.manifestPath || backup.filePath
  assert.equal(path.relative(root, manifestPath).startsWith('..'), false)
  assert.equal(await fs.readFile(manifestPath, 'utf8').then(Boolean), true)
})
