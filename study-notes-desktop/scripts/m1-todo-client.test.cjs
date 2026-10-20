const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLocalStore } = require('../electron/local-store')
const fs = require('node:fs/promises')
const path = require('node:path')
const clientModule = import('../src/utils/todo-client.mjs')
test('本地适配器发送目标状态、CAS及删除body；重发复用ID', async () => {
  const { createTodoClient } = await clientModule, calls = []; let fail = true, sequence = 0
  const request = Object.fromEntries(['post', 'put', 'delete', 'get'].map(method => [method, async (...args) => { calls.push([method, ...args]); if (fail) throw Error('Synthetic lost reply'); return { ok: true } }]))
  const client = createTodoClient(request, { local: true, uuid: () => `client-${++sequence}` }), todo = { id: 3, todoRevision: 7, status: 0 }
  await assert.rejects(client.toggleComplete(todo)); fail = false; await client.toggleComplete(todo)
  assert.deepEqual(calls[0], ['put', '/todo/3/complete', { expectedRevision: 7, status: 1, operationId: 'client-1' }])
  assert.deepEqual(calls[0], calls[1])
  await client.delete(todo)
  assert.deepEqual(calls[2], ['delete', '/todo/3', { data: { expectedRevision: 7, operationId: 'client-2' } }])
  await client.update(3, { content: '改名', dueDate: null, priority: 2 }, 7)
  assert.equal(calls[3][2].expectedRevision, 7)
})
test('云端保留旧REST负载，不产生本地ID或发送CAS', async () => {
  const { createTodoClient } = await clientModule, calls = []
  const request = Object.fromEntries(['post', 'put', 'delete', 'get'].map(method => [method, async (...args) => { calls.push([method, ...args]) }]))
  const client = createTodoClient(request, { local: false, uuid: () => { throw Error('Cloud must not create a local nonce') } }), body = { content: '云端待办', dueDate: null, priority: 2 }
  await client.create(body, 'ignored-local-id'); await client.update(2, body, 7); await client.delete({ id: 2, todoRevision: 7 }); await client.toggleComplete({ id: 2, todoRevision: 7, status: 1 })
  assert.deepEqual(calls, [['post', '/todo', body], ['put', '/todo/2', body], ['delete', '/todo/2'], ['put', '/todo/2/complete']])
})
test('真实本地创建成功但回复丢失：改草稿复用意图ID不能再建一条', async () => {
  const { createTodoClient } = await clientModule
  const artifacts = path.resolve(__dirname, '../ui-artifacts'); await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-todo-client-')), store = createLocalStore(root)
  let lose = true
  const client = createTodoClient({ post: async (url, data) => { const result = await store.request({ method: 'POST', url, data }); if (lose) { lose = false; throw Error('Synthetic reply lost') }; return result } }, { local: true })
  const original = { content: '同一创建意图', dueDate: null, priority: 2 }
  await assert.rejects(client.create(original, 'editor-intent'))
  await assert.rejects(client.create({ ...original, content: '失败后修改草稿' }, 'editor-intent'), error => error.code === 'TODO_OPERATION_CONFLICT')
  await client.create(original, 'editor-intent')
  const state = await store.snapshot()
  assert.equal(state.todos.length, 1); assert.equal(state.todos[0].content, original.content)
  assert.equal(state.todoOperations.length, 1)
})
test('两个并发相同客户端创建只一次；成功后明确新创建仍可同名', async () => {
  const { createTodoClient } = await clientModule, calls = []; let sequence = 0
  let release; const gate = new Promise(resolve => { release = resolve })
  const client = createTodoClient({ post: async (_, body) => { calls.push(body); await gate; return {} } }, { local: true, uuid: () => `op-${++sequence}` })
  const first = client.create({ content: '同名' }), second = client.create({ content: '同名' })
  release(); await Promise.all([first, second])
  assert.equal(calls[0].operationId, calls[1].operationId)
  await client.create({ content: '同名' })
  assert.notEqual(calls[2].operationId, calls[0].operationId)
})
test('未确认请求缓存有界，不静默淘汰旧ID或自动刷新CAS', async () => {
  const { createTodoClient } = await clientModule, calls = []; let sequence = 0
  const client = createTodoClient({ put: async (_, body) => { calls.push(body); throw Error('Synthetic failure') } }, { local: true, uuid: () => `op-${++sequence}` })
  for (let id = 0; id < 128; id++) await assert.rejects(client.toggleComplete({ id, status: 0, todoRevision: 1 }))
  await assert.rejects(client.toggleComplete({ id: 129, status: 0, todoRevision: 1 }), /尚未确认/)
  await assert.rejects(client.toggleComplete({ id: 0, status: 0, todoRevision: 1 }))
  assert.equal(calls[0].operationId, calls.at(-1).operationId)
  assert.equal(calls.at(-1).expectedRevision, 1)
})
