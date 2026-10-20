const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { writeRestoreAudit } = require('../electron/restore-audit')
const { readRestoreHistory, LIMITS } = require('../electron/restore-history')
const { RULE_VERSION } = require('../electron/learning-guards')
const { fixture } = require('./m1-restore-process-helper.cjs')
const { createDataCoordinator } = require('../electron/data-coordinator')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function setup() { await fs.mkdir(artifacts, { recursive: true }); return fs.mkdtemp(path.join(artifacts, 'm1-history-')) }
const descriptor = { sourceFingerprint: 'a'.repeat(64), identityFingerprint: 'b'.repeat(64), summary: { diaries: 0, todos: 0, checkins: 0, tasks: 0, conversionVersion: 'restore-candidate/1', ruleVersion: RULE_VERSION, backupCreatedAt: null } }
async function request(root, id = randomUUID()) { await writeRestoreAudit(root, id, 'request', descriptor); return id }
async function result(root, id, committed = true) { await writeRestoreAudit(root, id, 'result', { committed, status: committed === true ? 'committed' : committed === false ? 'cancelled' : 'needs-reload', reloadRequired: true }) }
function unknown(value) { assert.equal(value.committed, 'unknown'); assert.equal(value.status, 'history-unconfirmed'); for (const secret of ['PRIVATE-', 'token', 'documentId', 'leaseId', artifacts]) assert.equal(JSON.stringify(value).includes(secret), false) }

test('辅助审计空/缺失目录只读，不创建任何文件', async () => {
  const root = await setup(); assert.equal(await readRestoreHistory(path.join(root, 'absent')), null); assert.deepEqual(await fs.readdir(root), [])
  assert.equal(await readRestoreHistory(root), null); assert.deepEqual(await fs.readdir(root), [])
  await fs.mkdir(path.join(root, 'restore-history')); assert.equal(await readRestoreHistory(root), null); assert.deepEqual(await fs.readdir(path.join(root, 'restore-history')), [])
})
test('只有request或只有result均未确认，不能从计数或成功结果单独推断', async () => {
  const pending = await setup(); await request(pending); unknown(await readRestoreHistory(pending))
  const orphan = await setup(); await result(orphan, randomUUID()); unknown(await readRestoreHistory(orphan))
})
test('一个完整合法操作对返回已记录的历史结果，不带入权限和指纹', async () => {
  for (const committed of [true, false, 'unknown']) {
    const root = await setup(), id = await request(root); await result(root, id, committed)
    const value = await readRestoreHistory(root); assert.equal(value.committed, committed); assert.equal(value.historical, true)
    assert.deepEqual(Object.keys(value).sort(), ['auditWarning', 'committed', 'historical', 'status', 'time'])
    for (const secret of [id, descriptor.sourceFingerprint, root]) assert.equal(JSON.stringify(value).includes(secret), false)
  }
})
test('不同operationId不能拼成完整对，文件名与记录id必须一致', async () => {
  const root = await setup(), id = await request(root); await result(root, randomUUID()); unknown(await readRestoreHistory(root))
  const other = await setup(), first = await request(other)
  await fs.rename(path.join(other, 'restore-history', first + '.request.json'), path.join(other, 'restore-history', randomUUID() + '.request.json'))
  unknown(await readRestoreHistory(other)); assert.notEqual(first, id)
})
test('多次完整记录不按mtime或回拨的时钟推断最后结果', async () => {
  const root = await setup()
  for (const [time, committed] of [['2027-10-17T00:00:00.000Z', true], ['2025-10-17T00:00:00.000Z', false]]) {
    const id = await request(root); await result(root, id, committed)
    for (const stage of ['request', 'result']) { const file = path.join(root, 'restore-history', id + '.' + stage + '.json'), record = JSON.parse(await fs.readFile(file)); record.time = time; await fs.writeFile(file, JSON.stringify(record)) }
  }
  const value = await readRestoreHistory(root); assert.equal(value.status, 'history-multiple'); assert.equal(value.committed, 'unknown'); assert.equal(value.time, null)
  await request(root); unknown(await readRestoreHistory(root))
})
test('截断、额外私密字段、假计数/枚举/时间/版本均返回固定未知，不外泄', async () => {
  const mutations = [record => { record.privateBody = 'PRIVATE-BODY' }, record => { record.counts.diaries = 'PRIVATE-TEXT' }, record => { record.time = 'PRIVATE-TIME' }, record => { record.version = 2 }, record => { record.confirmationVersion = 'future/2' }, record => { record.sourceFingerprint = 123 }]
  for (const mutate of mutations) {
    const root = await setup(), id = await request(root), file = path.join(root, 'restore-history', id + '.request.json'), record = JSON.parse(await fs.readFile(file))
    mutate(record); await fs.writeFile(file, JSON.stringify(record)); unknown(await readRestoreHistory(root))
  }
  const root = await setup(), id = await request(root); await fs.writeFile(path.join(root, 'restore-history', id + '.request.json'), '{PRIVATE-TRUNCATED'); unknown(await readRestoreHistory(root))
})
test('成功枚举不能与未提交/不需重载矛盾，结果额外字段也拒绝', async () => {
  for (const change of [{ committed: false }, { reloadRequired: false }, { status: 'future' }, { privateBody: 'PRIVATE-RESULT' }]) {
    const root = await setup(), id = await request(root); await result(root, id)
    const file = path.join(root, 'restore-history', id + '.result.json'), record = JSON.parse(await fs.readFile(file)); Object.assign(record, change); await fs.writeFile(file, JSON.stringify(record)); unknown(await readRestoreHistory(root))
  }
})
test('仅已知临时记录不作为确认；未知文件名不被当成功历史', async () => {
  const root = await setup(); await fs.mkdir(path.join(root, 'restore-history'))
  await fs.writeFile(path.join(root, 'restore-history', randomUUID() + '.request.' + randomUUID() + '.tmp'), 'PRIVATE-UNPUBLISHED')
  assert.equal(await readRestoreHistory(root), null)
  await fs.writeFile(path.join(root, 'restore-history', 'PRIVATE-NAME.json'), 'PRIVATE-BODY'); unknown(await readRestoreHistory(root))
})
test('条目/单文件/全批字节预算均封顶，私有选项不能提高上限', async () => {
  const root = await setup(), id = await request(root); await result(root, id)
  for (const limits of [{ entries: 1 }, { fileBytes: 1 }, { totalBytes: 1 }, { fileBytes: LIMITS.fileBytes + 1 }, { activeMs: 0 }]) unknown(await readRestoreHistory(root, { limits }))
  const file = path.join(root, 'restore-history', id + '.request.json'); await fs.writeFile(file, 'x'.repeat(LIMITS.fileBytes + 1)); unknown(await readRestoreHistory(root))
})
test('扫描时间预算在文件读前/读后生效，不依赖日期时钟', async () => {
  const root = await setup(); await request(root); let opened = 0, ticks = 0
  const io = { ...fs, open: async (...args) => { opened++; return fs.open(...args) } }
  unknown(await readRestoreHistory(root, { io, clock: () => ticks++ ? 3000 : 0 })); assert.equal(opened, 0)
  ticks = 0; unknown(await readRestoreHistory(root, { io, clock: () => ++ticks > 3 ? 3000 : 0 })); assert.equal(opened, 1)
})
test('真实硬链接和junction不能成为可采信的审计来源，外部内容保持', async () => {
  const root = await setup(), id = await request(root), original = path.join(root, 'restore-history', id + '.request.json'), linked = path.join(root, 'private-copy.json'), before = await fs.readFile(original)
  await fs.link(original, linked); unknown(await readRestoreHistory(root)); assert.deepEqual(await fs.readFile(linked), before)
  const other = await setup(), outside = await setup(), otherId = await request(outside), target = path.join(outside, 'restore-history')
  await fs.symlink(target, path.join(other, 'restore-history'), process.platform === 'win32' ? 'junction' : 'dir'); unknown(await readRestoreHistory(other))
  assert.deepEqual(await fs.readdir(target), [otherId + '.request.json'])
})
test('读取完毕后目录被替换也不能采纳旧快照，句柄始终关闭', async () => {
  const root = await setup(), id = await request(root); await result(root, id); let closed = false
  const io = { ...fs, opendir: async directory => {
    const actual = await fs.opendir(directory)
    return { async *[Symbol.asyncIterator]() { for await (const item of actual) yield item; await fs.rename(directory, directory + '-moved'); await fs.mkdir(directory) }, close: async () => { closed = true; await actual.close().catch(() => {}) } }
  } }
  unknown(await readRestoreHistory(root, { io })); assert.equal(closed, true); assert.deepEqual(await fs.readdir(path.join(root, 'restore-history')), [])
})
test('审计读取权限错误不使普通日记读取/保存依赖辅助元数据', async () => {
  const f = await fixture({ scale: 'small' }); await fs.mkdir(path.join(f.root, 'restore-history')); await fs.writeFile(path.join(f.root, 'restore-history', 'bad.json'), '{PRIVATE-AUDIT')
  unknown(await readRestoreHistory(f.root)); unknown(await readRestoreHistory(f.root, { io: { ...fs, realpath: async () => { throw Object.assign(Error('PRIVATE-PATH'), { code: 'EACCES' }) } } }))
  const c = await createDataCoordinator(f.root); assert.equal(c.status().phase, 'ready')
  const before = await c.invoke(c.session(), 'local', 'request', { method: 'GET', url: '/diary/list', params: { page: 1, size: 1 } }); assert.equal(before.total, 31)
  const saved = await c.invoke(c.session(), 'local', 'request', { method: 'PUT', url: '/local/settings', data: { nickname: '合成普通保存' } }); assert.equal(saved.nickname, '合成普通保存')
})
