// A write candidate, its old-format recovery copy and the commit must refer to
// the same captured file. No path-based recopy or broad ENOENT fallback.
const fs = require('node:fs/promises')
const path = require('node:path')
const identity = require('./file-identity')
function fail() {
  const error = new (require('./local-store').LocalDataError)('升级原件或副本已变化、缺失或不安全，已停止写入；请保留现有文件后恢复备份。')
  error.code = 'UPGRADE_COPY_CONFLICT'
  throw error
}
async function capture(file, { io = fs, limit } = {}) {
  let before
  try { before = await identity.lstat(io, file) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
  const bytes = await require('./restore-input').readBounded(io, path.dirname(file), path.basename(file), limit)
  if (!identity.same(before, await identity.lstat(io, file))) fail()
  return { file, limit, identity: before, bytes }
}
async function assertCaptured(file, captured, { io = fs } = {}) {
  if (!captured) {
    try { await io.lstat(file) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    fail()
  }
  if (captured.file !== file) fail()
  const current = await capture(file, { io, limit: captured.limit })
  if (!current || !identity.same(captured.identity, current.identity) || !captured.bytes.equals(current.bytes)) fail()
}
async function preserve(captured, backup, { io = fs, beforeWrite = () => {} } = {}) {
  if (!captured || captured.file === backup) fail()
  await beforeWrite()
  await assertCaptured(captured.file, captured, { io })
  let handle, synced, existing
  try {
    try { handle = await io.open(backup, 'wx') }
    catch (error) {
      if (error.code !== 'EEXIST') throw error
      existing = await capture(backup, { io, limit: captured.limit })
      if (!existing || !captured.bytes.equals(existing.bytes)) fail()
      handle = await io.open(backup, 'r+')
    }
    if (!existing) await handle.writeFile(captured.bytes)
    const beforeSync = await identity.fstat(handle)
    if (!beforeSync.isFile() || beforeSync.nlink !== 1n || (existing && !identity.same(existing.identity, beforeSync))) fail()
    await handle.sync()
    synced = await identity.fstat(handle)
    if (!identity.same(beforeSync, synced)) fail()
    await handle.close()
    handle = null
  } finally { if (handle) await handle.close().catch(() => {}) }
  const copy = await capture(backup, { io, limit: captured.limit })
  if (!copy || !identity.sameIdentity(synced, copy.identity) || !captured.bytes.equals(copy.bytes)) fail()
  if (existing && !identity.same(existing.identity, copy.identity)) fail()
  await assertCaptured(captured.file, captured, { io })
  await beforeWrite()
  return copy
}
module.exports = { capture, assertCaptured, preserve }
