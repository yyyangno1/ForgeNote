const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService } = require('../electron/learning')
const { makeCorpus } = require('./m1-fixtures.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
const now = () => new Date('2026-10-20T04:00:00.000Z')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const adapters = ['learning-v1', 'learning-v2', 'notes-v1']
async function fixture(adapter, options = {}) {
  await fs.mkdir(artifacts, { recursive: true })
  const holder = await fs.mkdtemp(path.join(artifacts, 'm1-upgrade-copy-'))
  const root = path.join(holder, adapter === 'learning-v1' ? "中文 空格与'&" : adapter)
  const pair = makeCorpus({ scale: 'empty', seed: 101 + adapters.indexOf(adapter) * 101 })
  await fs.mkdir(path.join(root, 'learning'), { recursive: true })
  await fs.writeFile(path.join(root, 'notes.json'), JSON.stringify(pair.notes))
  await fs.writeFile(path.join(root, 'learning/learning.json'), JSON.stringify(pair.learning))
  const store = createLocalStore(root, { now, ...options.storeOptions })
  const openLearning = () => createLearningService(path.join(root, 'learning'), { store, now, secureStorage: {}, fetchImpl: () => { throw Error('No provider calls') }, ...options.learningOptions })
  let request, mutate, primary, backup, previous
  if (adapter === 'notes-v1') {
    primary = path.join(root, 'notes.json'); backup = path.join(root, 'notes.v1-backup.json'); previous = path.join(root, 'notes.previous.json')
    request = { method: 'POST', url: '/todo', data: { content: '合成升级任务', priority: 2, dueDate: null, operationId: 'upgrade-once' } }
    mutate = () => createLocalStore(root, { now, ...options.storeOptions }).request(request)
  } else {
    let state = await openLearning().saveTask({ title: '旧格式合成任务', minutes: 45, priority: 2, date: null, deadline: null, startTime: null })
    primary = path.join(root, 'learning/learning.json'); previous = primary + '.previous'
    const raw = JSON.parse(await fs.readFile(primary, 'utf8'))
    raw.tasks[0].completed = true
    if (adapter === 'learning-v1') {
      raw.version = 1; delete raw.revision
      for (const task of raw.tasks) { delete task.fields; delete task.userFields; delete task.actionVerified }
    }
    await fs.writeFile(primary, JSON.stringify(raw))
    state = await openLearning().getState()
    backup = primary + (adapter === 'learning-v1' ? '.v1-backup' : '.v2-backup')
    request = { taskId: state.tasks[0].id, operationId: 'upgrade-once', expectedTaskRevision: state.tasks[0].taskRevision, kind: 'report', happenedAt: null, actualMinutes: 0 }
    mutate = () => openLearning().recordFeedback(request)
  }
  const before = await fs.readFile(primary)
  const prior = await fs.readFile(previous).catch(error => { if (error.code === 'ENOENT') return null; throw error })
  return { root, primary, backup, previous, before, prior, mutate }
}
test('notes：读取收尾失踪不能吞ENOENT并初始化空库', async () => {
  let armed = false, file, moved, calls = 0
  const io = { ...fs, lstat: async (target, ...args) => {
    if (armed && target === file && ++calls === 4) { moved = file + '.preserved-source'; await fs.rename(file, moved) }
    return fs.lstat(target, ...args)
  } }
  const f = await fixture('notes-v1', { storeOptions: { io } }); file = f.primary; armed = true
  await assert.rejects(f.mutate(), 'Capture-stage ENOENT must not be treated as an initial empty store')
  assert.equal(calls, 4)
  assert.deepEqual(await fs.readFile(moved), f.before)
  assert.equal(await fs.lstat(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error }), false)
})
async function unchanged(f) {
  assert.deepEqual(await fs.readFile(f.primary), f.before)
  const prior = await fs.readFile(f.previous).catch(error => { if (error.code === 'ENOENT') return null; throw error })
  assert.deepEqual(prior, f.prior)
}
for (const adapter of adapters) {
  for (const mode of ['changed', 'missing', 'replaced-identically']) test(`${adapter}：候选捕获后原件${mode}拒绝提交`, async () => {
    let armed = false, calls = 0, fired = false, expected, moved, replacement, f
    const assertWritable = async () => {
      if (!armed || ++calls !== (adapter === 'notes-v1' ? 1 : 2)) return
      fired = true
      if (mode === 'changed') {
        const raw = JSON.parse(f.before)
        if (adapter === 'notes-v1') raw.settings.nickname = '外部修改不可覆盖'
        else raw.tasks[0].title = '外部修改不可覆盖'
        expected = Buffer.from(JSON.stringify(raw))
        await fs.writeFile(f.primary, expected)
      } else {
        moved = f.primary + '.preserved-source'; await fs.rename(f.primary, moved)
        if (mode === 'replaced-identically') {
          expected = f.before; await fs.writeFile(f.primary, expected)
          replacement = await fs.lstat(f.primary, { bigint: true })
        }
      }
    }
    f = await fixture(adapter, adapter === 'notes-v1' ? { storeOptions: { assertWritable } } : { learningOptions: { assertWritable } })
    armed = true
    await assert.rejects(f.mutate())
    assert.equal(fired, true, 'The fault must occur after capture, not during fixture preparation')
    if (mode === 'missing') assert.equal(await fs.lstat(f.primary).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error }), false)
    else assert.deepEqual(await fs.readFile(f.primary), expected)
    if (moved) assert.deepEqual(await fs.readFile(moved), f.before)
    if (replacement) assert.equal((await fs.lstat(f.primary, { bigint: true })).ino, replacement.ino)
    const prior = await fs.readFile(f.previous).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    assert.deepEqual(prior, f.prior)
    assert.equal(await fs.lstat(f.backup).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error }), false)
  })
  for (const mode of ['new', 'identical']) test(`${adapter}：${mode}升级副本保留精确字节，重启重发不重复`, async () => {
    const f = await fixture(adapter)
    if (mode === 'identical') await fs.writeFile(f.backup, f.before)
    const result = await f.mutate(), after = await fs.readFile(f.primary)
    assert.deepEqual(await fs.readFile(f.backup), f.before)
    assert.equal((await fs.lstat(f.backup)).nlink, 1)
    if (adapter.startsWith('learning')) {
      assert.equal(result.version, 3); assert.equal(result.tasks[0].executionResult.actualMinutes, 0)
      assert.equal(result.tasks[0].executionResult.statusAt, null)
      assert.equal(result.tasks[0].execution.events.length, 1)
    } else assert.equal(JSON.parse(after).todos.length, 1)
    await f.mutate()
    assert.deepEqual(await fs.readFile(f.primary), after)
    assert.deepEqual(await fs.readFile(f.backup), f.before)
    await fs.writeFile(path.join(f.root, 'upgrade-proof.json'), JSON.stringify({ adapter, mode, primary: f.primary, backup: f.backup, beforeHash: sha(f.before), afterHash: sha(after), backupHash: sha(await fs.readFile(f.backup)), events: adapter.startsWith('learning') ? 1 : 0, visibleStarts: 0, providerCalls: 0 }), { flag: 'wx' })
  })
  for (const mode of ['different-bytes', 'directory', 'hardlink', 'junction']) test(`${adapter}：${mode}副本拒绝升级且不改原件或previous`, async () => {
    const f = await fixture(adapter)
    const conflict = Buffer.from(JSON.stringify(JSON.parse(f.before), null, 2))
    assert.notDeepEqual(conflict, f.before, 'Equivalent JSON must still preserve exact original bytes')
    let target
    if (mode === 'different-bytes') await fs.writeFile(f.backup, conflict)
    if (mode === 'directory') await fs.mkdir(f.backup)
    if (mode === 'hardlink') await fs.link(f.primary, f.backup)
    if (mode === 'junction') {
      target = path.join(f.root, '外部合成目录'); await fs.mkdir(target)
      await fs.writeFile(path.join(target, 'canary.txt'), 'Synthetic target must stay intact')
      await fs.symlink(target, f.backup, process.platform === 'win32' ? 'junction' : 'dir')
    }
    await assert.rejects(f.mutate(), 'Unsafe or conflicting old-format copy must stop the upgrade')
    await unchanged(f)
    if (mode === 'different-bytes') assert.deepEqual(await fs.readFile(f.backup), conflict)
    if (mode === 'directory') assert.deepEqual(await fs.readdir(f.backup), [])
    if (mode === 'hardlink') assert.deepEqual(await fs.readFile(f.backup), f.before)
    if (target) { assert.equal(await fs.readFile(path.join(target, 'canary.txt'), 'utf8'), 'Synthetic target must stay intact'); assert.deepEqual(await fs.readdir(target), ['canary.txt']) }
  })
}

test('notes：sync连续失败时不提交，成功重试只同步已有副本', async () => {
  const failure = Object.assign(Error('Synthetic backup sync failure'), { code: 'EIO' })
  const modes = []
  let backup, writes = 0, syncs = 0
  const io = { ...fs, open: async (file, flags, ...args) => {
    const handle = await fs.open(file, flags, ...args)
    if (file !== backup || !['wx', 'r+'].includes(flags)) return handle
    modes.push(flags)
    return {
      stat: (...statArgs) => handle.stat(...statArgs),
      writeFile: async bytes => { writes++; await handle.writeFile(bytes) },
      sync: async () => { if (++syncs <= 2) throw failure; await handle.sync() },
      close: () => handle.close()
    }
  } }
  const f = await fixture('notes-v1', { storeOptions: { io } })
  backup = f.backup
  let originalIdentity
  for (let attempt = 1; attempt <= 2; attempt++) {
    await assert.rejects(f.mutate(), error => error === failure)
    await unchanged(f)
    const backedUp = await fs.lstat(backup, { bigint: true })
    originalIdentity ??= backedUp.ino
    assert.equal(backedUp.ino, originalIdentity)
    assert.deepEqual(await fs.readFile(backup), f.before)
  }
  await f.mutate()
  assert.equal(JSON.parse(await fs.readFile(f.primary, 'utf8')).todos.length, 1)
  assert.equal((await fs.lstat(backup, { bigint: true })).ino, originalIdentity)
  assert.deepEqual(await fs.readFile(backup), f.before)
  assert.deepEqual(modes, ['wx', 'r+', 'r+'])
  assert.equal(writes, 1)
  assert.equal(syncs, 3)
})
