const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService, normalizeLearningState } = require('../electron/learning')
const { backupPersonal } = require('../electron/backup')
const { digest, sourceRevision } = require('../electron/learning-policy')
const { LIMITS, loadBackupInput, validateBackupStates } = require('../electron/restore-input')
const { makeCorpus } = require('./m1-fixtures.cjs')
const root = path.resolve(__dirname, '../ui-artifacts')
const id = '2026-10-17T00-00-00-000Z-acde1234'
const clone = value => JSON.parse(JSON.stringify(value))
async function bundle({ scale = 'small', seed = 101, change, manifestChange } = {}) {
  await fs.mkdir(root, { recursive: true })
  const folder = await fs.mkdtemp(path.join(root, 'm1-restore-input-'))
  const { notes, learning } = makeCorpus({ scale, seed })
  if (change) change(notes, learning)
  const files = [{ name: 'notes-' + id + '.json', sha256: digest(notes) }, { name: 'learning-' + id + '.json', sha256: digest(learning) }]
  await fs.writeFile(path.join(folder, files[0].name), JSON.stringify(notes, null, 2))
  await fs.writeFile(path.join(folder, files[1].name), JSON.stringify(learning, null, 2))
  const manifest = { version: 1, complete: true, id, files }
  if (manifestChange) manifestChange(manifest)
  const manifestPath = path.join(folder, 'backup-' + id + '.json')
  await fs.writeFile(manifestPath, JSON.stringify(manifest))
  return { folder, manifestPath, notes, learning, notesPath: path.join(folder, files[0].name), learningPath: path.join(folder, files[1].name) }
}
async function hashes(folder) {
  const entries = await fs.readdir(folder)
  return Promise.all(entries.map(async name => [name, digest((await fs.readFile(path.join(folder, name))).toString('base64'))]))
}
for (const [scale, seed] of [['empty', 101], ['small', 101], ['long', 101], ['target', 101], ['target', 202], ['target', 303]]) {
  test('只读完整备份：' + scale + '/' + seed, async () => {
    const b = await bundle({ scale, seed }), before = await hashes(b.folder)
    const result = await loadBackupInput(b.manifestPath)
    assert.deepEqual(result.notes, b.notes); assert.deepEqual(result.learning.tasks, b.learning.tasks)
    assert.equal(result.summary.tasks, b.learning.tasks.length)
    assert.equal(result.summary.diaries, b.notes.diaries.length)
    assert.match(result.fingerprint, /^[0-9a-f]{64}$/)
    assert.deepEqual(await hashes(b.folder), before, 'Validation must not change any input file')
  })
}
test('真实生成器备份、默认空模型以及已删除任务的最小引用兼容', async () => {
  const b = await bundle({ scale: 'empty' })
  let calls = 0
  const store = createLocalStore(path.join(b.folder, 'personal'))
  const service = createLearningService(path.join(store.directory, 'learning'), { store, secureStorage: {}, fetchImpl: () => { calls++; throw Error('No model calls allowed') } })
  await store.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-17', title: '真实生成路径', content: '仅合成测试', summary: '' } })
  await service.saveTask({ title: '人工学习任务', priority: 2, minutes: 30, date: null, startTime: null, deadline: null })
  const state = JSON.parse(await fs.readFile(service.statePath))
  state.dismissedRecords = [{ subject: 'vue', actionKind: 'learn', sourceTodoId: null, sources: [{ kind: 'diary', id: 1 }] }]
  await fs.writeFile(service.statePath, JSON.stringify(state))
  const backup = await backupPersonal(store, service)
  const notesPath = path.join(store.directory, 'notes.json')
  const original = await fs.readFile(notesPath), learningOriginal = await fs.readFile(service.statePath)
  const result = await loadBackupInput(backup.manifestPath)
  assert.equal(result.summary.tasks, 1); assert.equal(result.summary.diaries, 1); assert.equal(calls, 0)
  assert.deepEqual(await fs.readFile(notesPath), original); assert.deepEqual(await fs.readFile(service.statePath), learningOriginal)
})
test('真实分析、来源、运行记录及删除回执生成的完整备份兼容', async () => {
  const now = () => new Date('2026-10-20T04:00:00.000Z')
  const b = await bundle({ scale: 'empty' }), store = createLocalStore(path.join(b.folder, 'personal'), { now })
  let calls = 0
  const service = createLearningService(path.join(store.directory, 'learning'), { store, now, secureStorage: {}, fetchImpl: async (_, options) => {
    calls++
    const input = JSON.parse(JSON.parse(options.body).messages[1].content)
    const diary = input.sources?.find(row => row.kind === 'diary')
    const value = input.facts ? { review: '仅合成复盘', suggestion: '仅合成建议', estimates: input.tasks.map(task => ({ taskId: task.taskId, minutes: 30 })) } : { facts: [], observations: [], tasks: [{ title: '练习Vue', minutes: 30, priority: 2, deadline: null, sources: [{ kind: 'diary', id: diary.id, quote: diary.content }] }], directionQuestion: null }
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }], usage: { total_tokens: 1 } }))
  } })
  await store.request({ method: 'POST', url: '/diary', data: { diaryDate: '2026-10-17', title: '合成分析', content: '今天学习Vue半小时。我计划明天练习Vue。', summary: '' } })
  await service.saveConfig({ baseUrl: 'http://127.0.0.1:1/v1', model: 'synthetic', maxTokens: 1024, temperature: 0.2, timeoutMs: 15000 })
  const state = await service.analyze()
  assert.ok(state.analysis); assert.equal(state.runs[0].status, 'success'); assert.equal(calls, 2)
  assert.ok(state.tasks.length > 0)
  const backup = await backupPersonal(store, service), result = await loadBackupInput(backup.manifestPath)
  assert.equal(result.summary.staleReferences, 0); assert.ok(result.learning.analysis.facts.length > 0)
  const task = state.tasks[0]
  await service.deleteTask({ id: task.id, expectedTaskRevision: task.taskRevision, operationId: 'synthetic-delete' })
  const deleted = await backupPersonal(store, service)
  assert.equal((await loadBackupInput(deleted.manifestPath)).learning.dismissedRecords.length, 1)
  assert.equal(calls, 2, 'Loading backups must not invoke the provider')
})
test('历史v1按原对象摘要读取，归一化不改输入或捏造完成时间', async () => {
  const b = await bundle({ change: (_, learning) => {
    learning.version = 1; delete learning.revision
    for (const task of learning.tasks) { delete task.fields; delete task.userFields; delete task.actionVerified }
  } })
  const before = digest(b.learning), output = normalizeLearningState(b.learning)
  assert.equal(digest(b.learning), before); assert.equal(output.version, 2)
  const result = await loadBackupInput(b.manifestPath)
  assert.equal(result.summary.learningVersion, 1); assert.equal(result.learning.version, 2)
  assert.equal(result.learning.tasks[0].completed, b.learning.tasks[0].completed)
  assert.equal(result.learning.tasks[0].completedAt, undefined)
})
test('v1摘要接受空白排版，字节指纹仍绑定实际文件', async () => {
  const b = await bundle()
  const first = await loadBackupInput(b.manifestPath)
  await fs.writeFile(b.notesPath, '\n  ' + JSON.stringify(b.notes) + '\n')
  const second = await loadBackupInput(b.manifestPath)
  assert.deepEqual(second.notes, first.notes); assert.notEqual(second.fingerprint, first.fingerprint)
  b.notes.settings.nickname = '已被换掉'
  await fs.writeFile(b.notesPath, JSON.stringify(b.notes))
  await assert.rejects(loadBackupInput(b.manifestPath), /摘要不一致/)
})
const invalid = [
  ['未来记录版本', n => { n.version = 99 }],
  ['重复日记ID', n => { n.diaries[1].id = n.diaries[0].id }],
  ['重复日记日期', n => { n.diaries[1].diaryDate = n.diaries[0].diaryDate }],
  ['非法日期', n => { n.diaries[0].diaryDate = '2026-02-30' }],
  ['重复打卡', n => { n.checkins.push(n.checkins[0]) }],
  ['计数器溢出', n => { n.nextIds.diary = Number.MAX_SAFE_INTEGER + 1 }],
  ['错误待办枚举', n => { n.todos[0].status = 7 }],
  ['非日期计划字段', n => { n.todos[0].plannedDate = false }],
  ['时间戳归一化不能掩盖坏日期', n => { n.diaries[0].createTime = '2026-02-30T00:00:00.000Z' }],
  ['未来学习版本', (_, l) => { l.version = 99 }],
  ['重复任务ID', (_, l) => { l.tasks[1].id = l.tasks[0].id }],
  ['错误布尔值', (_, l) => { l.preferences.useRecordedMinutes = 'false' }],
  ['任务来源枚举', (_, l) => { l.tasks[0].fields.title.origin = 'model_verified' }],
  ['来源负数ID', (_, l) => { l.tasks[0].sources = [{ kind: 'diary', id: -1, revision: 'x' }] }],
  ['第一条来源缺版本', (_, l) => { l.tasks[0].sources = [{ kind: 'diary', id: 1 }] }],
  ['任务计划日期错误类型', (_, l) => { l.tasks[0].date = false }],
  ['字符串假值不能绕过来源检查', (_, l) => { l.tasks[0].manualTask = 'false' }],
  ['旧版保护标志错误类型', (_, l) => { l.tasks[0].legacyProtected = {} }],
  ['待办关联错误类型', (_, l) => { l.tasks[0].sourceTodoId = false }],
  ['重复回执ID', (_, l) => { l.receipts = [{ id: 'x', payload: 'a'.repeat(64) }, { id: 'x', payload: 'b'.repeat(64) }] }],
  ['运行记录错误枚举', (_, l) => { l.runs = [{ id: 'run', stage: 'testing', status: 'fake', time: '2026-10-17T00:00:00.000Z' }] }],
  ['明文Key字段', (_, l) => { l.config.apiKey = 'SYNTHETIC-ONLY' }],
  ['Key非法类型', (_, l) => { l.config.encryptedKey = {} }],
  ['跨域凭据声明', (_, l) => { l.config.credentialOrigin = 'https://other.invalid' }],
  ['危险对象键', n => { n.settings = JSON.parse('{"nickname":"我","__proto__":{"polluted":true}}') }],
  ['未知顶层执行字段', n => { n.command = 'not-executed' }],
  ['深嵌套', (_, l) => { l.extra = {}; let item = l.extra; for (let i = 0; i < 40; i++) item = item.next = {} }],
  ['事实错误类型', (_, l) => { l.analysis = { facts: [false], observations: [], inputSources: [] } }]
]
for (const [label, change] of invalid) test('无写入拒绝：' + label, async () => {
  const b = await bundle({ change }), before = await hashes(b.folder)
  await assert.rejects(loadBackupInput(b.manifestPath), error => /备份校验失败/.test(error.message) && !/目录不可读|文件缺失|文件类型/.test(error.message), 'Must reach the semantic validator, not pass on an unrelated I/O denial')
  assert.deepEqual(await hashes(b.folder), before)
})
for (const [label, manifestChange] of [
  ['未来清单版本', m => { m.version = 2 }], ['未完成', m => { m.complete = false }],
  ['批次错误类型', m => { m.id = [m.id] }],
  ['重复文件', m => { m.files[1] = m.files[0] }], ['混批', m => { m.files[1].name = 'learning-other.json' }],
  ['相对穿越', m => { m.files[0].name = '../outside.json' }], ['绝对路径', m => { m.files[0].name = 'C:\\outside.json' }],
  ['备用数据流', m => { m.files[0].name += ':stream' }], ['伪造摘要', m => { m.files[0].sha256 = '0'.repeat(64) }]
]) test('清单边界：' + label, async () => { const b = await bundle({ manifestChange }); await assert.rejects(loadBackupInput(b.manifestPath), /备份校验失败/) })
test('缺文件、截断与非法UTF8不能当空库', async () => {
  for (const bytes of [Buffer.from('{'), Buffer.from([0xff]), Buffer.alloc(0)]) {
    const b = await bundle(); await fs.writeFile(b.notesPath, bytes)
    await assert.rejects(loadBackupInput(b.manifestPath), /UTF-8 JSON/)
  }
  const b = await bundle(); await fs.rename(b.notesPath, b.notesPath + '.preserved')
  await assert.rejects(loadBackupInput(b.manifestPath), /文件缺失/)
})
test('硬链接/链接不能绕过同级文件约束', async () => {
  const b = await bundle(), outside = path.join(b.folder, 'not-a-backup.json')
  await fs.rename(b.notesPath, outside); await fs.link(outside, b.notesPath)
  await assert.rejects(loadBackupInput(b.manifestPath), /链接/)
  // A simulated symbolic-link stat is portable; actual hardlink above is real Windows I/O.
  const c = await bundle()
  const io = { ...fs, lstat: async (...args) => { const stat = await fs.lstat(...args); if (args[0] === c.notesPath) stat.isSymbolicLink = () => true; return stat } }
  await assert.rejects(loadBackupInput(c.manifestPath, { io }), /链接/)
})
test('读前大小、读取中增长、打开后身份变化均拒绝；句柄关闭', async () => {
  const b = await bundle()
  await assert.rejects(loadBackupInput(b.manifestPath, { limits: { notesBytes: 20 } }), /大小/)
  let closed = false
  const io = { ...fs, open: async (file, flags) => {
    const handle = await fs.open(file, flags)
    if (file !== b.notesPath) return handle
    return { stat: (...args) => handle.stat(...args), read: async buffer => { buffer.fill(65); return { bytesRead: buffer.length } }, close: async () => { closed = true; await handle.close() } }
  } }
  const size = (await fs.stat(b.notesPath)).size
  await assert.rejects(loadBackupInput(b.manifestPath, { io, limits: { notesBytes: size } }), /读取上限/)
  assert.equal(closed, true)
  let swappedReads = 0, swappedClosed = 0
  const swapped = { ...fs, open: async (file, flags) => {
    const handle = await fs.open(file, flags)
    if (file !== b.notesPath) return handle
    return { stat: async (...args) => { const stat = await handle.stat(...args); assert.equal(typeof stat.ino, 'bigint'); stat.ino += 1n; return stat }, read: async (...args) => { swappedReads++; return handle.read(...args) }, close: async () => { swappedClosed++; await handle.close() } }
  } }
  await assert.rejects(loadBackupInput(b.manifestPath, { io: swapped }), /被替换/)
  assert.equal(swappedReads, 0); assert.equal(swappedClosed, 1)
})
test('条目/层级/节点预算固定，私有测试参数只能降低', async () => {
  const b = await bundle()
  await assert.rejects(loadBackupInput(b.manifestPath, { limits: { entries: 10 } }), /数量/)
  await assert.rejects(loadBackupInput(b.manifestPath, { limits: { nodes: 10 } }), /总量/)
  await assert.rejects(loadBackupInput(b.manifestPath, { limits: { notesBytes: LIMITS.notesBytes + 1 } }), /预算/)
  await assert.rejects(loadBackupInput(b.manifestPath, { limits: { toString: 1 } }), /预算/)
  await assert.rejects(loadBackupInput('relative.json'), /完整备份/)
})
test('读取后同名替换与真实路径逃逸都拒绝，不读取目录外文件', async () => {
  const b = await bundle(); let changed = false
  const io = { ...fs, open: async (file, flags) => {
    const handle = await fs.open(file, flags)
    if (file !== b.notesPath) return handle
    return { stat: (...args) => handle.stat(...args), read: async (...args) => {
      const reply = await handle.read(...args)
      if (!changed) { changed = true; await fs.rename(file, file + '.preserved'); await fs.writeFile(file, JSON.stringify(b.notes)) }
      return reply
    }, close: () => handle.close() }
  } }
  await assert.rejects(loadBackupInput(b.manifestPath, { io }), /发生变化/)
  const c = await bundle(); let outsideOpened = false
  const escaping = { ...fs, realpath: file => file === c.notesPath ? Promise.resolve(path.join(c.folder, '..', 'outside.json')) : fs.realpath(file), open: (file, ...args) => { if (file === c.notesPath) outsideOpened = true; return fs.open(file, ...args) } }
  await assert.rejects(loadBackupInput(c.manifestPath, { io: escaping }), /不在所选/)
  assert.equal(outsideOpened, false)
})
test('过期引用明确报告，不删除任务、不捏造来源、不修改输入', () => {
  const { notes, learning } = makeCorpus({ scale: 'small' })
  const good = { kind: 'diary', id: notes.diaries[0].id, revision: sourceRevision(notes.diaries[0], 'diary') }
  learning.tasks[0].sources = [good, { kind: 'diary', id: 999, revision: 'missing' }]
  const original = clone([notes, learning]), result = validateBackupStates(notes, learning)
  assert.equal(result.summary.staleReferences, 1); assert.equal(result.learning.tasks.length, 20)
  assert.deepEqual([notes, learning], original)
})
