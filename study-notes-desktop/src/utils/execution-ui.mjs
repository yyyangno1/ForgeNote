export const executionLabels = Object.freeze({ complete: '完成', cancel: '取消', reopen: '重开', postpone: '改期', report: '补记实际用时' })
export const statusLabels = Object.freeze({ pending: '待进行', completed: '已完成', cancelled: '已取消' })
export function executionStatus(task) { return task.executionResult?.status || task.executionStatus || (task.completed ? task.closedReason === 'cancelled' ? 'cancelled' : 'completed' : 'pending') }
export function toBeijingInput(value) {
  if (value === null || value === undefined) return ''
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw Error('记录中的时间无效。')
  return new Date(Date.parse(value) + 8 * 60 * 60 * 1000).toISOString().slice(0, -1)
}
export function fromBeijingInput(value) {
  if (value === '') return null
  const match = typeof value === 'string' && value.match(/^([1-9]\d{3}-\d\d-\d\d)T([0-2]\d):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?$/)
  if (!match || Number(match[2]) > 23) throw Error('请选择有效的北京时间，或留空表示未知。')
  const local = `${match[1]}T${match[2]}:${match[3]}:${match[4] || '00'}.${(match[5] || '').padEnd(3, '0')}Z`
  if (!Number.isFinite(Date.parse(local)) || new Date(local).toISOString() !== local) throw Error('请选择有效的北京时间。')
  const utc = new Date(Date.parse(local) - 8 * 60 * 60 * 1000).toISOString()
  if (!/^[1-9]\d{3}-/.test(utc)) throw Error('时间超出支持范围。')
  return utc
}
function validDate(value) { return typeof value === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value + 'T12:00:00.000Z')) && new Date(value + 'T12:00:00.000Z').toISOString().slice(0, 10) === value }
export function feedbackRequest({ task, form, openedAt, operationId, target = null }) {
  const kind = target?.kind || form.kind
  if (!Object.hasOwn(executionLabels, kind) || typeof form.reason !== 'string' || form.reason.length > 1000) throw Error('反馈动作或理由无效。')
  const content = { happenedAt: fromBeijingInput(form.happenedAt), reason: form.reason }
  if (form.actualMode === 'unknown') content.actualMinutes = null
  else if (form.actualMode === 'value') {
    const text = String(form.actualMinutes)
    if (!/^\d+$/.test(text) || Number(text) > 1000000) throw Error('实际分钟数请填写0–1,000,000的整数；未知请明确选择“未知”。')
    content.actualMinutes = Number(text)
  } else if (form.actualMode !== 'keep' || kind === 'report') throw Error('补记实际用时需选择明确未知或填写分钟数。')
  if (kind === 'postpone') { if (!validDate(form.plannedDate)) throw Error('改期请选择有效的绝对日期。'); content.plannedDate = form.plannedDate }
  const common = { taskId: task.id, operationId, expectedTaskRevision: task.taskRevision }
  return target ? { ...common, kind: 'correct', happenedAt: openedAt, reason: '', targetEventId: target.operationId, replacement: content } : { ...common, kind, ...content }
}
export function executionHistory(ledger) {
  const rows = [], byId = new Map()
  for (const event of ledger?.events || []) {
    if (event.kind === 'correct') {
      const row = byId.get(event.targetEventId)
      if (row) { row.content = { ...event.replacement }; row.correctionCount++; row.latestCorrection = event.operationId }
    } else {
      const row = { operationId: event.operationId, kind: event.kind, content: { happenedAt: event.happenedAt, reason: event.reason, ...(Object.hasOwn(event, 'actualMinutes') ? { actualMinutes: event.actualMinutes } : {}), ...(event.kind === 'postpone' ? { plannedDate: event.plannedDate } : {}) }, correctionCount: 0, recordedAt: event.recordedAt }
      rows.push(row); byId.set(row.operationId, row)
    }
  }
  return rows.reverse()
}
