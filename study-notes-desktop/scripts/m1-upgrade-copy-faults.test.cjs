const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { capture, assertCaptured, preserve } = require('../electron/upgrade-copy')

const artifacts = path.resolve(__dirname, '../ui-artifacts')
const limit = 4096
const conflict = error => error.code === 'UPGRADE_COPY_CONFLICT'
const exists = file => fs.lstat(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
async function fixture() {
  await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-upgrade-copy-fault-'))
  const source = path.join(root, "中文 原件 '&.json"), backup = path.join(root, 'upgrade-backup.json')
  const bytes = Buffer.from('{"version":1,"sample":"SYNTHETIC-UPGRADE-ONLY"}\n')
  await fs.writeFile(source, bytes, { flag: 'wx' })
  return { root, source, backup, bytes }
}
async function sourceUnchanged(f) { assert.deepEqual(await fs.readFile(f.source), f.bytes) }
async function replaceRetaining(file, bytes, retained) {
  const original = await fs.lstat(file, { bigint: true })
  await fs.rename(file, retained)
  await fs.writeFile(file, bytes, { flag: 'wx' })
  const replacement = await fs.lstat(file, { bigint: true })
  assert.notEqual(replacement.ino, original.ino, 'The fixture must actually replace the file, not merely re-read it')
  return { original, replacement }
}

test('初始缺失是null且不打开文件；缺失快照仍只允许路径保持缺失', async () => {
  const f = await fixture(), missing = path.join(f.root, 'initially-missing.json')
  let opens = 0
  const io = { ...fs, open: async () => { opens++; throw Error('No open expected for an initially missing file') } }
  assert.equal(await capture(missing, { io, limit }), null)
  await assertCaptured(missing, null, { io })
  assert.equal(opens, 0)
  await fs.writeFile(missing, 'A new file must not be admitted', { flag: 'wx' })
  await assert.rejects(assertCaptured(missing, null, { io }), conflict)
  assert.equal(await fs.readFile(missing, 'utf8'), 'A new file must not be admitted')
  await sourceUnchanged(f)
})

test('读途中原件消失必须拒绝，不能降为初始缺失；原件通过rename保留', async () => {
  const f = await fixture(), retained = path.join(f.root, 'source-retained-during-read.json')
  let moved = false, reads = 0, closes = 0
  const io = { ...fs, open: async (file, flags, ...args) => {
    const handle = await fs.open(file, flags, ...args)
    if (file !== f.source || flags !== 'r') return handle
    return {
      stat: (...args) => handle.stat(...args),
      read: async (...args) => {
        reads++
        const result = await handle.read(...args)
        if (!moved && result.bytesRead) { moved = true; await fs.rename(f.source, retained) }
        return result
      },
      close: async () => { closes++; await handle.close() }
    }
  } }
  await assert.rejects(capture(f.source, { io, limit }))
  assert.equal(moved, true); assert.ok(reads >= 1); assert.equal(closes, 1)
  assert.equal(await exists(f.source), false)
  assert.deepEqual(await fs.readFile(retained), f.bytes)
  assert.equal(await exists(f.backup), false)
})

test('已捕获原件消失拒绝提交，保留被移出的原字节', async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  const retained = path.join(f.root, 'captured-source-retained.json')
  await fs.rename(f.source, retained)
  await assert.rejects(assertCaptured(f.source, snapshot), conflict)
  await assert.rejects(preserve(snapshot, f.backup), conflict)
  assert.deepEqual(await fs.readFile(retained), f.bytes)
  assert.equal(await exists(f.source), false); assert.equal(await exists(f.backup), false)
})

test('已捕获原件即使同字节更换inode也拒绝；新旧两份均保留', async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  const retained = path.join(f.root, 'same-byte-source-retained.json')
  await replaceRetaining(f.source, f.bytes, retained)
  await assert.rejects(assertCaptured(f.source, snapshot), conflict)
  await assert.rejects(preserve(snapshot, f.backup), conflict)
  await sourceUnchanged(f); assert.deepEqual(await fs.readFile(retained), f.bytes)
  assert.equal(await exists(f.backup), false)
})

test('已捕获原件同长度内容变化仍拒绝，不把大小相等当作原件相同', async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  const retained = path.join(f.root, 'same-length-source-retained.json')
  const changed = Buffer.from(f.bytes); changed[changed.indexOf('SYNTHETIC')] = 'X'.charCodeAt(0)
  assert.equal(changed.length, f.bytes.length); assert.notDeepEqual(changed, f.bytes)
  await replaceRetaining(f.source, changed, retained)
  await assert.rejects(assertCaptured(f.source, snapshot), conflict)
  await assert.rejects(preserve(snapshot, f.backup), conflict)
  assert.deepEqual(await fs.readFile(f.source), changed); assert.deepEqual(await fs.readFile(retained), f.bytes)
  assert.equal(await exists(f.backup), false)
})

test('接受副本后同字节更换inode，返回的副本快照不能继续通过', async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  const accepted = await preserve(snapshot, f.backup), retained = path.join(f.root, 'accepted-backup-retained.json')
  assert.equal(accepted.file, f.backup); assert.deepEqual(accepted.bytes, f.bytes)
  await replaceRetaining(f.backup, f.bytes, retained)
  await assert.rejects(assertCaptured(f.backup, accepted), conflict)
  await sourceUnchanged(f)
  assert.deepEqual(await fs.readFile(f.backup), f.bytes); assert.deepEqual(await fs.readFile(retained), f.bytes)
})

test('副本以wx写入已捕获的同一Buffer，不使用路径copyFile重新取源', async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  let copies = 0, writes = 0, syncs = 0, closes = 0
  const io = { ...fs,
    copyFile: async () => { copies++; throw Error('Path-based re-copy is forbidden') },
    open: async (file, flags, ...args) => {
      const handle = await fs.open(file, flags, ...args)
      if (file !== f.backup || flags !== 'wx') return handle
      return {
        stat: (...statArgs) => handle.stat(...statArgs),
        writeFile: async bytes => { writes++; assert.strictEqual(bytes, snapshot.bytes); return handle.writeFile(bytes) },
        sync: async () => { syncs++; await handle.sync() },
        close: async () => { closes++; await handle.close() }
      }
    }
  }
  const accepted = await preserve(snapshot, f.backup, { io })
  assert.equal(copies, 0); assert.equal(writes, 1); assert.equal(syncs, 1); assert.equal(closes, 1)
  assert.deepEqual(accepted.bytes, snapshot.bytes)
  await assertCaptured(f.backup, accepted); await sourceUnchanged(f)
})

for (const stage of ['write', 'sync', 'close']) test(`wx副本${stage}失败拒绝成功、保留副本且原件不改`, async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  const failure = Object.assign(Error('Synthetic wx ' + stage + ' failure'), { code: 'EIO' })
  let writes = 0, syncs = 0, closes = 0
  const partial = f.bytes.subarray(0, 11)
  const io = { ...fs, open: async (file, flags, ...args) => {
    const handle = await fs.open(file, flags, ...args)
    if (file !== f.backup || flags !== 'wx') return handle
    return {
      stat: (...statArgs) => handle.stat(...statArgs),
      writeFile: async bytes => {
        writes++; assert.strictEqual(bytes, snapshot.bytes)
        if (stage === 'write') { await handle.writeFile(partial); throw failure }
        return handle.writeFile(bytes)
      },
      sync: async () => { syncs++; if (stage === 'sync') throw failure; await handle.sync() },
      close: async () => { closes++; await handle.close(); if (stage === 'close' && closes === 1) throw failure }
    }
  } }
  await assert.rejects(preserve(snapshot, f.backup, { io }), error => error === failure)
  assert.equal(writes, 1); assert.equal(syncs, stage === 'write' ? 0 : 1)
  assert.equal(closes, stage === 'close' ? 2 : 1)
  assert.equal(await exists(f.backup), true, 'A failed recovery-copy write must not be silently deleted')
  assert.deepEqual(await fs.readFile(f.backup), stage === 'write' ? partial : f.bytes)
  await sourceUnchanged(f)
})

test('EEXIST后副本消失必须拒绝，不重新创建或把它当成可忽略missing', async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  await fs.writeFile(f.backup, f.bytes, { flag: 'wx' })
  const retained = path.join(f.root, 'existing-backup-retained.json')
  let creates = 0
  const io = { ...fs, open: async (file, flags, ...args) => {
    if (file !== f.backup || flags !== 'wx') return fs.open(file, flags, ...args)
    creates++
    try { return await fs.open(file, flags, ...args) }
    catch (error) { assert.equal(error.code, 'EEXIST'); await fs.rename(f.backup, retained); throw error }
  } }
  await assert.rejects(preserve(snapshot, f.backup, { io }), conflict)
  assert.equal(creates, 1); assert.equal(await exists(f.backup), false)
  assert.deepEqual(await fs.readFile(retained), f.bytes); await sourceUnchanged(f)
})

for (const existing of [false, true]) test(`beforeWrite失效${existing ? '不替换已有副本' : '不创建副本'}，原件保持`, async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  const originalCopy = Buffer.from('Existing synthetic recovery copy must remain')
  if (existing) await fs.writeFile(f.backup, originalCopy, { flag: 'wx' })
  const failure = Object.assign(Error('Synthetic revoked write lease'), { code: 'STALE_SESSION' })
  let guards = 0, creates = 0
  const io = { ...fs, open: async (file, flags, ...args) => { if (file === f.backup && flags === 'wx') creates++; return fs.open(file, flags, ...args) } }
  await assert.rejects(preserve(snapshot, f.backup, { io, beforeWrite: () => { guards++; throw failure } }), error => error === failure)
  assert.equal(guards, 1); assert.equal(creates, 0); await sourceUnchanged(f)
  if (existing) assert.deepEqual(await fs.readFile(f.backup), originalCopy)
  else assert.equal(await exists(f.backup), false)
})

test('副本已写完后beforeWrite失效也不能返回成功，完整副本与源保留', async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  const failure = Object.assign(Error('Synthetic late lease revocation'), { code: 'STALE_SESSION' })
  let guards = 0
  await assert.rejects(preserve(snapshot, f.backup, { beforeWrite: () => { if (++guards === 2) throw failure } }), error => error === failure)
  assert.equal(guards, 2); assert.deepEqual(await fs.readFile(f.backup), f.bytes)
  await sourceUnchanged(f)
})

test('capture初始stat缺少BigInt精确身份时在open前拒绝，不退回Number', async () => {
  const f = await fixture(); let opens = 0
  const io = { ...fs,
    lstat: file => fs.lstat(file),
    open: async (...args) => { opens++; return fs.open(...args) }
  }
  await assert.rejects(capture(f.source, { io, limit }), error => error.code === 'EXACT_IDENTITY_UNAVAILABLE')
  assert.equal(opens, 0); await sourceUnchanged(f); assert.equal(await exists(f.backup), false)
})

test('capture句柄stat缺少精确身份时不读取内容，关闭句柄并拒绝', async () => {
  const f = await fixture(); let reads = 0, closes = 0
  const io = { ...fs, open: async (file, flags, ...args) => {
    const handle = await fs.open(file, flags, ...args)
    if (file !== f.source || flags !== 'r') return handle
    return {
      stat: () => handle.stat(),
      read: async (...args) => { reads++; return handle.read(...args) },
      close: async () => { closes++; await handle.close() }
    }
  } }
  await assert.rejects(capture(f.source, { io, limit }), /无法精确/)
  assert.equal(reads, 0); assert.equal(closes, 1); await sourceUnchanged(f)
  assert.equal(await exists(f.backup), false)
})

test('同字节副本没有同步权限时保留副本和原件并拒绝', async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  await fs.writeFile(f.backup, f.bytes, { flag: 'wx' })
  const failure = Object.assign(Error('Synthetic read-only backup'), { code: 'EACCES' })
  const io = { ...fs, open: async (file, flags, ...args) => {
    if (file === f.backup && flags === 'r+') throw failure
    return fs.open(file, flags, ...args)
  } }
  await assert.rejects(preserve(snapshot, f.backup, { io }), error => error === failure)
  await sourceUnchanged(f)
  assert.deepEqual(await fs.readFile(f.backup), f.bytes)
})

for (const kind of ['replace', 'hardlink']) test('打开同步句柄前副本身份变化：' + kind, async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  await fs.writeFile(f.backup, f.bytes, { flag: 'wx' })
  const retained = path.join(f.root, 'backup-proof.json')
  let syncs = 0
  const io = { ...fs, open: async (file, flags, ...args) => {
    if (file !== f.backup || flags !== 'r+') return fs.open(file, flags, ...args)
    if (kind === 'replace') await replaceRetaining(file, f.bytes, retained)
    else await fs.link(file, retained)
    const handle = await fs.open(file, flags, ...args)
    return { stat: (...statArgs) => handle.stat(...statArgs), sync: () => { syncs++; return handle.sync() }, close: () => handle.close() }
  } }
  await assert.rejects(preserve(snapshot, f.backup, { io }), conflict)
  assert.equal(syncs, 0)
  await sourceUnchanged(f)
  assert.deepEqual(await fs.readFile(f.backup), f.bytes)
  assert.deepEqual(await fs.readFile(retained), f.bytes)
})

test('新副本同步后换入同字节文件时拒绝采用未经同步的新身份', async () => {
  const f = await fixture(), snapshot = await capture(f.source, { limit })
  const retained = path.join(f.root, 'actually-synced.json')
  const io = { ...fs, open: async (file, flags, ...args) => {
    const handle = await fs.open(file, flags, ...args)
    if (file !== f.backup || flags !== 'wx') return handle
    return {
      stat: (...statArgs) => handle.stat(...statArgs),
      writeFile: bytes => handle.writeFile(bytes),
      sync: () => handle.sync(),
      close: async () => {
        await handle.close()
        await replaceRetaining(f.backup, f.bytes, retained)
      }
    }
  } }
  await assert.rejects(preserve(snapshot, f.backup, { io }), conflict)
  await sourceUnchanged(f)
  assert.deepEqual(await fs.readFile(f.backup), f.bytes)
  assert.deepEqual(await fs.readFile(retained), f.bytes)
})
