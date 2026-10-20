const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService } = require('../electron/learning')
const { SessionError } = require('../electron/data-coordinator')
const { backupPersonal } = require('../electron/backup')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function fixture({ version = 2, mode = 'before-write', area = 'notes' } = {}) {
  await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-write-lease-')), data = makeCorpus({ scale: 'small' })
  data.learning.version = version
  await fs.mkdir(path.join(root, 'learning'))
  for (const [name, value] of [['notes.json', data.notes], ['notes.previous.json', data.notes], ['learning/learning.json', data.learning], ['learning/learning.json.previous', data.learning]]) await fs.writeFile(path.join(root, name), JSON.stringify(value))
  let live = true, checks = 0, attempts = 0
  const denyAt = mode === 'before-write' ? 1 : mode === 'before-copy' ? (area === 'notes' ? 2 : 3) : mode === 'v1-copy' ? 3 : Infinity
  const guard = async () => { checks++; await new Promise(resolve => setImmediate(resolve)); if (checks === denyAt) live = false; if (!live) throw new SessionError('STALE_SESSION', '合成实例失效') }
  const io = { ...fs, rename: async (from, to) => {
    attempts++
    if (mode === 'retry') { live = false; throw Object.assign(Error('Synthetic busy'), { code: 'EPERM' }) }
    return fs.rename(from, to)
  } }
  const store = createLocalStore(root, { io, assertWritable: area === 'notes' ? guard : () => {} })
  const learning = createLearningService(path.join(root, 'learning'), { store, secureStorage: {}, atomicIO: io, assertWritable: area === 'learning' ? guard : () => {} })
  const state = () => ({ checks, attempts })
  return { root, store, learning, state, data }
}
async function disk(root) {
  return Promise.all(['notes.json', 'notes.previous.json', 'learning/learning.json', 'learning/learning.json.previous'].map(async file => digest((await fs.readFile(path.join(root, file))).toString('base64'))))
}
for (const mode of ['before-write', 'before-copy', 'retry']) test('日记lease失效：' + mode, async () => {
  const f = await fixture({ mode }), before = await disk(f.root)
  await assert.rejects(f.store.request({ method: 'PUT', url: '/local/settings', data: { nickname: '不应写入' } }), error => error.code === 'STALE_SESSION')
  assert.deepEqual(await disk(f.root), before)
  assert.equal(f.state().attempts, mode === 'retry' ? 1 : 0)
  assert.equal((await fs.readdir(f.root)).some(file => file.endsWith('.tmp')), false)
})
for (const mode of ['before-write', 'before-copy', 'retry', 'v1-copy']) test('学习lease失效：' + mode, async () => {
  const f = await fixture({ area: 'learning', mode, version: mode === 'v1-copy' ? 1 : 2 }), before = await disk(f.root)
  await assert.rejects(f.learning.savePreferences({ ...f.data.learning.preferences, direction: '不应写入' }), error => error.code === 'STALE_SESSION')
  assert.deepEqual(await disk(f.root), before)
  assert.equal(f.state().attempts, mode === 'retry' ? 1 : 0)
  assert.equal(await fs.access(path.join(f.root, 'learning/learning.json.v1-backup')).then(() => true, () => false), false)
  assert.equal((await fs.readdir(path.join(f.root, 'learning'))).some(file => file.endsWith('.tmp')), false)
})
test('完整备份写到一半lease失效，不生成complete清单或修改主数据', async () => {
  const f = await fixture({ mode: 'never' }), before = await disk(f.root)
  let checks = 0
  f.store.assertWritable = async () => { if (++checks === 4) throw new SessionError('STALE_SESSION', '合成备份失效') }
  await assert.rejects(backupPersonal(f.store, f.learning), error => error.code === 'STALE_SESSION')
  const files = await fs.readdir(path.join(f.root, 'backups'))
  assert.equal(files.length, 1); assert.ok(files[0].startsWith('notes-'))
  assert.equal(files.some(file => file.startsWith('backup-')), false)
  assert.deepEqual(await disk(f.root), before)
})
