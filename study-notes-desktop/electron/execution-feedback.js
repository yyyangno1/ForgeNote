// I/O-free execution contract. Durable integration belongs to task-execution
// and learning; keep filesystem, restore and model authority outside this core.
const { createHash } = require('node:crypto')

const LIMITS = Object.freeze({ eventsPerTask: 10000, eventsTotal: 100000, tasks: 100000, actualMinutes: 1000000, reason: 1000 })
const ACTIONS = new Set(['complete', 'cancel', 'reopen', 'postpone', 'report'])
const STATUSES = new Set(['pending', 'completed', 'cancelled'])
class FeedbackError extends Error {
  constructor(message, code = 'FEEDBACK_SCHEMA') { super(message); this.name = 'FeedbackError'; this.code = code }
}
const fail = (message, code) => { throw new FeedbackError(message, code) }
const own = (value, key) => Object.hasOwn(value, key)
const clone = value => JSON.parse(JSON.stringify(value))
function shape(value, allowed, required, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(label + '必须是普通数据对象。')
  const descriptors = Object.getOwnPropertyDescriptors(value)
  for (const key of Reflect.ownKeys(descriptors)) {
    const descriptor = descriptors[key]
    if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key) || !allowed.includes(key) || !own(descriptor, 'value') || !descriptor.enumerable) fail(label + '包含不支持的字段或访问器。')
  }
  if (required.some(key => !own(descriptors, key))) fail(label + '缺少必要字段。')
}
function denseArray(value, max, label) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > max) fail(label + '类型或数量不正确。')
  const descriptors = Object.getOwnPropertyDescriptors(value)
  if (Reflect.ownKeys(descriptors).length !== value.length + 1) fail(label + '不能包含空位或额外字段。')
  for (let index = 0; index < value.length; index++) {
    const descriptor = descriptors[index]
    if (!descriptor || !own(descriptor, 'value') || !descriptor.enumerable) fail(label + '不能包含空位或访问器。')
  }
}
function id(value, max = 100) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) fail('反馈标识无效。')
  return value
}
function integer(value, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) fail('反馈整数超出范围。')
  return value
}
function timestamp(value, nullable = false) {
  if (nullable && value === null) return null
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail('反馈时间必须是完整 UTC 时间戳或明确未知。')
  return value
}
function date(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value) || !Number.isFinite(Date.parse(value + 'T12:00:00.000Z')) || new Date(value + 'T12:00:00.000Z').toISOString().slice(0, 10) !== value) fail('改期必须填写有效的绝对日期。')
  return value
}
function reason(value) {
  if (typeof value !== 'string' || value.length > LIMITS.reason) fail('反馈理由格式或长度不正确。')
  return value
}
function minutes(value) { return value === null ? null : integer(value, LIMITS.actualMinutes) }
function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
  return value
}
const digest = value => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')

function content(value, kind) {
  const allowed = ['happenedAt', 'reason', 'actualMinutes', ...(kind === 'postpone' ? ['plannedDate'] : [])]
  shape(value, allowed, ['happenedAt', ...(kind === 'report' ? ['actualMinutes'] : []), ...(kind === 'postpone' ? ['plannedDate'] : [])], '动作内容')
  const result = { happenedAt: timestamp(value.happenedAt, true), reason: own(value, 'reason') ? reason(value.reason) : '' }
  if (own(value, 'actualMinutes')) result.actualMinutes = minutes(value.actualMinutes)
  if (kind === 'postpone') result.plannedDate = date(value.plannedDate)
  return result
}
function normalizeCommand(value, originals) {
  const common = ['taskId', 'operationId', 'expectedTaskRevision', 'kind', 'happenedAt', 'reason']
  // Inspect descriptors before reading kind: getters must never be evaluated.
  shape(value, [...common, 'actualMinutes', 'plannedDate', 'targetEventId', 'replacement'], common.filter(key => key !== 'reason'), '反馈请求')
  if (!ACTIONS.has(value.kind) && value.kind !== 'correct') fail('不支持的反馈动作。')
  const result = { taskId: id(value.taskId, 200), operationId: id(value.operationId), expectedTaskRevision: integer(value.expectedTaskRevision), kind: value.kind, happenedAt: timestamp(value.happenedAt, true), reason: own(value, 'reason') ? reason(value.reason) : '' }
  if (value.kind === 'correct') {
    shape(value, [...common, 'targetEventId', 'replacement'], [...common.filter(key => key !== 'reason'), 'targetEventId', 'replacement'], '纠正请求')
    result.targetEventId = id(value.targetEventId)
    const target = originals.get(result.targetEventId)
    if (!target) fail('只能纠正此前存在的原始动作，不能指向纠正或未来事件。')
    result.replacement = content(value.replacement, target.kind)
  } else {
    const action = content(Object.fromEntries(Object.entries(value).filter(([key]) => ['happenedAt', 'reason', 'actualMinutes', 'plannedDate'].includes(key))), value.kind)
    if (own(value, 'targetEventId') || own(value, 'replacement')) fail('普通动作不能携带纠正字段。')
    Object.assign(result, action)
  }
  return result
}
function checkOccurrence(value, recordedAt) {
  if (value.happenedAt !== null && value.happenedAt > recordedAt) fail('反馈发生时间不能晚于本次写入时间。')
}
function project(ledger, replacements) {
  const result = { status: ledger.baseline.status, statusAt: null, actualMinutes: null, actualMinutesEventId: null, statusEventId: null, schedule: null, reason: '', feedbackRevision: ledger.events.length, lastEventId: ledger.events.at(-1)?.operationId || null, effectivePostponements: 0 }
  for (const original of ledger.events) {
    if (original.kind === 'correct') continue
    const action = replacements.get(original.operationId)?.replacement || original
    const { kind } = original
    if (['complete', 'cancel', 'postpone'].includes(kind) && result.status !== 'pending') fail('终态任务需先重开，不能直接完成、取消或改期。', 'FEEDBACK_TRANSITION')
    if (kind === 'reopen' && result.status === 'pending') fail('待进行任务不能重复重开。', 'FEEDBACK_TRANSITION')
    if (['complete', 'cancel', 'reopen'].includes(kind)) {
      result.status = kind === 'complete' ? 'completed' : kind === 'cancel' ? 'cancelled' : 'pending'
      result.statusAt = action.happenedAt
      result.statusEventId = original.operationId
    }
    // Corrections replace the complete editable content, including presence.
    // An omitted actualMinutes in the replacement must not inherit the old value.
    if (own(action, 'actualMinutes')) { result.actualMinutes = action.actualMinutes; result.actualMinutesEventId = original.operationId }
    if (kind === 'postpone') { result.schedule = { eventId: original.operationId, date: action.plannedDate }; result.effectivePostponements++ }
    result.reason = action.reason
  }
  return result
}
function header(ledger) {
  shape(ledger, ['version', 'taskId', 'origin', 'baseTaskRevision', 'baseline', 'events'], ['version', 'taskId', 'origin', 'baseTaskRevision', 'baseline', 'events'], '反馈账本')
  if (ledger.version !== 1 || !['new', 'legacy'].includes(ledger.origin)) fail('反馈账本版本或来源不受支持。')
  id(ledger.taskId, 200); integer(ledger.baseTaskRevision)
  shape(ledger.baseline, ['status', 'statusAt', 'actualMinutes'], ['status', 'statusAt', 'actualMinutes'], '反馈基线')
  if (!STATUSES.has(ledger.baseline.status) || ledger.baseline.statusAt !== null || ledger.baseline.actualMinutes !== null || (ledger.origin === 'new' && ledger.baseline.status !== 'pending')) fail('基线只能保留原状态，不能补造时间或实际用时。')
  denseArray(ledger.events, LIMITS.eventsPerTask, '反馈事件')
}
function inspect(ledger) {
  header(ledger)
  const originals = new Map(), seen = new Map(), replacements = new Map()
  let minimumRevision = ledger.baseTaskRevision
  for (let index = 0; index < ledger.events.length; index++) {
    const event = ledger.events[index]
    const allowed = ['taskId', 'operationId', 'expectedTaskRevision', 'kind', 'happenedAt', 'reason', 'actualMinutes', 'plannedDate', 'targetEventId', 'replacement', 'revision', 'recordedAt', 'requestHash', 'supersedesEventId']
    shape(event, allowed, ['revision', 'recordedAt', 'requestHash'], '反馈事件')
    const input = Object.fromEntries(Object.entries(event).filter(([key]) => !['revision', 'recordedAt', 'requestHash', 'supersedesEventId'].includes(key)))
    const request = normalizeCommand(input, originals)
    timestamp(event.recordedAt)
    checkOccurrence(request, event.recordedAt)
    if (event.revision !== index + 1 || event.taskId !== ledger.taskId || seen.has(event.operationId) || request.expectedTaskRevision < minimumRevision || request.expectedTaskRevision === Number.MAX_SAFE_INTEGER) fail('反馈事件绑定、顺序、标识或任务版本不正确。')
    if (typeof event.requestHash !== 'string' || !/^[0-9a-f]{64}$/.test(event.requestHash) || digest(request) !== event.requestHash) fail('反馈请求与摘要不一致。')
    // Persist canonical required reason; reject noncanonical on-disk content.
    if (!own(event, 'reason') || (event.kind === 'correct' && !own(event.replacement, 'reason'))) fail('持久反馈事件缺少归一化内容。')
    if (request.kind === 'correct') {
      checkOccurrence(request.replacement, event.recordedAt)
      const previous = replacements.get(request.targetEventId)?.operationId || request.targetEventId
      if (event.supersedesEventId !== previous) fail('反馈纠正链不连续。')
      replacements.set(request.targetEventId, event)
    } else {
      if (own(event, 'supersedesEventId')) fail('普通反馈不能携带纠正链。')
      originals.set(event.operationId, event)
    }
    minimumRevision = request.expectedTaskRevision + 1
    seen.set(event.operationId, event)
  }
  return { projection: project(ledger, replacements), originals, seen, replacements, minimumRevision }
}
function createFeedbackLedger(task, options) {
  // task may have unrelated application fields; only these validated values
  // enter the feedback baseline. No createdAt, estimate or clock is consulted.
  shape(options, ['origin'], ['origin'], '反馈基线选项')
  if (!task || typeof task !== 'object') fail('任务完成状态无效。')
  shape(task, Object.keys(task), ['id', 'taskRevision', 'completed'], '原始任务')
  if (typeof task.completed !== 'boolean' || (own(task, 'closedReason') && !['completed', 'cancelled'].includes(task.closedReason))) fail('任务完成或关闭语义无效。')
  const { origin } = options
  id(task.id, 200); integer(task.taskRevision)
  const status = task.completed ? task.closedReason === 'cancelled' ? 'cancelled' : 'completed' : 'pending'
  const ledger = { version: 1, taskId: task.id, origin, baseTaskRevision: task.taskRevision, baseline: { status, statusAt: null, actualMinutes: null }, events: [] }
  inspect(ledger)
  return ledger
}
function validateFeedbackLedger(ledger) { return inspect(ledger).projection }
function appendFeedback(ledger, value, context) {
  const current = inspect(ledger)
  shape(context, ['taskRevision', 'recordedAt'], ['taskRevision', 'recordedAt'], '反馈提交上下文')
  integer(context.taskRevision)
  timestamp(context.recordedAt)
  if (context.taskRevision < current.minimumRevision) fail('任务整体版本早于现有反馈。', 'FEEDBACK_CONFLICT')
  const request = normalizeCommand(value, current.originals)
  if (request.taskId !== ledger.taskId) fail('反馈不能写入其他任务。', 'FEEDBACK_CONFLICT')
  const prior = current.seen.get(request.operationId), requestHash = digest(request)
  if (prior) {
    if (prior.requestHash !== requestHash) fail('同一操作标识不能用于不同反馈。', 'FEEDBACK_CONFLICT')
    return { ledger: clone(ledger), projection: current.projection, duplicate: true, nextTaskRevision: context.taskRevision }
  }
  if (request.expectedTaskRevision !== context.taskRevision || context.taskRevision === Number.MAX_SAFE_INTEGER) fail('任务版本已变化或不可继续修订，请重新读取。', 'FEEDBACK_CONFLICT')
  if (ledger.events.length >= LIMITS.eventsPerTask) fail('该任务反馈历史达到上限，未裁剪历史或保存新反馈。', 'FEEDBACK_CAPACITY')
  checkOccurrence(request, context.recordedAt)
  if (request.replacement) checkOccurrence(request.replacement, context.recordedAt)
  const event = { ...request, revision: ledger.events.length + 1, recordedAt: context.recordedAt, requestHash }
  if (request.kind === 'correct') event.supersedesEventId = current.replacements.get(request.targetEventId)?.operationId || request.targetEventId
  const next = { ...clone(ledger), events: [...clone(ledger.events), event] }
  const projection = validateFeedbackLedger(next)
  return { ledger: next, projection, duplicate: false, nextTaskRevision: context.taskRevision + 1 }
}
function summarizeFeedback(ledgers) {
  denseArray(ledgers, LIMITS.tasks, '任务反馈集合')
  // Fail the aggregate budget before hashing/replaying any event bodies.
  let total = 0
  for (const ledger of ledgers) {
    header(ledger)
    total += ledger.events.length
    if (total > LIMITS.eventsTotal) fail('反馈总数超限。', 'FEEDBACK_CAPACITY')
  }
  const taskIds = new Set(), operationIds = new Set()
  const result = { tasks: ledgers.length, pending: 0, completed: 0, cancelled: 0, knownMinutes: 0, knownMinutesTasks: 0, zeroMinuteTasks: 0, unknownMinutesTasks: 0, unknownStatusTimeTasks: 0, effectivePostponements: 0, events: 0 }
  for (const ledger of ledgers) {
    const projection = validateFeedbackLedger(ledger)
    if (taskIds.has(ledger.taskId)) fail('任务反馈集合包含重复任务。')
    taskIds.add(ledger.taskId)
    result.events += ledger.events.length
    if (result.events > LIMITS.eventsTotal) fail('反馈总数超限。', 'FEEDBACK_CAPACITY')
    for (const event of ledger.events) {
      if (operationIds.has(event.operationId)) fail('不同任务不能复用反馈操作标识。', 'FEEDBACK_CONFLICT')
      operationIds.add(event.operationId)
    }
    result[projection.status]++
    if (projection.status !== 'pending' && projection.statusAt === null) result.unknownStatusTimeTasks++
    if (projection.actualMinutes === null) result.unknownMinutesTasks++
    else { result.knownMinutesTasks++; result.knownMinutes += projection.actualMinutes; if (projection.actualMinutes === 0) result.zeroMinuteTasks++ }
    result.effectivePostponements += projection.effectivePostponements
  }
  return result
}
module.exports = { LIMITS, FeedbackError, createFeedbackLedger, validateFeedbackLedger, appendFeedback, summarizeFeedback }
