// Adapt the pure event contract to a task, without I/O or model authority.
const feedback = require('./execution-feedback')
const own = (value, key) => Object.hasOwn(value, key)
const fail = message => { throw new feedback.FeedbackError(message) }
function statusOf(task) {
  if (task.execution) return task.executionStatus
  return task.completed ? task.closedReason === 'cancelled' ? 'cancelled' : 'completed' : 'pending'
}
const isPending = task => statusOf(task) === 'pending'
function resultOf(task) {
  if (task.execution) return feedback.validateFeedbackLedger(task.execution)
  return feedback.validateFeedbackLedger(feedback.createFeedbackLedger(task, { origin: 'legacy' }))
}
function summaryOf(tasks) { return feedback.summarizeFeedback(tasks.map(task => task.execution || feedback.createFeedbackLedger(task, { origin: 'legacy' }))) }
function validateState(state) {
  const ledgers = [], operationIds = new Set()
  for (const task of state.tasks) {
    if (!own(task, 'execution')) {
      if (own(task, 'executionStatus') || own(task, 'executionScheduleId')) fail('任务缺少执行账本。')
      continue
    }
    if (state.version !== 3 || !task.execution || task.execution.taskId !== task.id || !Number.isSafeInteger(task.taskRevision)) fail('执行账本版本或任务绑定不正确。')
    const result = feedback.validateFeedbackLedger(task.execution)
    const last = task.execution.events.at(-1)
    if (!last || task.execution.baseTaskRevision > task.taskRevision || task.taskRevision < last.expectedTaskRevision + 1) fail('任务版本早于执行记录。')
    if (task.executionStatus !== result.status || task.completed !== (result.status === 'completed') || (result.status === 'pending' ? own(task, 'closedReason') : task.closedReason !== result.status)) fail('任务执行投影与事件不一致。')
    if (!task.userFields?.includes('completed') || task.fields?.completed?.origin !== 'user' || task.fields.completed.status !== 'verified') fail('用户执行状态缺少保护。')
    if (task.executionScheduleId != null) {
      if (task.executionScheduleId !== result.schedule?.eventId || task.date !== result.schedule.date || task.startTime !== null || task.endTime !== null || !task.userFields.includes('date') || !task.userFields.includes('startTime')) fail('反馈改期归属或日期不一致。')
    }
    ledgers.push(task.execution)
    for (const event of task.execution.events) operationIds.add(event.operationId)
  }
  if (state.receipts?.some(receipt => operationIds.has(receipt.id))) fail('普通回执与反馈不能复用操作标识。')
  return feedback.summarizeFeedback(ledgers)
}
function apply(task, request, recordedAt) {
  const ledger = task.execution || feedback.createFeedbackLedger(task, { origin: 'legacy' })
  const before = feedback.validateFeedbackLedger(ledger)
  const result = feedback.appendFeedback(ledger, request, { taskRevision: task.taskRevision, recordedAt })
  if (result.duplicate) return false
  const next = result.projection
  task.execution = result.ledger
  task.executionStatus = next.status
  task.completed = next.status === 'completed'
  if (next.status === 'pending') delete task.closedReason
  else task.closedReason = next.status
  task.edited = true
  task.fields.completed = { origin: 'user', status: 'verified', evidence: null }
  if (!task.userFields.includes('completed')) task.userFields.push('completed')
  const changedSchedule = JSON.stringify(next.schedule) !== JSON.stringify(before.schedule)
  if (changedSchedule && next.schedule && (request.kind === 'postpone' || task.executionScheduleId === before.schedule?.eventId)) {
    task.date = next.schedule.date; task.startTime = null; task.endTime = null
    task.executionScheduleId = next.schedule.eventId
    for (const name of ['date', 'startTime']) {
      task.fields[name] = { origin: 'user', status: 'verified', evidence: null }
      if (!task.userFields.includes(name)) task.userFields.push(name)
    }
  }
  return true
}
function assertEnvelope(value) {
  const allowed = ['taskId', 'operationId', 'expectedTaskRevision', 'kind', 'happenedAt', 'reason', 'actualMinutes', 'plannedDate', 'targetEventId', 'replacement']
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('反馈请求不是普通数据对象。')
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) if (!allowed.includes(key) || !own(descriptor, 'value') || !descriptor.enumerable) fail('反馈请求包含不支持的字段。')
  if (Object.getOwnPropertySymbols(value).length || typeof value.taskId !== 'string') fail('反馈任务标识无效。')
}
module.exports = { statusOf, isPending, resultOf, summaryOf, validateState, apply, assertEnvelope }
