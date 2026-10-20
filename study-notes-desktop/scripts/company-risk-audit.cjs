// Historical pre-fix diagnostic, not a current acceptance runner (its old mutation contract predates CAS).
// Current assertions: node --test scripts/guarded.test.cjs. Retain original JSON as baseline evidence.
// Synthetic fixtures, mocked transport, isolated disk. No production data or API keys.
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createLocalStore } = require('../electron/local-store')
const L = require('../electron/learning')
const P = require('../electron/learning-policy')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
const findings = []
const now = () => new Date(2026, 9, 15, 12)
const preferences = { direction: '学习Vue', lookbackDays: 7, planDays: 3, dailyMinutes: 60, useRecordedMinutes: false, windowStart: '19:00', windowEnd: '22:00' }
const manual = { title: '审计个人任务', minutes: 30, date: '2026-10-16', startTime: '19:00', deadline: null, priority: 2 }
const source = (content, id = 1, date = '2026-10-15') => ({ kind: 'diary', id, date, title: '', content, revision: 'synthetic' })
const reference = row => ({ kind: row.kind, id: row.id, quote: row.content })
const extraction = (row, overrides = {}) => ({ facts: [], observations: [], tasks: [{ title: '练习Vue', minutes: 30, deadline: null, priority: 2, sources: [reference(row)] }], directionQuestion: null, ...overrides })
const validate = (row, value = extraction(row)) => L.validateExtraction(value, { sources: [row], completedTitles: [], from: '2026-10-09', to: '2026-10-15' }, '学习Vue')
const add = (id, risks, issue, expected, actual, gapObserved) => findings.push({ id, risks, issue, expected, actual, gapObserved })
let directory
async function setup(mode = {}) {
  const folder = await fs.mkdtemp(path.join(directory, 'case-'))
  const store = createLocalStore(path.join(folder, 'personal'), { now })
  const calls = []
  const secureStorage = { isEncryptionAvailable: () => true, encryptString: () => Buffer.from('synthetic-ciphertext'), decryptString: () => 'synthetic-fake-key-not-real' }
  const fetchImpl = async (url, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content)
    calls.push({ host: new URL(url).hostname, hasAuthorization: Boolean(options.headers.Authorization) })
    if (mode.wait) await mode.wait(input)
    const value = input.action === 'connection_test' ? { ok: true } : input.facts ? { review: '', suggestion: '', estimates: input.tasks.map(task => ({ taskId: task.taskId, minutes: 30 })) } : extraction(input.sources.find(row => row.kind === 'diary'), mode.emptyBusiness ? { facts: [], observations: [], tasks: [] } : {})
    return new Response(JSON.stringify({ choices: [{ finish_reason: mode.finishReason || 'stop', message: { content: mode.emptyContent ? '' : JSON.stringify(value) } }] }))
  }
  const service = L.createLearningService(path.join(folder, 'personal/learning'), { store, secureStorage, now, fetchImpl })
  await service.saveConfig({ ...(await service.getState()).config, baseUrl: 'http://127.0.0.1:8000/v1', model: 'audit-fixture', apiKey: '' })
  await service.savePreferences({ ...preferences, lookbackDays: mode.lookbackDays || 7 })
  const diary = (content = '明天练习Vue。', date = '2026-10-15') => store.request({ method: 'POST', url: '/diary', data: { diaryDate: date, title: '', content, summary: '' } })
  return { store, service, calls, diary }
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  directory = await fs.mkdtemp(path.join(artifacts, 'company-risk-audit-'))

  const other = source('小王明天练习Vue。')
  const foreign = validate(other).tasks[0]
  const foreignPlan = L.scheduleTasks([{ ...foreign, id: 'foreign', completed: false, edited: false }], preferences, '2026-10-15')
  add('A01', [5, 6], '他人的任务被核验并自动排入草案', '非本人事项不作为本人可执行任务', { verified: foreign.actionVerified, date: foreignPlan.tasks[0].date }, foreign.actionVerified && Boolean(foreignPlan.tasks[0].date))

  const otherTime = P.stats(P.actualFacts({ sources: [source('小王今天学习30分钟。')], from: '2026-10-09', to: '2026-10-15' }))
  add('A02', [5, 6], '他人学习时长成为本人的统计依据', '本人实际时长保持未知', otherTime, otherTime.minutes === 30)

  const wish = validate(source('我希望明天练习Vue。')).tasks[0]
  add('A03', [5], '愿望缺少独立类型，直接成为已核验待进行任务', '区分愿望候选和明确待办；不要求逐项问答', { verified: wish.actionVerified, intentType: wish.intentType || null, deadline: wish.deadline }, wish.actionVerified && !wish.intentType)

  const week = validate(source('练习Vue必须下周的周五完成。')).tasks[0]
  add('A04', [7], '下周的周五被部分匹配成当周周五', '2026-10-23 或保守未知，不能是当周周五', week.deadline, week.deadline === '2026-10-16')

  const zoneScript = "const {dateKey}=require('./electron/local-store'); process.stdout.write(dateKey(new Date('2026-10-15T16:30:00Z')))"
  const zones = Object.fromEntries(['UTC', 'Asia/Shanghai', 'America/Los_Angeles'].map(TZ => { const result = spawnSync(process.execPath, ['-e', zoneScript], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, TZ }, encoding: 'utf8' }); if (result.status !== 0) throw new Error('Timezone subprocess failed'); return [TZ, result.stdout] }))
  add('A05', [7], '业务今日依赖操作系统时区，未固定用户时区', '同一业务时区下跨系统时区结果一致', zones, new Set(Object.values(zones)).size > 1)

  const todos = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, content: '任务' + (i + 1), dueDate: i === 100 ? '2026-10-15' : null, priority: i === 100 ? 1 : 2, status: 0 }))
  const selected = L.sourceRows({ diaries: [], todos }, preferences, '2026-10-15')
  add('A06', [9], '第101条紧急待办被截断，没有必入集合', '截止临近的结构化待办不能静默漏掉', { selected: selected.sources.length, urgentIncluded: selected.sources.some(row => row.id === 101), truncated: selected.truncated }, !selected.sources.some(row => row.id === 101))

  const duplicates = await setup({ lookbackDays: 2 })
  await duplicates.diary('明天练习Vue。', '2026-10-14')
  await duplicates.service.analyze()
  await duplicates.service.savePreferences({ ...preferences, lookbackDays: 1 })
  await duplicates.diary('明天练习Vue。', '2026-10-15')
  const dupState = await duplicates.service.analyze()
  add('A07', [8], '跨记录窗口的同一进行中任务重复生成', '同一持续目标保留1条，明确新尝试才创建新任务', { count: dupState.tasks.filter(task => task.title === '练习Vue').length }, dupState.tasks.filter(task => task.title === '练习Vue').length > 1)

  const aliasRow = source('明天继续练习Vue。')
  const aliasRaw = extraction(aliasRow)
  aliasRaw.tasks.push({ ...aliasRaw.tasks[0], title: '继续Vue' })
  const aliases = validate(aliasRow, aliasRaw).tasks
  add('A08', [8], '相同对象的动词变化生成不同关联键', '同一行动别名归并；真正复习与新学习仍区分', aliases.map(row => ({ title: row.title, kind: row.actionKind, key: row.originKey })), aliases.length > 1 && new Set(aliases.map(row => row.originKey)).size > 1)

  const fixed = { ...manual, id: 'fixed', completed: false, edited: true, manualTask: true, actionVerified: true, userFields: ['date', 'startTime'], date: '2026-11-10' }
  const fixedPlan = L.scheduleTasks([fixed], preferences, '2026-10-15')
  const fixedWarnings = [...fixedPlan.warnings, ...L.planWarnings(fixedPlan.tasks, preferences)]
  add('A09', [18], '手动固定日期超出未来N天，却没有越界提示', '保留人工值但标明范围外，不算作当前计划通过', { date: fixedPlan.tasks[0].date, warnings: fixedWarnings }, fixedPlan.tasks[0].date === '2026-11-10' && fixedWarnings.length === 0)

  const unknown = { ...fixed, date: '2026-10-16', minutes: null }
  const unknownWarnings = L.planWarnings([unknown], preferences)
  add('A10', [15], '未知时长的即时检查返回空警告，缺少不可验证状态', 'unknown 与 verified/conflict 区分', { immediateWarnings: unknownWarnings, scheduledWarnings: L.scheduleTasks([unknown], preferences, '2026-10-15').warnings }, unknownWarnings.length === 0)

  const stale = await setup()
  let first = await stale.service.saveTask(manual)
  const baseline = first.tasks[0]
  await stale.service.saveTask({ ...baseline, date: null, startTime: null, changedFields: ['date', 'startTime'] })
  const mixed = await stale.service.saveTask({ ...baseline, startTime: '20:00', changedFields: ['startTime'] })
  add('A11', [3, 14, 15], '旧版本的部分更新形成有时间但无日期的状态', '版本冲突或合并后完整校验拒绝', { date: mixed.tasks[0].date, startTime: mixed.tasks[0].startTime }, !mixed.tasks[0].date && Boolean(mixed.tasks[0].startTime))

  const released = await setup()
  first = await released.service.saveTask(manual)
  const releasedState = await released.service.saveTask({ ...first.tasks[0], title: '编辑框里尚未保存的新标题', minutes: 45, changedFields: [], releaseSchedule: true })
  add('A12', [13], '交回自动安排的按钮关闭编辑框时丢弃其他未保存修改', '先保存真实改动，或明确询问/禁用，不静默丢弃', { title: releasedState.tasks[0].title, minutes: releasedState.tasks[0].minutes }, releasedState.tasks[0].title !== '编辑框里尚未保存的新标题' && releasedState.tasks[0].minutes !== 45)

  const privateCase = await setup()
  const marker = 'SYNTHETIC-PRIVATE-AUDIT-MARKER'
  await privateCase.diary('明天练习Vue。' + marker)
  const analyzed = await privateCase.service.analyze()
  const beforeDelete = await privateCase.store.snapshot()
  await privateCase.store.request({ method: 'DELETE', url: '/diary/' + beforeDelete.diaries[0].id })
  const afterDelete = await privateCase.service.getState()
  const retained = JSON.stringify(afterDelete.analysis).includes(marker)
  add('A13', [22, 28], '删除原日记后历史分析仍保留其全文片段副本', '失效阻止使用，并有可说明/可清除的派生副本保留策略', { sourceDeleted: (await privateCase.store.snapshot()).diaries.length === 0, analysisStale: afterDelete.analysis.stale, historicalCopyRetained: retained }, retained)
  const run = analyzed.runs[0]
  add('A14', [24], '运行记录缺少可重放的输入及规则/模板/确认版本', '保存脱敏的来源修订、配置指纹及校验摘要', { recordedFields: Object.keys(run), hasCurrentAnalysisFingerprint: Boolean(analyzed.analysis.fingerprint), historicalRunHasFingerprint: Boolean(run.inputFingerprint) }, !run.inputFingerprint && !run.schemaVersion && !run.ruleVersion)

  for (const [id, mode] of [['A15', { finishReason: 'content_filter' }], ['A16', { emptyBusiness: true }]]) {
    const fixture = await setup(mode); await fixture.diary()
    const result = await fixture.service.analyze()
    add(id, [4, 23], mode.finishReason ? '非正常结束原因携带合法JSON仍被记为成功' : '空业务提取与有内容的成功未区分', mode.finishReason ? '受支持的正常结束才采用，过滤/未知结束拒绝' : 'no_changes / insufficient_evidence 与 success 区分', { status: result.runs[0].status, tasks: result.tasks.length }, result.runs[0].status === 'success')
  }

  const schemaSource = source('明天练习Vue。')
  const invalidEnum = extraction(schemaSource); invalidEnum.tasks[0].priority = 'highest'
  const normalized = validate(schemaSource, invalidEnum).tasks[0]
  add('A17', [3], '非法优先级枚举被静默归一为普通', '严格拒绝，或显式记录降级原因', { outputPriority: normalized.priority, validationWarnings: normalized.validationWarnings || null }, normalized.priority === 2 && !normalized.validationWarnings)

  const bound = await setup()
  await bound.service.saveConfig({ ...(await bound.service.getState()).config, baseUrl: 'https://provider-a.example/v1', model: 'fixture', apiKey: 'fake-test-key-only' })
  await bound.service.saveConfig({ ...(await bound.service.getState()).config, baseUrl: 'https://provider-b.example/v1', model: 'fixture', apiKey: '' })
  await bound.service.testConnection()
  add('A18', [28, 23], '更换服务域名后复用旧密钥，无主机绑定确认', '跨来源更改不自动携带旧提供商密钥', bound.calls.at(-1), bound.calls.at(-1).host === 'provider-b.example' && bound.calls.at(-1).hasAuthorization)

  for (const [id, mode] of [['C01', { emptyContent: true }], ['C02', { finishReason: 'length' }]]) {
    const fixture = await setup(mode); await fixture.diary()
    let error = ''
    try { await fixture.service.analyze() } catch (e) { error = e.message }
    const result = await fixture.service.getState()
    add(id, [4], '空传输内容/length截断已有拦截', 'error，保留既有数据', { error, status: result.runs[0].status }, result.runs[0].status === 'success')
  }
  const overload = L.scheduleTasks([{ ...manual, id: 'long', date: null, startTime: null, minutes: 600, completed: false, edited: false, actionVerified: true }], preferences, '2026-10-15')
  add('C03', [16, 17], '长任务按分钟而非件数限制容量', '留在未安排并给出提示', { date: overload.tasks[0].date, warnings: overload.warnings }, Boolean(overload.tasks[0].date) || !overload.warnings.length)

  let started, release
  const ready = new Promise(resolve => { started = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const independent = await setup({ wait: async input => { if (!input.facts) { started(); await gate } } })
  await independent.diary()
  const running = independent.service.analyze().catch(error => error.message)
  await ready
  try {
    await Promise.race([independent.diary('API等待期间仍正常保存', '2026-10-14'), new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Local save blocked by model wait')), 2000); timer.unref() })])
    add('C04', [2], '在线请求等待时本机日志保存不被阻塞', '等待期间能保存且最终查询保留新记录', { saved: (await independent.store.snapshot()).diaries.length === 2 }, false)
  } finally { independent.service.cancel(); release(); await running }

  const repeated = await setup(); await repeated.diary()
  const attempts = await Promise.allSettled(Array.from({ length: 10 }, () => repeated.service.analyze()))
  const accepted = attempts.filter(result => result.status === 'fulfilled').length
  add('C05', [14, 27], '重复发起分析时单运行锁与两阶段调用上限有效', '只接受1次运行，最多2次模拟模型调用', { accepted, rejected: attempts.length - accepted, modelCalls: repeated.calls.length }, accepted !== 1 || repeated.calls.length > 2)

  const report = { checkedAt: new Date().toISOString(), scope: 'Current local personal implementation only; synthetic diagnostics, fake/mock transport, no network or production data.', productModified: false, realApiCalled: false, directory, probeCount: findings.length, reproducedGaps: findings.filter(row => row.gapObserved === true).length, protectedControls: findings.filter(row => row.id.startsWith('C') && row.gapObserved === false).length, findings }
  await fs.writeFile(path.join(artifacts, 'company-risk-audit.json'), JSON.stringify(report, null, 2), 'utf8')
  console.log(JSON.stringify(report, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
