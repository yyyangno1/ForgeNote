const test = require('node:test')
const assert = require('node:assert/strict')
test('async replacement guard is awaited and rejection prevents every syscall', async () => {
  let guarded = false, renames = 0
  const error = new Error('async lease expired')
  await assert.rejects(replaceSyncedFile('from', 'to', {
    io: { rename: async () => { renames++ } },
    beforeAttempt: async () => { await new Promise(resolve => setImmediate(resolve)); guarded = true; throw error }
  }), value => value === error)
  assert.equal(guarded, true); assert.equal(renames, 0)
})
const fs = require('node:fs/promises')
const path = require('node:path')
const { replaceSyncedFile, BACKOFF_MS } = require('../electron/atomic-file')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService } = require('../electron/learning')
const { makeCorpus, editPayload, anchor, digest } = require('./m1-fixtures.cjs')
const fault = code => Object.assign(new Error('Synthetic ' + code), { code })
for (const code of ['EPERM', 'EACCES', 'EBUSY']) for (const failures of [0, 1, 2, 4, 5]) {
  test(`rename ${code}, failures=${failures}: bounded same-file retry`, async () => {
    const calls = [], waits = [], error = fault(code)
    const operation = replaceSyncedFile('a.tmp', 'confirmed.json', {
      platform: 'win32', wait: async ms => { waits.push(ms) },
      io: { rename: async (...args) => { calls.push(args); if (calls.length <= failures) throw error } }
    })
    if (failures >= 5) await assert.rejects(operation, value => value === error)
    else await operation
    assert.equal(calls.length, Math.min(5, failures + 1))
    assert.ok(calls.every(args => JSON.stringify(args) === JSON.stringify(['a.tmp', 'confirmed.json'])))
    assert.deepEqual(waits, BACKOFF_MS.slice(0, Math.min(failures, 4)))
    assert.ok(waits.reduce((a, b) => a + b, 0) <= 300)
  })
}
for (const code of ['ENOENT', 'ENOSPC', 'EIO', 'EXDEV', 'EINVAL', undefined]) test(`no retry for ${code}`, async () => {
  let count = 0
  await assert.rejects(replaceSyncedFile('a', 'b', { platform: 'win32', io: { rename: async () => { count++; throw fault(code) } }, wait: async () => assert.fail('must not wait') }))
  assert.equal(count, 1)
})
for (const platform of ['linux', 'darwin']) test(`no Windows policy on ${platform}`, async () => {
  let count = 0
  await assert.rejects(replaceSyncedFile('a', 'b', { platform, io: { rename: async () => { count++; throw fault('EPERM') } }, wait: async () => assert.fail('must not wait') }))
  assert.equal(count, 1)
})
test('cancellation during backoff prevents the next replacement', async () => {
  let count = 0, cancelled = false
  await assert.rejects(replaceSyncedFile('a', 'b', {
    platform: 'win32', beforeAttempt: () => { if (cancelled) throw Error('cancelled') },
    io: { rename: async () => { count++; throw fault('EPERM') } }, wait: async () => { cancelled = true }
  }), /cancelled/)
  assert.equal(count, 1)
})
test('failed backoff propagates; no implicit repeat or cleanup of target', async () => {
  let count = 0
  await assert.rejects(replaceSyncedFile('a', 'b', { platform: 'win32', io: { rename: async () => { count++; throw fault('EPERM') } }, wait: async () => { throw Error('timer stopped') } }), /timer stopped/)
  assert.equal(count, 1)
})

async function setup(scale, seed) {
  const artifacts = path.resolve(__dirname, '../ui-artifacts')
  await fs.mkdir(artifacts, { recursive: true })
  const folder = await fs.mkdtemp(path.join(artifacts, 'm1-atomic-'))
  const directory = path.join(folder, 'personal'), data = makeCorpus({ scale, seed })
  await fs.mkdir(path.join(directory, 'learning'), { recursive: true })
  await fs.writeFile(path.join(directory, 'notes.json'), JSON.stringify(data.notes, null, 2))
  await fs.writeFile(path.join(directory, 'learning/learning.json'), JSON.stringify(data.learning, null, 2))
  let remaining = 0
  const attempts = []
  const io = { ...fs, rename: async (from, to) => { attempts.push([from, to]); if (remaining-- > 0) throw fault('EPERM'); await fs.rename(from, to) } }
  const store = createLocalStore(directory, { io })
  const service = createLearningService(path.join(directory, 'learning'), { store, secureStorage: {}, atomicIO: io, fetchImpl: async () => assert.fail('no network permitted') })
  return { directory, data, store, service, attempts, fail: count => { remaining = count; attempts.length = 0 } }
}
for (const [scale, seed] of [['empty', 101], ['small', 101], ['long', 101], ['target', 101], ['target', 202], ['target', 303]]) {
  test(`disk invariants ${scale}/${seed}: notes and learning transient/permanent failure`, { skip: process.platform !== 'win32' }, async () => {
    const f = await setup(scale, seed), notes = path.join(f.directory, 'notes.json')
    const learning = path.join(f.directory, 'learning/learning.json')
    const beforeNotes = await fs.readFile(notes)
    f.fail(2)
    await f.store.request({ method: 'POST', url: '/diary', data: editPayload(f.data, 1) })
    assert.equal(f.attempts.length, 3); assert.equal(new Set(f.attempts.map(args => args[0])).size, 1)
    assert.deepEqual(await fs.readFile(path.join(f.directory, 'notes.previous.json')), beforeNotes)
    const snapshot = await f.store.snapshot()
    assert.equal(snapshot.diaries.length, f.data.notes.diaries.length || 1)
    assert.equal(snapshot.diaries.find(row => row.diaryDate === anchor).content, editPayload(f.data, 1).content)
    assert.equal(digest(snapshot.diaries.filter(row => row.diaryDate !== anchor)), digest(f.data.notes.diaries.filter(row => row.diaryDate !== anchor)))
    const confirmedNotes = await fs.readFile(notes)
    f.fail(5)
    await assert.rejects(f.store.request({ method: 'POST', url: '/diary', data: editPayload(f.data, 2) }), { code: 'EPERM' })
    assert.equal(f.attempts.length, 5); assert.deepEqual(await fs.readFile(notes), confirmedNotes)
    assert.deepEqual(await fs.readFile(path.join(f.directory, 'notes.previous.json')), confirmedNotes)
    assert.ok(!(await fs.readdir(f.directory)).some(name => name.endsWith('.tmp')))

    const beforeLearning = await fs.readFile(learning)
    f.fail(2)
    const state = await f.service.saveTask({ title: '仅提交一次', minutes: 30, date: null, startTime: null, deadline: null, priority: 2, operationId: 'synthetic-once' })
    assert.equal(f.attempts.length, 3); assert.equal(new Set(f.attempts.map(args => args[0])).size, 1)
    assert.equal(state.tasks.length, f.data.learning.tasks.length + 1)
    assert.equal(state.tasks.filter(task => task.title === '仅提交一次').length, 1)
    assert.deepEqual(await fs.readFile(learning + '.previous'), beforeLearning)
    const confirmedLearning = await fs.readFile(learning)
    f.fail(5)
    await assert.rejects(f.service.saveTask({ title: '不能提交', minutes: 30, date: null, startTime: null, deadline: null, priority: 2 }), { code: 'EPERM' })
    assert.equal(f.attempts.length, 5); assert.deepEqual(await fs.readFile(learning), confirmedLearning)
    assert.deepEqual(await fs.readFile(learning + '.previous'), confirmedLearning)
    assert.ok(!(await fs.readdir(path.dirname(learning))).some(name => name.endsWith('.tmp')))
    f.fail(0)
    const reopened = await f.service.getState()
    assert.equal(reopened.tasks.length, f.data.learning.tasks.length + 1)
    assert.equal(reopened.tasks.filter(task => task.title === '不能提交').length, 0)
  })
}
test('queued business operations run once, with correct previous version', { skip: process.platform !== 'win32' }, async () => {
  const f = await setup('empty', 101)
  f.fail(2)
  await Promise.all([1, 2].map(i => f.store.request({ method: 'POST', url: '/diary', data: editPayload(f.data, i) })))
  assert.equal(f.attempts.length, 4)
  const state = await f.store.snapshot()
  assert.equal(state.diaries.length, 1); assert.equal(state.nextIds.diary, 2)
  assert.equal(state.diaries[0].title, '合成保存 2')
  const previous = JSON.parse(await fs.readFile(path.join(f.directory, 'notes.previous.json'), 'utf8'))
  assert.equal(previous.diaries[0].title, '合成保存 1')
})
test('guarded todo target is applied once during replacement retry', { skip: process.platform !== 'win32' }, async () => {
  const f = await setup('empty', 101)
  await f.store.request({ method: 'POST', url: '/todo', data: { content: '只完成一次', priority: 2, operationId: 'create-once' } })
  f.fail(2)
  await f.store.request({ method: 'PUT', url: '/todo/1/complete', data: { status: 1, expectedRevision: 1, operationId: 'complete-once' } })
  assert.equal(f.attempts.length, 3)
  assert.equal((await f.store.snapshot()).todos[0].status, 1)
  assert.equal((await f.store.snapshot()).todoOperations.length, 2)
})
test('analysis cancellation after first failed replacement cannot commit extracted tasks', { skip: process.platform !== 'win32' }, async () => {
  const f = await setup('empty', 101)
  await f.store.request({ method: 'POST', url: '/diary', data: { diaryDate: anchor, title: '取消边界', content: '明天学习Vue。', summary: '' } })
  let service, interrupted = false, guardedAttempts = 0, modelCalls = 0
  service = createLearningService(path.join(f.directory, 'learning'), {
    store: f.store, secureStorage: {}, now: () => new Date(anchor + 'T04:00:00Z'),
    atomicIO: { rename: async (from, to) => {
      const state = JSON.parse(await fs.readFile(from, 'utf8'))
      if (state.analysis && state.tasks.some(task => task.title === '学习Vue')) {
        guardedAttempts++
        if (!interrupted) { interrupted = true; service.cancel(); throw fault('EPERM') }
      }
      await fs.rename(from, to)
    } },
    fetchImpl: async (_, options) => {
      modelCalls++
      const input = JSON.parse(JSON.parse(options.body).messages[1].content), source = input.sources[0]
      const value = { facts: [], observations: [], tasks: [{ title: '学习Vue', minutes: null, deadline: null, priority: 2, sources: [{ kind: source.kind, id: source.id, quote: source.content }] }], directionQuestion: null }
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] }))
    }
  })
  await service.saveConfig({ baseUrl: 'http://127.0.0.1:1/v1', model: 'synthetic', apiKey: '', maxTokens: 1024, temperature: 0.2, timeoutMs: 15000 })
  await assert.rejects(service.analyze(), /取消/)
  assert.equal(interrupted, true); assert.equal(guardedAttempts, 1); assert.equal(modelCalls, 1)
  const state = await service.getState()
  assert.equal(state.tasks.length, 0); assert.equal(state.analysis, null); assert.equal(state.runs[0].status, 'cancelled')
})
