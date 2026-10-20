// Conservative local interpretation. Model text is a proposal, never proof of a field's meaning.
const { createHash } = require('node:crypto')
const { actorIntent } = require('./learning-guards')
const { statusOf: taskStatus, isPending, summaryOf } = require('./task-execution')
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const sourceRevision = (row, kind) => kind === 'diary' ? digest([row.id, row.diaryDate, row.title, row.content, row.summary]) : digest([row.id, row.content, row.dueDate, row.priority, row.status, row.learningTaskId || null, row.plannedDate || null, row.deadlineOrigin || null])
const norm = value => String(value || '').toLowerCase().replace(/[\s，。,.！!？?：:；;、（）()「」“”"'‘’《》]/g, '')
function dateKey(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` }
function validDate(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false; const [y, m, d] = value.split('-').map(Number); return y >= 1000 && y <= 9999 && dateKey(new Date(y, m - 1, d, 12)) === value }
function shiftDate(value, offset) { const [y, m, d] = value.split('-').map(Number); return dateKey(new Date(y, m - 1, d + offset, 12)) }
function resolveDate(value, anchor) {
  if (!validDate(anchor)) return null
  // Do not silently pick the first alternative or partially match a longer time expression.
  const relativeValues = [...new Set([...value.matchAll(/大后天|后天|明天|今天|前天|昨天|昨日|今日/g)].map(match => match[0].replace('今日', '今天').replace('昨日', '昨天')))]
  if (relativeValues.length > 1 || /下个月|上个月|下季度|上季度/.test(value)) return null
  if (new Set([...value.matchAll(/\d{4}-\d{2}-\d{2}/g)].map(match => match[0])).size > 1) return null
  const iso = value.match(/(?<!\d)(\d{4}-\d{2}-\d{2})(?!\d)/)
  if (iso) return validDate(iso[1]) ? iso[1] : null
  const relative = [['大后天', 3], ['后天', 2], ['明天', 1], ['今天', 0], ['前天', -2], ['昨天', -1], ['昨日', -1], ['今日', 0]]
  for (const [word, days] of relative) if (value.includes(word)) return shiftDate(anchor, days)
  const month = value.match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]?/)
  if (month) { const year = month[1] || Number(anchor.slice(0, 4)) + (/明年/.test(value) ? 1 : /去年/.test(value) ? -1 : /后年/.test(value) ? 2 : /前年/.test(value) ? -2 : 0); const result = `${year}-${month[2].padStart(2, '0')}-${month[3].padStart(2, '0')}`; return validDate(result) ? result : null }
  const weekday = value.match(/(下下周|上上周|下周|上周|本周|这周|周|星期)(?:的)?(?:周|星期)?([一二三四五六日天])/)
  if (weekday) {
    const day = new Date(anchor + 'T12:00:00').getDay() || 7
    const target = '一二三四五六日'.indexOf(weekday[2] === '天' ? '日' : weekday[2]) + 1
    // Bare weekdays in the past are ambiguous; do not invent a next-week deadline.
    if (['周', '星期'].includes(weekday[1]) && target < day) return null
    return shiftDate(anchor, target - day + ({ 下下周: 14, 下周: 7, 上周: -7, 上上周: -14 }[weekday[1]] || 0))
  }
  return null
}
function deadlineInfo(row, snapshot) {
  const value = row.dueDate || null
  if (!value) return { value: null, status: 'none', origin: row.deadlineOrigin || 'user' }
  if (!validDate(value)) return { value: null, status: 'unverified', origin: 'invalid' }
  if (row.deadlineOrigin === 'record') {
    const evidence = row.deadlineEvidence
    const current = evidence && snapshot?.diaries.find(source => evidence.kind === 'diary' && source.id === evidence.id)
    if (!current || sourceRevision(current, 'diary') !== evidence.revision) return { value: null, status: 'unverified', origin: 'record' }
  }
  const legacy = row.deadlineOrigin === 'legacy_import' || (!row.deadlineOrigin && Boolean(row.learningTaskId))
  return { value: legacy ? null : value, status: legacy ? 'legacy' : 'verified', origin: legacy ? 'legacy_import' : row.deadlineOrigin || 'user' }
}
function decorateTodo(row, snapshot) { const info = deadlineInfo(row, snapshot); return { ...row, todoRevision: row.todoRevision ?? 0, plannedDate: row.plannedDate || null, effectiveDeadline: info.value, deadlineStatus: info.status, deadlineOrigin: info.origin } }
function subjectOf(title) {
  let value = String(title || '').trim()
  for (let i = 0; i < 3; i++) value = value.replace(/^(?:接下来|下一步|继续|完成|学习|练习|实现|编写|阅读|复习|回顾|安装|配置|提交|制作|开发|整理|修复)\s*/, '')
  value = value.replace(/(?:的)?(?:学习|练习|任务)$/, '')
  return norm(value)
}
function actionKind(title) { return /复习|回顾/.test(title) ? 'review' : /学习|练习|阅读|了解|继续/.test(title) ? 'learn' : 'work' }
const ambiguous = /如果|假如|假设|例如|比如|示例|举例|有人说|引用|不是|并非|不必|不用|无需|不需要|不一定|不要求|不强制|无须|没要求|是否|能否|要不要|吗|？|[?]|别把|未必|取消|改期|改为|更正|撤销|\u200b|\u200c|\u200d|\u2060/
const negation = /没(?:有)?|未(?:能|曾)?|尚未|还没|不(?:是|要|用|必|能|再|打算|准备|学习|练习|做)|无需|取消|放弃|撤销/
const contextualExample = value => /(?:只是|这是|以下是|仅为|仅作)(?:一个)?(?:示例|例子|假设|虚构)|(?:示例|假设)[ \t]*[:：]/.test(value)
function segments(source) {
  const result = []
  let fenced = false, blockedSection = false, offset = 0
  for (const line of source.content.split('\n')) {
    const begin = offset; offset += line.length + 1
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue }
    if (/^\s*(?:#|(?:计划|目标|示例|引用|假设)\s*[:：])/.test(line)) blockedSection = /计划|目标|示例|代码|引用|假设/.test(line)
    if (!line.trim()) blockedSection = false
    if (fenced || blockedSection || /^\s*>/.test(line)) continue
    for (const match of line.matchAll(/[^。！？!?；;]+[。！？!?；;]?/g)) {
      const sentence = match[0].trim()
      if (!sentence) continue
      const sentenceStart = begin + match.index + match[0].indexOf(sentence)
      let dateHint = null
      for (const part of sentence.matchAll(/[^，,]+/g)) {
        dateHint = resolveDate(part[0], source.date) || dateHint
        result.push({ text: part[0].trim(), context: sentence, lineContext: line, start: sentenceStart + part.index, end: sentenceStart + part.index + part[0].length, source, dateHint })
      }
    }
  }
  return result
}
function reference(source, quote) {
  const index = source.content.indexOf(quote)
  const context = segments(source).find(part => part.start <= index && part.end > index)?.context || source.content.split('\n').find(line => line.includes(quote)) || quote
  const displayed = context.slice(0, 1200), start = Math.max(0, source.content.indexOf(displayed))
  return { kind: source.kind, id: source.id, date: source.date, title: source.title, revision: source.revision, quote: displayed, start, end: start + displayed.length, truncated: Boolean(source.truncated) }
}
function chineseNumber(value) {
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value)
  if (value === '半') return 0.5
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  let total = 0, pending = 0
  for (const char of value) {
    if (char in digits) pending = digits[char]
    else if (char === '十' || char === '百') { total += (pending || 1) * (char === '十' ? 10 : 100); pending = 0 }
    else return null
  }
  return total + pending
}
function actualFacts(inputs) {
  const facts = [], seen = new Set()
  for (const source of inputs.sources.filter(source => source.kind === 'diary' && !source.truncated)) for (const part of segments(source)) {
    const value = part.text
    if (!actorIntent(part).eligible) continue
    if (/(?:大后天|后天|明天|今天|前天|昨天|昨日|今日|下个月|上个月)/.test(value) && !resolveDate(value, source.date)) continue
    if (contextualExample(part.lineContext) || ambiguous.test(part.context) || negation.test(value) || /(?:没(?:有)?|未曾|不曾|根本没)[ \t]*(?:实际)?(?:学习|学(?:了|过)?)/.test(part.context) || /计划|预计|准备|打算|希望|争取|目标|建议|约|大概|差不多|左右|至少|至多|不到|将近|[\d一二两三四五六七八九十]+\s*[-–~～至到]\s*[\d一二两三四五六七八九十]+/.test(value)) continue
    const explicitDates = [...part.context.matchAll(/(?:[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}|(?:[0-9]{4}年)?[0-9]{1,2}月[0-9]{1,2}[日号]?)/g)]
    if (explicitDates.some(match => !resolveDate(match[0], source.date))) continue
    if (/上周|上个月|周末|前几天|前些天|近日|最近|每[天日周月]|本周|这周|本月/.test(value)) continue
    if (/累计/.test(value) && !/今天|今日|昨天|昨日|前天|全天/.test(value)) continue
    if (!/学习|学了|学(?:了)?半/.test(value) || /课程时长|视频时长|总长|课时|长达/.test(value)) continue
    if (/上午|下午|早上|晚上|其中|分项|这一节|本节|这部分/.test(value) && !/一共|总共|合计|累计|全天/.test(value)) continue
    const durations = [...value.matchAll(/(\d+(?:\.\d+)?|[零〇一二两三四五六七八九十百]+|半)\s*(小时|分钟|分)(?:(\d{1,2})\s*分(?:钟)?)?/g)]
    if (durations.length !== 1) continue
    const number = chineseNumber(durations[0][1])
    const minutes = number === null ? null : number * (durations[0][2] === '小时' ? 60 : 1) + Number(durations[0][3] || 0)
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) continue
    const eventDate = part.dateHint || source.date
    if (!validDate(eventDate) || eventDate > (inputs.to || source.date) || (inputs.from && eventDate < inputs.from)) continue
    const identity = `${eventDate}:${minutes}`
    if (seen.has(identity)) continue
    seen.add(identity)
    facts.push({ id: `f${facts.length + 1}`, text: `${eventDate} 的记录明确写到学习 ${minutes} 分钟。`, minutes, eventDate, verification: 'rule_supported', kind: 'actual_duration', sources: [reference(source, value)] })
  }
  return facts
}
function taskMeaning(title, refs, inputs) {
  const subject = subjectOf(title)
  const kind = actionKind(title)
  if (!subject || subject.length < 2) return { verified: false, state: 'unknown', subject, kind, reason: '任务名称过于宽泛' }
  const evidence = [], excluded = []
  for (const ref of refs) {
    const source = inputs.sources.find(source => source.kind === ref.kind && source.id === ref.id)
    if (!source || source.kind !== 'diary' || source.truncated) continue
    for (const part of segments(source)) if (norm(part.text).includes(subject)) {
      if (contextualExample(part.lineContext)) continue
      const actor = actorIntent(part)
      if (!actor.eligible) { excluded.push(actor); continue }
      const cancelled = /取消|放弃|撤销|不再/.test(part.text)
      if (ambiguous.test(part.context) && !(cancelled && !/如果|假如|假设|例如|比如|示例|引用/.test(part.context))) continue
      const unfinished = /部分完成|只完成|完成了?一半|完成了?一部分|未全部完成|未完成|没(?:有)?完成|还没|尚未|未做|没做/.test(part.text)
      const completed = !unfinished && !negation.test(part.text) && /已(?:经)?完成|完成了|做完|已实现|已提交|已读完|完成/.test(part.text) && !/下一步|接下来|明天|后天|准备|打算|计划|希望|争取|预计|建议|可能|需要|必须|最晚|截止/.test(part.text)
      const intent = /下一步|接下来|继续|明天|后天|待办|准备|打算|计划|需要|必须|最晚|截止|尚未|还未|未完成|没完成/.test(part.text)
      const operation = kind === 'review' ? /复习|回顾/.test(part.text) : true
      if (operation) evidence.push({ state: cancelled ? 'cancelled' : unfinished || intent ? 'pending' : completed ? 'completed' : 'unknown', part, source, date: resolveDate(part.text, source.date) || source.date })
    }
  }
  evidence.sort((a, b) => a.source.date.localeCompare(b.source.date) || a.part.start - b.part.start)
  const latest = evidence.filter(row => row.state !== 'unknown').at(-1)
  const terminal = evidence.filter(row => ['completed', 'cancelled'].includes(row.state)).at(-1)
  const statesOnLastDate = latest ? evidence.filter(row => row.source.date === latest.source.date && row.part.start === latest.part.start).map(row => row.state) : []
  if (!latest || new Set(statesOnLastDate).size > 1) return { verified: false, state: 'unknown', subject, kind, owner: excluded.at(-1)?.owner || 'unknown', intentType: excluded.at(-1)?.intentType || 'unknown', reason: excluded.length ? '愿望、他人或共同事项仅保留为候选，未自动采纳' : '原文未明确说明这是待进行任务' }
  return { verified: true, owner: 'self', intentType: 'action', state: latest.state, subject, kind, source: latest.source, evidence: reference(latest.source, latest.part.text), terminalState: terminal?.state, terminalDate: terminal?.source.date, reason: '' }
}
function timeMeaning(title, refs, inputs) {
  const subject = subjectOf(title)
  const deadlines = [], suggestions = []
  for (const ref of refs) {
    const source = inputs.sources.find(source => source.kind === ref.kind && source.id === ref.id)
    if (!source || source.kind !== 'diary' || source.truncated) continue
    for (const part of segments(source)) {
      if (!actorIntent(part).eligible || !subject || !norm(part.text).includes(subject) || contextualExample(part.lineContext) || ambiguous.test(part.context) || negation.test(part.context)) continue
      const value = resolveDate(part.text, source.date)
      if (!value) continue
      const hard = /截止|期限|最晚|不晚于|务必|必须/.test(part.text) && !/希望|争取|准备|打算|建议|可能/.test(part.text)
      if (hard) {
        // A shared keyword is not enough to attach another module's deadline.
        const prefix = part.text.split(/截止|期限|最晚|不晚于|务必|必须/)[0].replace(/^(?:今天|今日|明天|接下来|下一步)[：:，,\s]*/, '')
        if (subjectOf(prefix) !== subject) continue
        // Day precision: "日期前" means before that day starts; "最晚日期完成" includes it.
        const exclusive = /(?:\d{2}-\d{2}|\d{1,2}[日号]|今天|明天|后天|[一二三四五六日天])(?:之)?前/.test(part.text)
        deadlines.push({ value: exclusive ? shiftDate(value, -1) : value, source, part })
      } else suggestions.push({ value, source, part })
    }
  }
  const values = [...new Set(deadlines.map(row => row.value))]
  const valid = values.length === 1 ? deadlines.at(-1) : null
  return { deadline: valid?.value || null, suggestedDate: suggestions.at(-1)?.value || null, deadlineEvidence: valid ? reference(valid.source, valid.part.text) : null, uncertain: values.length > 1 }
}
function stats(facts) {
  const days = new Map()
  for (const fact of facts) {
    if (fact.verification !== 'rule_supported' || fact.kind !== 'actual_duration' || fact.minutes === null || !validDate(fact.eventDate)) continue
    if (!days.has(fact.eventDate)) days.set(fact.eventDate, new Set())
    days.get(fact.eventDate).add(fact.minutes)
  }
  const samples = [...days.values()].filter(values => values.size === 1).map(values => [...values][0]).sort((a, b) => a - b)
  const middle = Math.floor(samples.length / 2)
  return { minutes: samples.length ? samples.length % 2 ? samples[middle] : Math.round((samples[middle - 1] + samples[middle]) / 2) : null, days: samples.length, conflictingDays: [...days.values()].filter(values => values.size > 1).length }
}
function directionQuestion(raw, inputs, direction) {
  if (direction || !raw || !Array.isArray(raw.options) || raw.options.length < 2) return null
  if (raw.options.some(option => typeof option !== 'string' || /\d|分钟|小时|多久|几点|时长/.test(option))) return null
  const categories = [
    { pattern: /vue|react|前端|页面|html|css|web|博客/i, label: '完成一个完整的 Web 项目' },
    { pattern: /tcp|udp|网络协议|计算机网络|路由器|交换机|网络运维/i, label: '系统学习计算机网络' },
    { pattern: /mysql|postgres|数据库|sql索引|数据库索引/i, label: '系统学习数据库基础' },
    { pattern: /python|java(?!script)|rust|编程语言/i, label: '系统学习编程语言基础' }
  ]
  const topics = categories.map(category => {
    for (const source of inputs.sources.filter(row => row.kind === 'diary' && !row.truncated)) for (const part of segments(source)) if (actorIntent(part).eligible && !contextualExample(part.lineContext) && !ambiguous.test(part.context) && !negation.test(part.text) && category.pattern.test(part.text)) return { ...category, source, quote: part.text }
    return null
  }).filter(Boolean).slice(0, 2)
  if (topics.length < 2) return null
  return { text: '接下来更希望围绕哪个学习方向安排？', reason: '所选记录涉及多个学习主题，选择方向会影响后续安排。', options: [...topics.map(topic => topic.label), '继续探索，暂不固定方向'], sources: topics.map(topic => reference(topic.source, topic.quote)) }
}
function field(origin, status = 'verified', evidence = null) { return { origin, status, evidence } }
function scopeOfTask(task) {
  if ('projectScope' in task) return task.projectScope
  const scopes = [...new Set((task.sources || []).flatMap(ref => [...String(ref.quote || '').matchAll(/项目\s*([A-Za-z0-9一二三四五六七八九十]+)/g)].map(match => match[0].replace(/\s/g, '').toLowerCase())))]
  return scopes.length > 1 ? null : scopes[0] || ''
}
function migrateTask(task) {
  if (task.fields && task.userFields) return task
  const subject = task.subject || subjectOf(task.title), kind = task.actionKind || actionKind(task.title)
  const manual = task.origin === 'manual' && !(task.sources || []).length
  const userFields = manual ? ['title', 'minutes', 'date', 'startTime', 'deadline', 'priority', 'completed'] : []
  const fields = Object.fromEntries(['title', 'minutes', 'date', 'startTime', 'deadline', 'priority', 'completed'].map(name => [name, field(manual ? 'user' : 'legacy', manual ? 'verified' : 'unverified')]))
  return { ...task, fields, userFields, subject, actionKind: kind, manualTask: manual, actionVerified: manual, candidateReason: manual ? '' : '旧版来源待核验；原值已保留', legacyProtected: !manual && task.edited, legacyDeadline: manual ? null : task.deadline, deadline: manual ? task.deadline : null, suggestedDate: null, originKey: task.originKey || taskKey({ ...task, subject, actionKind: kind }), edited: userFields.length > 0 }
}
function taskKey(row, legacy = false) {
  if (row.sourceTodoId) return `todo:${row.sourceTodoId}`
  const sources = (row.sources || []).map(source => `${source.kind}:${source.id}`).sort()
  const identity = [sources, row.subject, row.actionKind]
  const scope = scopeOfTask(row)
  if (!legacy && scope !== '' && scope !== undefined) identity.push(scope)
  return `record:${digest(identity).slice(0, 24)}`
}
function mergeTask(existing, incoming) {
  if (existing.legacyProtected || existing.manualTask) return existing
  const protectedFields = new Set(existing.userFields || [])
  for (const name of ['title', 'minutes', 'deadline', 'priority', 'suggestedDate']) if (!protectedFields.has(name)) { existing[name] = incoming[name]; if (incoming.fields?.[name]) existing.fields[name] = incoming.fields[name] }
  existing.sources = incoming.sources
  existing.actionVerified = incoming.actionVerified
  existing.candidateReason = incoming.candidateReason
  existing.owner = incoming.owner; existing.intentType = incoming.intentType
  existing.projectScope = incoming.projectScope
  existing.subject = incoming.subject
  existing.actionKind = incoming.actionKind
  existing.sourceTodoId = incoming.sourceTodoId
  if (!protectedFields.has('deadline') && incoming.deadline === null) existing.legacyDeadline = null
  return existing
}
function reviewFromData(analysis, tasks, schedulingNotes) {
  const counted = stats(analysis.facts)
  const pending = tasks.filter(isPending)
  const scheduled = pending.filter(task => task.date && task.actionVerified !== false && !task.stale)
  const notes = [`本次参考 ${analysis.from} 至 ${analysis.to} 的 ${analysis.inputSources.filter(source => source.kind === 'diary').length} 篇日记。`]
  notes.push(counted.days ? `${counted.days} 天有可核对的实际时长记录，中位时长 ${counted.minutes} 分钟；未记录、近似或有冲突的时长不按零计算。` : '本次没有足够明确的实际学习总时长，未推测为零或估时。')
  notes.push(`清单有 ${pending.length} 件未完成事项，其中 ${scheduled.length} 件已安排日期；未核验建议与未排入事项仍保留在清单。`)
  const execution = summaryOf(tasks)
  notes.push(`截至本次生成，全部清单中 ${execution.completed} 件已完成、${execution.cancelled} 件已取消，有效改期 ${execution.effectivePostponements} 次。`)
  notes.push(execution.knownMinutesTasks ? `${execution.knownMinutesTasks} 件任务有明确累计实际值，合计 ${execution.knownMinutes} 分钟；另有 ${execution.unknownMinutesTasks} 件未知。这是任务累计，不与日记每日总时长相加。` : '任务累计实际用时尚未记录，预计用时不作为实际，未知不按零计算。')
  return { review: notes.join('\n'), suggestion: schedulingNotes.length ? '部分事项尚未安排或需要调整。请查看安排提示，可直接修改预计时长、日期，或拆分任务后再安排。' : scheduled.length ? '已按当前可用时段安排。预计用时可随实际进度直接调整。' : '可以先调整清单与可用时间，再安排到每日计划。' }
}
module.exports = { norm, digest, sourceRevision, dateKey, validDate, shiftDate, resolveDate, deadlineInfo, decorateTodo, subjectOf, actionKind, segments, reference, actualFacts, taskMeaning, timeMeaning, stats, directionQuestion, field, scopeOfTask, migrateTask, taskKey, mergeTask, reviewFromData, taskStatus, isPending }
