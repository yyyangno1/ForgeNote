// Testable local/cloud adapter; pending keys are memory-only and never logged.
function stable(value) {
  return value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
}
export function createTodoClient(request, { local, uuid = () => crypto.randomUUID() }) {
  const pending = new Map()
  async function mutate(method, url, body, explicitId) {
    const key = JSON.stringify([method, url, stable(body)])
    if (!explicitId && !pending.has(key)) {
      if (pending.size >= 128) throw new Error('有较多尚未确认的待办请求，请先检查已保存结果后重试。')
      pending.set(key, uuid())
    }
    const data = { ...body, operationId: explicitId || pending.get(key) }
    // Leave the key in place on rejection: the data may have committed even
    // when its reply was lost. A retry must not become a second business action.
    const result = method === 'delete' ? await request.delete(url, { data }) : await request[method](url, data)
    if (!explicitId) pending.delete(key)
    return result
  }
  const idOf = todo => typeof todo === 'object' ? todo.id : todo
  return {
    create: (data, operationId) => local ? mutate('post', '/todo', data, operationId) : request.post('/todo', data),
    update: (id, data, expectedRevision) => local ? mutate('put', `/todo/${id}`, { ...data, expectedRevision }) : request.put(`/todo/${id}`, data),
    delete: todo => local ? mutate('delete', `/todo/${idOf(todo)}`, { expectedRevision: todo?.todoRevision }) : request.delete(`/todo/${idOf(todo)}`),
    toggleComplete: todo => local ? mutate('put', `/todo/${idOf(todo)}/complete`, { expectedRevision: todo?.todoRevision, status: todo?.status === 1 ? 0 : 1 }) : request.put(`/todo/${idOf(todo)}/complete`),
    getList: (status, page = 1, size = 20) => request.get('/todo/list', { params: { status, page, size } }),
    getToday: () => request.get('/todo/today')
  }
}
