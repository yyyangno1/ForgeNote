// Pure local todo command boundary. No cloud API or filesystem authority.
const { createHash } = require('node:crypto')
const MAX_OPERATIONS = 100000
const KINDS = new Set(['create', 'update', 'setStatus', 'delete'])
class TodoMutationError extends Error {
  constructor(message, code = 'TODO_INVALID') { super(message); this.name = 'TodoMutationError'; this.code = code }
}
const fail = (message, code) => { throw new TodoMutationError(message, code) }
const own = (value, key) => Object.hasOwn(value, key)
function shape(value, allowed, required = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('待办请求必须是普通数据对象。')
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== 'string' || !allowed.includes(key) || !own(descriptor, 'value') || !descriptor.enumerable) fail('待办请求包含不支持的字段。')
  }
  if (required.some(key => !own(value, key))) fail('待办请求缺少目标、版本或操作标识，请重新打开页面。')
}
function integer(value, label, min = 0) {
  if (!Number.isSafeInteger(value) || value < min) fail(label + '格式不正确。')
  return value
}
function operationId(value) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value)) fail('待办操作标识无效。')
  return value
}
function date(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value) || !Number.isFinite(Date.parse(value + 'T12:00:00.000Z')) || new Date(value + 'T12:00:00.000Z').toISOString().slice(0, 10) !== value) fail('请选择有效日期。')
  return value
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  return value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
}
const digest = value => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')
function normalize(method, url, data) {
  const match = typeof url === 'string' && url.match(/^\/todo\/(\d+)(\/complete)?$/)
  const kind = method === 'POST' && url === '/todo' ? 'create' : method === 'PUT' && match ? match[2] ? 'setStatus' : 'update' : method === 'DELETE' && match && !match[2] ? 'delete' : null
  if (!kind) fail('不支持的本地待办修改。')
  const contentKeys = ['content', 'dueDate', 'plannedDate', 'priority', 'confirmDeadline']
  const fields = kind === 'create' || kind === 'update' ? contentKeys : kind === 'setStatus' ? ['status'] : []
  shape(data, ['operationId', ...(kind === 'create' ? [] : ['expectedRevision']), ...fields], ['operationId', ...(kind === 'create' ? ['content'] : ['expectedRevision']), ...(kind === 'update' ? ['content'] : kind === 'setStatus' ? ['status'] : [])])
  const input = { kind, todoId: kind === 'create' ? null : integer(Number(match[1]), '待办ID', 1) }
  const id = operationId(data.operationId)
  if (kind !== 'create') input.expectedRevision = integer(data.expectedRevision, '待办版本')
  if (kind === 'create' || kind === 'update') {
    if (typeof data.content !== 'string' || !data.content.trim() || data.content.length > 500) fail('待办格式不正确，或超出长度限制。')
    const priority = data.priority ?? 2
    if (![1, 2, 3].includes(priority)) fail('请选择有效优先级。')
    if (own(data, 'confirmDeadline') && typeof data.confirmDeadline !== 'boolean') fail('截止日期确认必须是布尔值。')
    input.fields = { content: data.content.trim(), dueDate: date(data.dueDate), priority }
    if (own(data, 'plannedDate')) input.fields.plannedDate = date(data.plannedDate)
    input.confirmDeadline = data.confirmDeadline === true
  }
  if (kind === 'setStatus') {
    if (![0, 1].includes(data.status)) fail('请提供目标完成状态0或1，不能反转旧状态。')
    input.status = data.status
  }
  return { ...input, operationId: id, requestHash: digest(input) }
}
function validateMetadata(state) {
  if (![1, 2].includes(state.version)) fail('记录版本不受支持。')
  if (state.version === 1) {
    if (own(state, 'todoOperations') || state.todos.some(row => own(row, 'todoRevision'))) fail('旧记录版本不能包含新待办修订或回执。')
    return
  }
  const operations = state.todoOperations
  if (!Array.isArray(operations) || operations.length > MAX_OPERATIONS || Reflect.ownKeys(operations).length !== operations.length + 1) fail('待办回执数量或类型无效。')
  for (let index = 0; index < operations.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(operations, index)
    if (!descriptor || !own(descriptor, 'value') || !descriptor.enumerable) fail('待办回执不能包含空位或访问器。')
  }
  const rows = new Map(state.todos.map(row => [row.id, row])), seen = new Set(), last = new Map()
  for (const row of state.todos) if (own(row, 'todoRevision')) integer(row.todoRevision, '待办版本')
  for (const receipt of operations) {
    shape(receipt, ['operationId', 'requestHash', 'kind', 'todoId', 'revision'], ['operationId', 'requestHash', 'kind', 'todoId', 'revision'])
    operationId(receipt.operationId); integer(receipt.todoId, '回执待办ID', 1); integer(receipt.revision, '回执修订')
    if (seen.has(receipt.operationId) || !KINDS.has(receipt.kind) || typeof receipt.requestHash !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.requestHash) || receipt.todoId >= state.nextIds.todo || (receipt.kind === 'create' && receipt.revision !== 1)) fail('待办回执标识、摘要或类型不正确。')
    const previous = last.get(receipt.todoId)
    if (previous && (previous.kind === 'delete' || receipt.kind === 'create' || (receipt.kind === 'setStatus' ? ![previous.revision, previous.revision + 1].includes(receipt.revision) : receipt.revision !== previous.revision + 1))) fail('待办回执顺序错误、断档或删除后复活。')
    seen.add(receipt.operationId); last.set(receipt.todoId, receipt)
  }
  for (const [id, receipt] of last) {
    const row = rows.get(id)
    if (receipt.kind === 'delete' ? Boolean(row) : !row || (row.todoRevision ?? 0) !== receipt.revision) fail('待办状态与回执修订不一致。')
  }
}
function apply(state, method, url, data, timestamp) {
  validateMetadata(state)
  const request = normalize(method, url, data), operations = state.todoOperations || []
  const prior = operations.find(row => row.operationId === request.operationId)
  const response = receipt => ({ id: receipt.todoId, todoRevision: receipt.revision, deleted: receipt.kind === 'delete' })
  if (prior) {
    if (prior.requestHash !== request.requestHash) fail('同一待办操作标识不能用于不同修改。', 'TODO_OPERATION_CONFLICT')
    return { state, duplicate: true, result: response(prior) }
  }
  if (operations.length >= MAX_OPERATIONS) fail('待办操作历史达到上限，未裁剪或保存新操作。', 'TODO_CAPACITY')
  if (typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp)) || new Date(timestamp).toISOString() !== timestamp) fail('待办写入时间无效。')
  const existing = request.kind === 'create' ? null : state.todos.find(row => row.id === request.todoId)
  if (request.kind !== 'create' && !existing) fail('这条待办已不存在。', 'TODO_MISSING')
  if (existing && request.expectedRevision !== (existing.todoRevision ?? 0)) fail('待办版本已变化，请重新打开待办后保存；未覆盖新内容。', 'TODO_STALE')
  const id = existing?.id ?? state.nextIds.todo, currentRevision = existing?.todoRevision ?? 0
  if (currentRevision === Number.MAX_SAFE_INTEGER || (request.kind === 'create' && (id === Number.MAX_SAFE_INTEGER || state.todos.length >= 100000))) fail('待办编号或修订达到上限。', 'TODO_CAPACITY')
  const noStatusChange = request.kind === 'setStatus' && existing.status === request.status
  const revision = noStatusChange ? currentRevision : currentRevision + 1
  let todo
  if (request.kind === 'create') todo = { id, status: 0, deadlineOrigin: 'user', createTime: timestamp, updateTime: timestamp, ...request.fields, todoRevision: revision }
  if (request.kind === 'update') {
    todo = { ...existing, ...request.fields, updateTime: timestamp, todoRevision: revision }
    if (existing.dueDate !== request.fields.dueDate || request.confirmDeadline) { todo.deadlineOrigin = 'user'; todo.deadlineEvidence = null }
  }
  if (request.kind === 'setStatus') todo = noStatusChange ? existing : { ...existing, status: request.status, updateTime: timestamp, todoRevision: revision }
  const receipt = { operationId: request.operationId, requestHash: request.requestHash, kind: request.kind, todoId: id, revision }
  const next = { ...state, version: 2, nextIds: { ...state.nextIds, todo: request.kind === 'create' ? id + 1 : state.nextIds.todo }, todos: request.kind === 'create' ? [...state.todos, todo] : request.kind === 'delete' ? state.todos.filter(row => row.id !== id) : state.todos.map(row => row.id === id ? todo : row), todoOperations: [...operations, receipt] }
  validateMetadata(next)
  return { state: next, duplicate: false, result: response(receipt) }
}
module.exports = { MAX_OPERATIONS, TodoMutationError, normalize, validateMetadata, apply }
