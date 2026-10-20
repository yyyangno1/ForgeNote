// Replays the original adversarial fixtures against the revised product.
// The original baseline report is retained; this writes a separate after-fix report.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createLocalStore } = require('../electron/local-store')
const { validateExtraction, recordedDuration, createLearningService } = require('../electron/learning')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
const findings = []
const source = (id, date, content) => ({ kind: 'diary', id, date, content, title: '审计样本', revision: 'synthetic-audit-source' })
const ref = (row, quote = row.content) => ({ kind: row.kind, id: row.id, quote })
const raw = overrides => ({ facts: [], observations: [], tasks: [], directionQuestion: null, ...overrides })
const task = (row, overrides = {}) => ({ title: '练习Vue', deadline: null, minutes: null, priority: 2, sources: [ref(row)], ...overrides })
const validate = (value, sources, completedTitles = []) => validateExtraction(value, { sources, completedTitles }, '')
const add = (id, issue, input, expected, actual, reproduced) => findings.push({ id, issue, input, expected, actual, reproduced })

async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const intention = source(1, '2026-10-15', '明天继续练习Vue。')
  const date = validate(raw({ tasks: [task(intention, { deadline: '2026-10-16' })] }), [intention]).tasks[0].deadline
  add('F01', '安排意向被接受为硬截止日期', intention.content, null, date, date !== null)

  const duration = source(1, '2026-10-15', '计划学习120分钟，实际只学习30分钟。')
  const wrongFact = validate(raw({ facts: [{ text: '今天实际学习120分钟', minutes: 120, sources: [ref(duration)] }] }), [duration]).facts
  const counted = recordedDuration(wrongFact)
  add('F02', '计划时长可以冒充实际时长进入统计', duration.content, 30, counted.minutes, counted.minutes === 120)

  const dayOne = source(1, '2026-10-14', '今天学习30分钟。')
  const dayTwo = source(2, '2026-10-15', '补记：昨天学习30分钟。')
  const dates = validate(raw({ facts: [dayOne, dayTwo].map(row => ({ text: row.content, minutes: 30, sources: [ref(row)] })) }), [dayOne, dayTwo]).facts
  const duplicateDays = recordedDuration(dates)
  add('F03', '日记日期被当成实际事件日期，补记重复计天', [dayOne.content, dayTwo.content], { days: 1 }, duplicateDays, duplicateDays.days === 2)

  const completed = source(1, '2026-10-15', '今天已经完成登录页。')
  const resurrected = validate(raw({ tasks: [task(completed, { title: '实现登录页' })] }), [completed]).tasks
  add('F04', '已完成的日记事项仍可生成未完成任务', completed.content, [], resurrected.map(row => row.title), resurrected.length > 0)

  const topics = source(1, '2026-10-15', '今天学习Vue组件和MySQL索引，方向还没确定。')
  const question = validate(raw({ directionQuestion: { text: '你明天准备学习多久？', reason: '补齐时间', options: ['30分钟', '60分钟'], sources: [ref(topics)] } }), [topics]).question
  add('F05', '方向问题字段可携带不应询问的时长问题', topics.content, null, question?.text, Boolean(question))

  const negative = source(1, '2026-10-15', '今天没完成登录页。')
  const contradiction = validate(raw({ facts: [{ text: '今天已完成登录页', minutes: null, sources: [ref(negative)] }] }), [negative]).facts[0].text
  add('F06', '真实引文不足以拦截与原文相反的事实陈述', negative.content, '不能作为已核实事实', contradiction, contradiction === '今天已完成登录页')

  const directory = await fs.mkdtemp(path.join(artifacts, 'semantic-audit-'))
  const store = createLocalStore(path.join(directory, 'personal'), { now: () => new Date(2026, 9, 15, 12) })
  const noDeadline = await store.importLearningTask({ id: 'audit-soft', title: '软安排任务', date: '2026-10-18', deadline: null, priority: 2, completed: false })
  const hardDeadline = await store.importLearningTask({ id: 'audit-hard', title: '有真实截止的任务', date: '2026-10-18', deadline: '2026-10-16', fields: { deadline: { origin: 'user', status: 'verified' } }, priority: 2, completed: false })
  add('F07', '导入待办将计划日期写成截止日期，并丢弃真实截止', { plannedDate: '2026-10-18', hardDeadline: '2026-10-16' }, { softDueDate: null, hardDueDate: '2026-10-16' }, { softDueDate: noDeadline.dueDate, hardDueDate: hardDeadline.dueDate }, noDeadline.dueDate !== null || hardDeadline.dueDate !== '2026-10-16')

  // Full service exercise with a mocked transport. No HTTP request is made.
  const serviceStore = createLocalStore(path.join(directory, 'service-personal'), { now: () => new Date(2026, 9, 15, 12) })
  await serviceStore.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-15', title: '审计样本', content: '今天学习30分钟，明天继续练习Vue。', summary: '' } })
  let modelDeadline = '2026-10-16'
  const service = createLearningService(path.join(directory, 'service-personal/learning'), {
    store: serviceStore, secureStorage: null, now: () => new Date(2026, 9, 15, 12),
    fetchImpl: async (url, options) => {
      const input = JSON.parse(JSON.parse(options.body).messages[1].content)
      const value = input.facts ? { review: '你连续七天每天学习120分钟，已完成全部课程。', suggestion: '全部任务已经排进明天。', estimates: input.tasks.map(row => ({ taskId: row.taskId, minutes: 30 })) } : raw({ facts: [{ text: '今天学习30分钟', minutes: 30, sources: [ref(input.sources[0])] }], tasks: [task(input.sources[0], { deadline: modelDeadline })] })
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] }))
    }
  })
  const initial = await service.getState()
  await service.saveConfig({ ...initial.config, baseUrl: 'http://127.0.0.1:8000/v1', model: 'audit-fixture', apiKey: '' })
  await service.savePreferences({ ...initial.preferences, direction: '完成Web项目' })
  const first = await service.analyze()
  const item = first.tasks[0]
  await service.saveTask({ id: item.id, taskRevision: item.taskRevision, title: item.title, minutes: 45, date: item.date, startTime: item.startTime, deadline: item.deadline, priority: item.priority })
  modelDeadline = null
  const second = await service.analyze()
  add('F08', '只修改时长会锁住整条任务，未经确认的旧截止无法纠正', { changedField: 'minutes', correctedModelDeadline: null }, { minutes: 45, deadline: null }, { minutes: second.tasks[0].minutes, deadline: second.tasks[0].deadline, edited: second.tasks[0].edited }, second.tasks[0].deadline !== null && second.tasks[0].minutes === 45)
  add('F09', '复盘与建议自由文本可重新编造关键事实', { knownDays: 1, knownMinutes: 30 }, '不采用无来源的七天、120分钟与完成全部课程声明', first.analysis.review, first.analysis.review.includes('七天每天学习120分钟'))

  const negated = source(1, '2026-10-15', '登录页不是必须在周五前完成，先继续练习即可。')
  const clippedQuote = '必须在周五前完成'
  const clipped = validate(raw({ tasks: [task(negated, { title: '实现登录页', deadline: '2026-10-16', sources: [ref(negated, clippedQuote)] })] }), [negated]).tasks[0].deadline
  add('F10', '截取引文可以漏掉否定词，单纯关键词检查仍会误判', { original: negated.content, quotedFragment: clippedQuote }, null, clipped, clipped !== null)

  const report = { testedAt: new Date().toISOString(), scope: 'Offline adversarial validation and isolated disk fixtures; no provider calls, keys, or personal data.', meaning: 'reproduced means current code accepts this incorrect result, not that a real model always generates it.', productCodeChanged: true, checked: findings.length, reproduced: findings.filter(row => row.reproduced).length, findings }
  await fs.writeFile(path.join(artifacts, 'semantic-audit-fixed.json'), JSON.stringify(report, null, 2), 'utf8')
  console.log(JSON.stringify({ checked: report.checked, reproduced: report.reproduced, findings: findings.map(({ id, issue, actual, reproduced }) => ({ id, issue, actual, reproduced })) }, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
