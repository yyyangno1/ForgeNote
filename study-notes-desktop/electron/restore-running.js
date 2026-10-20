// A persistent fence also covers a main-process crash while its utility child is
// still exiting. An unrelated/reused live PID blocks conservatively, never kills.
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { LocalDataError } = require('./local-store')
const { readBounded } = require('./restore-input')
const FILE = 'restore-running.json'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const tails = new Map()
const unavailable = () => { const error = new LocalDataError('先前的恢复后台进程仍可能运行，已暂停写入；请等待其退出后重新打开。'); error.code = 'RESTORE_PROCESS_ACTIVE'; throw error }
function serialize(root, action) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root) unavailable()
  const key = process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root)
  const result = (tails.get(key) || Promise.resolve()).then(action), tail = result.then(() => {}, () => {})
  tails.set(key, tail); tail.then(() => { if (tails.get(key) === tail) tails.delete(key) })
  return result
}
function alive(pid) { try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' } }
async function readRunning(root) {
  let bytes
  try { bytes = await readBounded(fs, root, FILE, 4096) }
  catch (error) {
    // readBounded deliberately normalizes I/O errors. Distinguish only absence.
    try { await fs.lstat(path.join(root, FILE)) } catch (probe) { if (probe.code === 'ENOENT') return null }
    unavailable()
  }
  let value
  try { value = JSON.parse(bytes.toString('utf8')) } catch { unavailable() }
  if (!value || !['nonce,pid,version', 'nonce,pid,pointerWasAbsent,version'].includes(Object.keys(value).sort().join()) || (value.pointerWasAbsent !== undefined && typeof value.pointerWasAbsent !== 'boolean') || value.version !== 1 || !Number.isSafeInteger(value.pid) || value.pid < 1 || value.pid > 2147483647 || !UUID.test(value.nonce)) unavailable()
  return { value, bytes }
}
async function assertNoRestoreWriter(root) {
  const record = await readRunning(root)
  if (record && alive(record.value.pid)) unavailable()
  return record
}
async function clearInternal(root, record) {
  if (!record) return
  if (alive(record.value.pid)) unavailable()
  const current = await readRunning(root)
  if (current && !current.bytes.equals(record.bytes)) unavailable()
  if (current) await fs.unlink(path.join(root, FILE))
}
const clearRunning = (root, record) => serialize(root, () => clearInternal(root, record))
function markRunning(root, pid, nonce, { pointerWasAbsent = false } = {}) { return serialize(root, async () => {
  if (!Number.isSafeInteger(pid) || pid < 1 || !UUID.test(nonce)) unavailable()
  const previous = await assertNoRestoreWriter(root)
  await clearInternal(root, previous)
  await fs.mkdir(root, { recursive: true })
  const directory = await fs.realpath(root), temp = path.join(directory, 'restore-running-' + randomUUID() + '.tmp')
  const value = { version: 1, pid, nonce, pointerWasAbsent }, bytes = Buffer.from(JSON.stringify(value))
  let handle
  try {
    handle = await fs.open(temp, 'wx', 0o600); await handle.writeFile(bytes); await handle.sync(); await handle.close(); handle = null
    if (await readRunning(directory)) unavailable()
    await fs.rename(temp, path.join(directory, FILE))
  } finally { if (handle) await handle.close(); await fs.unlink(temp).catch(() => {}) }
  return { value, bytes }
}) }
module.exports = { FILE, readRunning, assertNoRestoreWriter, markRunning, clearRunning }
