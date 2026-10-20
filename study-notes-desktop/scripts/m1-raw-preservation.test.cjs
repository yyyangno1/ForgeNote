const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { preserveRawLayout, verifyRawPreservation } = require('../electron/raw-preservation')
const { LocalDataError } = require('../electron/local-store')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function fixture(scale = 'small', seed = 101) {
  await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-raw-')), pair = makeCorpus({ scale, seed })
  await fs.mkdir(path.join(root, 'learning'))
  await fs.writeFile(path.join(root, 'notes.json'), JSON.stringify(pair.notes))
  await fs.writeFile(path.join(root, 'learning/learning.json'), JSON.stringify(pair.learning))
  await fs.writeFile(path.join(root, 'notes.previous.json'), Buffer.from([0xff, 0, 1, 2]))
  return { root, pair }
}
async function bytes(root) { return Promise.all(['notes.json', 'notes.previous.json', 'learning/learning.json'].map(async name => digest((await fs.readFile(path.join(root, name))).toString('base64')))) }
for (const [scale, seed] of [['empty', 101], ['small', 101], ['long', 101], ['target', 101], ['target', 202], ['target', 303]]) test('原始字节保留与读回：' + scale + '/' + seed, async () => {
  const f = await fixture(scale, seed), before = await bytes(f.root), receipt = await preserveRawLayout(f.root)
  await verifyRawPreservation(receipt)
  assert.deepEqual(await bytes(f.root), before); assert.deepEqual(await bytes(receipt.folder), before)
  const manifest = JSON.parse(await fs.readFile(path.join(receipt.folder, 'raw-manifest.json')))
  assert.equal(manifest.complete, true); assert.equal(manifest.layout.files.find(file => file.path === 'active.json').exists, false)
  assert.equal(manifest.sourceFingerprint, receipt.fingerprint); assert.equal(receipt.summary.files, 3)
})
test('坏JSON、坏指针、多代次和孤立暂存均按字节保留，不猜最新一代', async () => {
  const f = await fixture(); await fs.writeFile(path.join(f.root, 'active.json'), '{bad-pointer-../outside')
  await fs.writeFile(path.join(f.root, 'notes.json'), '{bad-notes\u0000')
  const ids = [randomUUID(), randomUUID(), randomUUID()]
  for (const id of ids) {
    const folder = path.join(f.root, 'generations', id); await fs.mkdir(folder, { recursive: true })
    await fs.writeFile(path.join(folder, 'notes.json'), 'raw-' + id)
  }
  const receipt = await preserveRawLayout(f.root), manifest = JSON.parse(await fs.readFile(path.join(receipt.folder, 'raw-manifest.json')))
  assert.deepEqual(manifest.layout.generations, ids.sort()); assert.equal(receipt.summary.generations, 3)
  for (const id of ids) assert.equal(await fs.readFile(path.join(receipt.folder, 'generations', id, 'notes.json'), 'utf8'), 'raw-' + id)
  assert.equal(await fs.readFile(path.join(receipt.folder, 'active.json'), 'utf8'), '{bad-pointer-../outside')
  await verifyRawPreservation(receipt)
})
test('不递归复制独立backups，新保留不让旧清单失效', async () => {
  const f = await fixture(); await fs.mkdir(path.join(f.root, 'backups'))
  await fs.writeFile(path.join(f.root, 'backups/user-independent.txt'), 'KEEP-INDEPENDENT')
  const a = await preserveRawLayout(f.root), b = await preserveRawLayout(f.root)
  assert.notEqual(a.folder, b.folder); assert.equal(a.fingerprint, b.fingerprint)
  await verifyRawPreservation(a); await verifyRawPreservation(b)
  assert.equal(await fs.readFile(path.join(f.root, 'backups/user-independent.txt'), 'utf8'), 'KEEP-INDEPENDENT')
  assert.equal(await fs.access(path.join(b.folder, 'backups')).then(() => true, () => false), false)
})
test('伪造或序列化receipt不获得内部权限', async () => {
  const f = await fixture(), receipt = await preserveRawLayout(f.root)
  await assert.rejects(verifyRawPreservation(JSON.parse(JSON.stringify(receipt))), error => error.code === 'INVALID_RECEIPT')
  await assert.rejects(verifyRawPreservation({ folder: receipt.folder, fingerprint: receipt.fingerprint }), error => error.code === 'INVALID_RECEIPT')
})
for (const file of ['raw-manifest.json', 'notes.json']) test('保留副本被替换必须拒绝：' + file, async () => {
  const f = await fixture(), original = await bytes(f.root), receipt = await preserveRawLayout(f.root)
  await fs.writeFile(path.join(receipt.folder, file), 'changed-copy')
  await assert.rejects(verifyRawPreservation(receipt), error => error.code === 'PRESERVATION_CHANGED')
  assert.deepEqual(await bytes(f.root), original)
})
test('保留后的源字节/缺失标志/代次目录变化均拒绝', async () => {
  for (const mode of ['content', 'missing', 'new-generation']) {
    const f = await fixture(), receipt = await preserveRawLayout(f.root)
    if (mode === 'content') await fs.appendFile(path.join(f.root, 'notes.json'), ' external-change')
    if (mode === 'missing') await fs.rename(path.join(f.root, 'notes.json'), path.join(f.root, 'notes.preserved.json'))
    if (mode === 'new-generation') await fs.mkdir(path.join(f.root, 'generations', randomUUID()), { recursive: true })
    await assert.rejects(verifyRawPreservation(receipt), error => error.code === 'RAW_CHANGED')
  }
})
test('复制中取消或源变更，不产生complete原始清单', async () => {
  for (const mode of ['cancel', 'source-change']) {
    const f = await fixture(); let live = true, injected = false
    await assert.rejects(preserveRawLayout(f.root, {
      assertCurrent: () => { if (!live) throw new LocalDataError('Synthetic cancelled') },
      checkpoint: async point => {
        if (point === 'raw-file-synced' && !injected) { injected = true; if (mode === 'cancel') live = false; else await fs.appendFile(path.join(f.root, 'notes.json'), ' external-change') }
      }
    }), error => mode === 'cancel' ? /cancelled/.test(error.message) : error.code === 'RAW_CHANGED')
    const folders = await fs.readdir(path.join(f.root, 'backups'))
    assert.equal(folders.length, 1)
    assert.equal(await fs.access(path.join(f.root, 'backups', folders[0], 'raw-manifest.json')).then(() => true, () => false), false)
  }
})
test('文件/总量/代次数量预算拒绝，不靠大内存分配测试上限', async () => {
  const f = await fixture(), original = await bytes(f.root)
  for (const limits of [{ fileBytes: 10 }, { totalBytes: 10 }, { files: 2 }, { toString: 1 }]) await assert.rejects(preserveRawLayout(f.root, { limits }), error => ['RAW_TOO_LARGE', 'INVALID_BUDGET'].includes(error.code))
  for (let i = 0; i < 3; i++) await fs.mkdir(path.join(f.root, 'generations', randomUUID()), { recursive: true })
  await assert.rejects(preserveRawLayout(f.root, { limits: { generations: 2 } }), error => error.code === 'RAW_TOO_LARGE')
  assert.deepEqual(await bytes(f.root), original)
})
test('读取中持续增长受到分块上限约束且关闭句柄', async () => {
  const f = await fixture('empty'); let closed = false, reads = 0
  const io = { ...fs, open: async (file, flags) => {
    const handle = await fs.open(file, flags)
    if (flags !== 'r' || !file.endsWith(path.join('learning', 'learning.json'))) return handle
    return { stat: (...args) => handle.stat(...args), read: async buffer => { reads++; buffer.fill(65); return { bytesRead: buffer.length } }, close: async () => { closed = true; await handle.close() } }
  } }
  await assert.rejects(preserveRawLayout(f.root, { io, limits: { fileBytes: 100000 } }), error => error.code === 'RAW_TOO_LARGE')
  assert.equal(closed, true); assert.equal(reads, 2)
})
test('部分写入ENOSPC保留原件，不生成complete清单', async () => {
  const f = await fixture(), original = await bytes(f.root)
  const io = { ...fs, open: async (file, flags, ...rest) => {
    const handle = await fs.open(file, flags, ...rest)
    if (flags !== 'wx' || !file.includes('restore-before-')) return handle
    return { writeFile: async data => { await handle.writeFile(data.subarray(0, 1)); throw Object.assign(Error('Synthetic no space'), { code: 'ENOSPC' }) }, sync: () => handle.sync(), close: () => handle.close() }
  } }
  await assert.rejects(preserveRawLayout(f.root, { io }), error => error.code === 'ENOSPC')
  assert.deepEqual(await bytes(f.root), original)
  const folders = await fs.readdir(path.join(f.root, 'backups'))
  assert.equal(await fs.access(path.join(f.root, 'backups', folders[0], 'raw-manifest.json')).then(() => true, () => false), false)
})
test('扫描后复制前增长/缩水/等长替换/空文件增长，拒绝且不超捕获容量', async () => {
  for (const mode of ['grow', 'shrink', 'same-length', 'empty-grow']) {
    const f = await fixture(), source = path.join(f.root, 'notes.json')
    if (mode === 'empty-grow') await fs.writeFile(source, '')
    const captured = await fs.readFile(source)
    let copiedReads = 0, copying = false
    const io = { ...fs, open: async (file, flags, ...args) => {
      const h = await fs.open(file, flags, ...args)
      if (file !== source || flags !== 'r') return h
      return { stat: (...args) => h.stat(...args), close: () => h.close(), read: async (...args) => {
        const result = await h.read(...args); if (copying) copiedReads += result.bytesRead; return result
      } }
    } }
    await assert.rejects(preserveRawLayout(f.root, { io, checkpoint: async point => {
      if (point !== 'raw-created') return
      copying = true
      if (mode === 'grow' || mode === 'empty-grow') await fs.appendFile(source, Buffer.alloc(200000, 1))
      else if (mode === 'shrink') await fs.writeFile(source, captured.subarray(0, 1))
      else await fs.writeFile(source, Buffer.alloc(captured.length, 7))
    } }), error => error.code === 'RAW_CHANGED')
    const [folder] = await fs.readdir(path.join(f.root, 'backups'))
    const copyRoot = path.join(f.root, 'backups', folder)
    const copySize = await fs.stat(path.join(copyRoot, 'notes.json')).then(stat => stat.size, error => { assert.equal(error.code, 'ENOENT'); return 0 })
    assert.ok(copySize <= captured.length); assert.ok(copiedReads <= captured.length + 1)
    if (mode.endsWith('grow')) { assert.equal(copiedReads, 0); assert.equal((await fs.stat(source)).size, captured.length + 200000) }
    assert.equal(await fs.access(path.join(copyRoot, 'raw-manifest.json')).then(() => true, () => false), false)
  }
})
test('分块复制中源增长仅探测额外1字节，不写超捕获总量，关闭句柄', async () => {
  const f = await fixture(), source = path.join(f.root, 'notes.json'), original = Buffer.alloc(100000, 3)
  await fs.writeFile(source, original)
  let copying = false, sourceRead = 0, closed = 0, grew = false
  const io = { ...fs, open: async (file, flags, ...args) => {
    const h = await fs.open(file, flags, ...args)
    if (file !== source || flags !== 'r') return h
    const copyHandle = copying
    return { stat: (...args) => h.stat(...args), close: async () => { if (copyHandle) closed++; await h.close() }, read: async (...args) => {
      const result = await h.read(...args); if (copyHandle) sourceRead += result.bytesRead; return result
    } }
  } }
  await assert.rejects(preserveRawLayout(f.root, { io, checkpoint: async (point, value) => {
    if (point === 'raw-created') copying = true
    if (point === 'raw-chunk-copied' && value.path === 'notes.json' && !grew) {
      grew = true; await fs.appendFile(source, Buffer.alloc(200000, 9))
    }
  } }), error => error.code === 'RAW_CHANGED')
  assert.equal(grew, true); assert.equal(sourceRead, original.length + 1); assert.equal(closed, 1)
  const [folder] = await fs.readdir(path.join(f.root, 'backups'))
  const copyRoot = path.join(f.root, 'backups', folder)
  const copy = await fs.readFile(path.join(copyRoot, 'notes.json'))
  assert.ok(copy.length <= original.length); assert.deepEqual(copy, original.subarray(0, copy.length))
  assert.equal((await fs.stat(source)).size, 300000)
  assert.equal(await fs.access(path.join(copyRoot, 'raw-manifest.json')).then(() => true, () => false), false)
})
test('完成后的副本/清单增长在读取前按捕获容量拒绝，不扫描膨胀内容', async () => {
  for (const name of ['notes.json', 'raw-manifest.json']) {
    const f = await fixture(); let tracked = null, readBytes = 0
    const io = { ...fs, open: async (file, flags, ...args) => {
      const h = await fs.open(file, flags, ...args)
      if (file !== tracked || flags !== 'r') return h
      return { stat: (...args) => h.stat(...args), close: () => h.close(), read: async (...args) => {
        const result = await h.read(...args); readBytes += result.bytesRead; return result
      } }
    } }
    const receipt = await preserveRawLayout(f.root, { io }); tracked = path.join(receipt.folder, name)
    await fs.appendFile(tracked, Buffer.alloc(200000, 5))
    await assert.rejects(verifyRawPreservation(receipt), error => error.code === 'PRESERVATION_CHANGED')
    assert.equal(readBytes, 0)
  }
})
test('复制后读回遭遇副本增长不获许可，不把错误误报为源文件正常', async () => {
  const f = await fixture(), source = path.join(f.root, 'notes.json')
  let injected = false
  const io = { ...fs, open: async (file, flags, ...args) => {
    const h = await fs.open(file, flags, ...args)
    if (flags !== 'wx' || !file.includes('restore-before-') || path.basename(file) !== 'notes.json') return h
    return { writeFile: bytes => h.writeFile(bytes), close: () => h.close(), sync: async () => {
      await h.sync(); injected = true; await fs.appendFile(file, Buffer.alloc(200000, 5))
    } }
  } }
  const original = await fs.readFile(source)
  await assert.rejects(preserveRawLayout(f.root, { io }), error => error.code === 'PRESERVATION_CHANGED')
  assert.equal(injected, true); assert.deepEqual(await fs.readFile(source), original)
  const [folder] = await fs.readdir(path.join(f.root, 'backups'))
  assert.equal(await fs.access(path.join(f.root, 'backups', folder, 'raw-manifest.json')).then(() => true, () => false), false)
})
test('真实硬链接/目录junction及未知代次拒绝，不读取或写入链接目标', async () => {
  const f = await fixture(), outside = await fs.mkdtemp(path.join(artifacts, 'm1-raw-outside-'))
  await fs.writeFile(path.join(outside, 'sentinel'), 'DO-NOT-TOUCH')
  await fs.rename(path.join(f.root, 'notes.json'), path.join(f.root, 'original-notes.json'))
  await fs.link(path.join(f.root, 'original-notes.json'), path.join(f.root, 'notes.json'))
  await assert.rejects(preserveRawLayout(f.root), error => error.code === 'UNSAFE_FILE')
  const g = await fixture(); await fs.rename(path.join(g.root, 'learning'), path.join(g.root, 'learning-preserved'))
  await fs.symlink(outside, path.join(g.root, 'learning'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(preserveRawLayout(g.root), error => error.code === 'UNSAFE_LAYOUT')
  const h = await fixture(); await fs.mkdir(path.join(h.root, 'generations', 'unsupported-name'), { recursive: true })
  await assert.rejects(preserveRawLayout(h.root), error => error.code === 'UNSAFE_LAYOUT')
  assert.deepEqual(await fs.readdir(outside), ['sentinel']); assert.equal(await fs.readFile(path.join(outside, 'sentinel'), 'utf8'), 'DO-NOT-TOUCH')
})
