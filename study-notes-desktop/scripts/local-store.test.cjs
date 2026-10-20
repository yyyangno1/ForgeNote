const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createLocalStore } = require('../electron/local-store')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function setup(options) {
  await fs.mkdir(artifacts, { recursive: true })
  const directory = await fs.mkdtemp(path.join(artifacts, 'local-store-test-'))
  return { directory, store: createLocalStore(directory, options) }
}
const call = (store, method, url, data, params) => store.request({ method, url, data, params })
const save = (store, diaryDate, title = '我的中文日记') => call(store, 'POST', '/diary', { diaryDate, title, content: '## 学习\n**今天的收获**\n```js\nconst a = 1\n```', summary: '继续积累' })

test('日记按日期更新、重建存储实例仍保留、上一版备份存在', async () => {
  const { store, directory } = await setup()
  await save(store, '2026-10-15'); await save(store, '2026-10-15', '修改后的标题')
  const reopened = createLocalStore(directory)
  const list = await call(reopened, 'GET', '/diary/list')
  assert.equal(list.total, 1); assert.equal(list.records[0].title, '修改后的标题')
  assert.match((await call(reopened, 'GET', '/diary/2026-10-15')).content, /\*\*今天的收获\*\*/)
  const backup = JSON.parse(await fs.readFile(path.join(directory, 'notes.previous.json'), 'utf8'))
  assert.equal(backup.diaries[0].title, '我的中文日记')
  assert.deepEqual(await call(store, 'GET', '/diary/calendar', null, { year: 2026, month: 10 }), ['2026-10-15'])
  await call(store, 'DELETE', `/diary/${list.records[0].id}`)
  assert.equal((await call(store, 'GET', '/diary/list')).total, 0)
})

test('并行写入串行落盘，不丢记录；分页与筛选结果正确', async () => {
  const { store } = await setup()
  await Promise.all(Array.from({ length: 25 }, (_, i) => call(store, 'POST', '/todo', { content: `待办 ${i}`, dueDate: null, priority: 2, operationId: `parallel-${i}` })))
  const page = await call(store, 'GET', '/todo/list', null, { page: 2, size: 12 })
  assert.equal(page.total, 25); assert.equal(page.records.length, 12)
  const all = await call(store, 'GET', '/todo/list', null, { size: 100 })
  assert.equal(new Set(all.records.map(row => row.id)).size, 25)
  await Promise.all([save(store, '2026-10-15', '甲'), save(store, '2026-10-15', '乙')])
  assert.equal((await call(store, 'GET', '/diary/list')).total, 1)
})

test('待办更新清空日期、完成切换、今日到期、删除', async () => {
  const { store } = await setup({ now: () => new Date(2026, 9, 15, 12) })
  await call(store, 'POST', '/todo', { content: '一件小事', dueDate: '2026-10-15', priority: 1, operationId: 'create' })
  const row = (await call(store, 'GET', '/todo/list')).records[0]
  assert.equal((await call(store, 'GET', '/todo/today')).length, 1)
  await call(store, 'PUT', `/todo/${row.id}`, { content: '修改', dueDate: null, priority: 3, expectedRevision: 1, operationId: 'edit' })
  assert.equal((await call(store, 'GET', '/todo/list')).records[0].dueDate, null)
  assert.equal((await call(store, 'GET', '/todo/today')).length, 0)
  await call(store, 'PUT', `/todo/${row.id}/complete`, { status: 1, expectedRevision: 2, operationId: 'complete' })
  assert.equal((await call(store, 'GET', '/todo/list', null, { status: 1 })).total, 1)
  await call(store, 'PUT', `/todo/${row.id}/complete`, { status: 0, expectedRevision: 3, operationId: 'reopen' })
  assert.equal((await call(store, 'GET', '/todo/list', null, { status: 0 })).total, 1)
  await call(store, 'DELETE', `/todo/${row.id}`, { expectedRevision: 4, operationId: 'delete' })
  assert.equal((await call(store, 'GET', '/todo/list')).total, 0)
})

test('打卡幂等，跨月跨年连续天数和断签正确', async () => {
  let time = new Date(2026, 11, 31, 12)
  const { store } = await setup({ now: () => time })
  await call(store, 'POST', '/checkin'); await call(store, 'POST', '/checkin')
  assert.equal((await call(store, 'GET', '/checkin/stats')).totalDays, 1)
  time = new Date(2027, 0, 1, 12)
  assert.equal((await call(store, 'GET', '/checkin/stats')).streakDays, 1)
  await call(store, 'POST', '/checkin')
  assert.deepEqual(await call(store, 'GET', '/checkin/stats'), { checkedToday: true, streakDays: 2, totalDays: 2 })
  assert.deepEqual(await call(store, 'GET', '/checkin/calendar', null, { year: 2027, month: 1 }), ['2027-01-01'])
  time = new Date(2027, 0, 3, 12)
  assert.equal((await call(store, 'GET', '/checkin/stats')).streakDays, 0)
  await assert.rejects(call(store, 'POST', '/checkin', null, { date: '2027-01-02' }), /今日打卡/)
})

test('写入失败保留原文件且队列能够恢复', async () => {
  let fail = false
  const io = { ...fs, rename: async (...args) => { if (fail) throw new Error('Simulated disk error'); return fs.rename(...args) } }
  const { store, directory } = await setup({ io })
  await save(store, '2026-10-15')
  const original = await fs.readFile(path.join(directory, 'notes.json'), 'utf8')
  fail = true
  await assert.rejects(save(store, '2026-10-15', '失败的修改'), /Simulated disk error/)
  assert.equal(await fs.readFile(path.join(directory, 'notes.json'), 'utf8'), original)
  fail = false
  await save(store, '2026-10-15', '重试成功')
  assert.equal((await call(store, 'GET', '/diary/2026-10-15')).title, '重试成功')
})

test('损坏文件不会当作空库覆盖，路径依然可查看', async () => {
  const { store, directory } = await setup()
  await save(store, '2026-10-15')
  await fs.writeFile(path.join(directory, 'notes.json'), '{broken test data')
  await assert.rejects(save(store, '2026-10-16'), /已停止写入/)
  assert.equal(await fs.readFile(path.join(directory, 'notes.json'), 'utf8'), '{broken test data')
  assert.equal((await store.info()).dataPath, path.join(directory, 'notes.json'))
})

test('昵称、完整手动备份，以及非法日期和参数验证', async () => {
  const { store } = await setup()
  await call(store, 'PUT', '/local/settings', { nickname: '自己的小空间' })
  await save(store, '2026-10-15')
  const backup = JSON.parse(await fs.readFile((await store.backup()).filePath, 'utf8'))
  assert.equal(backup.settings.nickname, '自己的小空间'); assert.equal(backup.diaries.length, 1)
  await assert.rejects(save(store, '2026-02-30'), /有效日期/)
  await assert.rejects(call(store, 'GET', '/diary/list', null, { page: -1 }), /分页参数/)
  await assert.rejects(call(store, 'GET', '/diary/calendar', null, { year: 2026, month: 13 }), /月份格式/)
  await assert.rejects(call(store, 'POST', '/todo', { content: '  ', priority: 2, operationId: 'invalid' }), /待办格式/)
  await assert.rejects(call(store, 'GET', '/user/login'), /不支持/)
})
