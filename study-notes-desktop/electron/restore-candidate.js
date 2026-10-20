// Pure, private restore conversion. Call only inside the bounded restore worker.
// No filesystem, network, safeStorage or clock; historical timestamps stay unknown.
const { validateBackupStates, LIMITS } = require('./restore-input')
const { defaultLearningConfig } = require('./learning')
const { LocalDataError } = require('./local-store')
const policy = require('./learning-policy')
const { RULE_VERSION } = require('./learning-guards')
const clone = value => JSON.parse(JSON.stringify(value))
const key = ref => ref.kind + ':' + ref.id
const fixedHistory = '从备份恢复的历史分析：仅保留可核对的原文与规则时长，原模型复盘和建议未启用。请重新分析后再规划。'
const interrupted = '恢复备份时保留为历史中断，不恢复网络请求或等待中的方向会话。'
const protectedField = (task, name) => task.manualTask === true || task.legacyProtected === true || task.userFields.includes(name) || task.fields[name]?.origin === 'user'
function prepareRestoreCandidate(input, { assertCurrent: checkLease = () => {} } = {}) {
  const assertCurrent = () => {
    const value = checkLease()
    if (value && typeof value.then === 'function') {
      Promise.resolve(value).catch(() => {})
      throw new LocalDataError('恢复候选转换需要同步取消检查；异步维护检查应由worker控制器等待。')
    }
  }
  assertCurrent()
  const validated = validateBackupStates(input.notes, input.learning)
  const notes = clone(validated.notes), learning = clone(validated.learning)
  const summary = { conversionVersion: 'restore-candidate/1', ruleVersion: RULE_VERSION, diaries: notes.diaries.length, todos: notes.todos.length, checkins: notes.checkins.length, tasks: learning.tasks.length, notesVersion: notes.version, learningVersion: learning.version, credentialExcluded: Boolean(learning.config.encryptedKey), serviceConfigReset: true, pendingDiscarded: Boolean(learning.pending), interruptedRuns: 0, unverifiedActions: 0, rebuiltTaskIdentities: 0, invalidatedTaskDeadlines: 0, invalidatedTodoDeadlines: 0, releasedSchedules: 0, historicalAnalysis: Boolean(learning.analysis), unverifiableAnalysisItems: 0, analysisTruncated: false }
  const maps = { diary: new Map(notes.diaries.map(row => [row.id, row])), todo: new Map(notes.todos.map(row => [row.id, row])) }
  const cache = new Map()
  function sourceFor(kind, id) {
    const idKey = kind + ':' + id
    if (cache.has(idKey)) return cache.get(idKey)
    const row = maps[kind].get(id)
    if (!row) return null
    const full = kind === 'diary' ? row.title + '\n' + row.content + '\n' + row.summary : row.content
    const info = kind === 'todo' ? policy.deadlineInfo(row, notes) : null
    const source = { kind, id, date: kind === 'diary' ? row.diaryDate : info.value, title: kind === 'diary' ? row.title : row.content, content: full.slice(0, 12000), truncated: full.length > 12000, revision: policy.sourceRevision(row, kind), ...(kind === 'todo' ? { status: row.status, priority: row.priority } : {}) }
    cache.set(idKey, source)
    return source
  }
  function current(ref) {
    const source = sourceFor(ref.kind, ref.id)
    return source && source.revision === ref.revision ? source : null
  }
  function supported(ref) {
    const source = current(ref)
    return source && typeof ref.quote === 'string' && ref.quote.trim() && source.content.includes(ref.quote) ? source : null
  }
  function cleanRef(ref) {
    const source = supported(ref)
    if (source) return policy.reference(source, ref.quote)
    return { kind: ref.kind, id: ref.id, revision: ref.revision, stale: true, deleted: !maps[ref.kind].has(ref.id) }
  }
  // Do this before caching todo revisions: a rejected derived deadline changes
  // its provenance and must invalidate old todo references, not relabel them.
  for (const todo of notes.todos) {
    assertCurrent()
    if (todo.dueDate && todo.deadlineOrigin === 'record') {
      const ref = todo.deadlineEvidence, source = ref && supported(ref)
      const timing = source?.kind === 'diary' ? policy.timeMeaning(todo.content, [source], { sources: [source] }) : null
      if (!timing || timing.deadline !== todo.dueDate) { todo.deadlineOrigin = 'legacy_import'; summary.invalidatedTodoDeadlines++ }
    } else if (todo.dueDate && todo.deadlineOrigin === 'unknown') {
      todo.deadlineOrigin = 'legacy_import'; summary.invalidatedTodoDeadlines++
    }
  }
  for (const todo of notes.todos) if (todo.deadlineEvidence) todo.deadlineEvidence = cleanRef(todo.deadlineEvidence)
  learning.config = { ...defaultLearningConfig(), credentialOrigin: null, adapter: 'openai-json-v1' }
  learning.pending = null
  for (const run of learning.runs) if (['running', 'awaiting_direction'].includes(run.status)) {
    run.status = 'interrupted'; run.error = interrupted; summary.interruptedRuns++
  }
  for (const task of learning.tasks) {
    assertCurrent()
    if (task.startTime && (!task.date || Number(task.startTime.slice(0, 2)) * 60 + Number(task.startTime.slice(3)) + (task.minutes || 0) >= 1440)) throw new LocalDataError('恢复候选的人工时刻缺少日期或跨午夜，请先修正备份；没有改动当前资料。')
    const refs = task.sources
    const strong = refs.length > 0 && refs.every(supported)
    const sources = [...new Map(refs.map(ref => supported(ref)).filter(Boolean).map(source => [key(source), source])).values()]
    task.sources = refs.map(cleanRef)
    for (const field of Object.values(task.fields)) if (field.evidence) field.evidence = cleanRef(field.evidence)
    if (task.manualTask === true) continue
    if (!task.legacyProtected) {
      task.subject = policy.subjectOf(task.title); task.actionKind = policy.actionKind(task.title)
      if (task.sourceTodoId) {
        const bound = sources.find(source => source.kind === 'todo' && source.id === task.sourceTodoId)
        if (!bound || policy.norm(bound.title) !== policy.norm(task.title)) task.sourceTodoId = null
      }
    }
    let verified = false, timing = null, evidence = null
    if (!task.legacyProtected && strong) {
      if (task.sourceTodoId) {
        const source = sources.find(source => source.kind === 'todo' && source.id === task.sourceTodoId)
        verified = Boolean(source && source.status === 0 && policy.norm(source.title) === policy.norm(task.title))
        if (verified) { evidence = policy.reference(source, source.content); timing = { deadline: source.date, deadlineEvidence: evidence } }
      } else {
        const meaning = policy.taskMeaning(task.title, sources, { sources })
        const scopes = new Set(sources.flatMap(source => policy.segments(source).filter(part => policy.norm(part.text).includes(meaning.subject)).flatMap(part => [...part.text.matchAll(/项目\s*([A-Za-z0-9一二三四五六七八九十]+)/g)].map(match => match[0].replace(/\s/g, '').toLowerCase()))))
        const terminalWithoutRestart = meaning.terminalState && !/再次|重新开始|新一轮|新任务/.test(meaning.evidence?.quote || '')
        verified = meaning.verified && meaning.state === 'pending' && scopes.size <= 1 && !terminalWithoutRestart
        task.owner = meaning.owner || 'unknown'; task.intentType = meaning.intentType || 'unknown'
        task.projectScope = scopes.size > 1 ? null : [...scopes][0] || ''
        if (verified) { evidence = meaning.evidence; timing = policy.timeMeaning(task.title, sources, { sources }) }
      }
    }
    task.actionVerified = Boolean(verified)
    if (!task.legacyProtected) {
      if (verified && evidence) task.sources = task.sources.map(ref => key(ref) === key(evidence) ? evidence : ref)
      task.explicitRestart = Boolean(verified && /再次|重新开始|新一轮|新任务/.test(evidence?.quote || ''))
      task.originKey = policy.taskKey(task) + (task.explicitRestart ? ':attempt:' + policy.digest(task.sources.map(ref => [ref.id, ref.revision])).slice(0, 12) : '')
      task.aiIdentity = task.originKey; summary.rebuiltTaskIdentities++
    }
    task.candidateReason = verified ? '' : '恢复的历史事项尚未核验为本人待进行任务；原值和完成状态保留，可编辑或采纳为个人任务。'
    if (!verified) summary.unverifiedActions++
    if (!protectedField(task, 'title')) task.fields.title = policy.field(task.sourceTodoId ? 'todo' : 'record', verified ? 'verified' : 'unverified', evidence)
    if (!protectedField(task, 'deadline')) {
      if (task.deadline && (!verified || timing?.deadline !== task.deadline)) {
        task.legacyDeadline = task.deadline; task.deadline = null; summary.invalidatedTaskDeadlines++
      }
      task.fields.deadline = policy.field('record', task.deadline && verified ? 'verified' : 'unknown', task.deadline ? timing?.deadlineEvidence || null : null)
    }
    if (!protectedField(task, 'minutes')) task.fields.minutes = policy.field('estimate', task.minutes === null ? 'unknown' : 'suggested')
    if (!protectedField(task, 'priority')) task.fields.priority = policy.field('suggestion', 'suggested')
    // Preserve a user-set time's dependency on its date. Never orphan the time.
    if (!protectedField(task, 'date') && !protectedField(task, 'startTime')) {
      if (task.date || task.startTime) summary.releasedSchedules++
      task.suggestedDate ||= task.date || null; task.date = null; task.startTime = null; task.endTime = null
      task.fields.date = policy.field('scheduler', 'suggested'); task.fields.startTime = policy.field('scheduler', 'suggested')
    }
  }
  if (learning.analysis) {
    assertCurrent()
    const old = learning.analysis, rangeValid = policy.validDate(old.from) && policy.validDate(old.to) && old.from <= old.to
    const sources = [], allowed = new Set(); let remaining = 60000
    for (const ref of old.inputSources) {
      const source = current(ref), idKey = key(ref)
      if (!rangeValid || !source || allowed.has(idKey) || (source.kind === 'diary' && (source.date < old.from || source.date > old.to))) continue
      allowed.add(idKey)
      const content = source.content.slice(0, remaining); remaining -= content.length
      summary.analysisTruncated ||= content.length < source.content.length || source.truncated
      if (content) sources.push({ ...source, content, truncated: source.truncated || content.length < source.content.length })
    }
    const bounded = new Map(sources.map(source => [key(source), source]))
    function checkedItem(item) {
      if (!item.sources.length || !item.sources.every(ref => {
        const source = bounded.get(key(ref)); return source && supported(ref) && typeof ref.quote === 'string' && source.content.includes(ref.quote)
      })) { summary.unverifiableAnalysisItems++; return null }
      const refs = item.sources.map(ref => policy.reference(bounded.get(key(ref)), ref.quote))
      return { text: refs[0].quote, sources: refs }
    }
    const facts = rangeValid ? policy.actualFacts({ sources, from: old.from, to: old.to }) : []
    for (const item of old.facts) {
      const checked = checkedItem(item)
      if (checked && !facts.some(fact => fact.sources.some(ref => checked.sources.some(source => key(ref) === key(source))))) facts.push({ id: 'f' + (facts.length + 1), ...checked, minutes: null, eventDate: null, kind: 'source_excerpt', verification: 'verbatim' })
    }
    const observations = old.observations.map(checkedItem).filter(Boolean).map(item => ({ ...item, uncertainty: '恢复后逐字核对的原文摘录，不推断原因或行为。' }))
    const validTime = typeof old.time === 'string' && Number.isFinite(Date.parse(old.time)) && new Date(old.time).toISOString() === old.time
    learning.analysis = { id: typeof old.id === 'string' ? old.id : null, time: validTime ? old.time : null, from: rangeValid ? old.from : null, to: rangeValid ? old.to : null, facts, observations, inputSources: sources, fingerprint: null, authorityScope: 'all', recordedDuration: policy.stats(facts), truncated: summary.analysisTruncated, supplement: old.supplement || '', review: fixedHistory, suggestion: '', schedulingNotes: [], restoreHistorical: true, restoreConversionVersion: 'restore-candidate/1', ruleVersion: RULE_VERSION }
  }
  assertCurrent()
  const result = validateBackupStates(notes, learning)
  summary.feedbackEvents = result.summary.feedbackEvents
  summary.cancelledTasks = result.summary.cancelledTasks
  if (Buffer.byteLength(JSON.stringify(result.notes)) > LIMITS.notesBytes || Buffer.byteLength(JSON.stringify(result.learning)) > LIMITS.learningBytes) throw new LocalDataError('恢复候选转换后超过大小预算，原数据未修改。')
  return { notes: result.notes, learning: result.learning, summary }
}
module.exports = { prepareRestoreCandidate }
