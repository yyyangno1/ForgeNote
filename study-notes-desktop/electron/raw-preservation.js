// Fixed-scope byte preservation, not a JSON importer or an arbitrary folder copy.
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { LocalDataError } = require('./local-store')
const fileIdentity = require('./file-identity')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ROOT_FILES = ['active.json', 'restore-running.json', 'notes.json', 'notes.previous.json', 'notes.v1-backup.json', 'learning/learning.json', 'learning/learning.json.previous', 'learning/learning.json.v1-backup', 'learning/learning.json.v2-backup']
const GENERATION_FILES = ['ready.json', 'notes.json', 'notes.previous.json', 'notes.v1-backup.json', 'learning/learning.json', 'learning/learning.json.previous', 'learning/learning.json.v1-backup', 'learning/learning.json.v2-backup']
const RAW_LIMITS = Object.freeze({ fileBytes: 128 * 1024 * 1024, totalBytes: 512 * 1024 * 1024, generations: 128, files: 1024 })
const states = new WeakMap()
const hash = value => createHash('sha256').update(value).digest('hex')
class PreservationError extends LocalDataError { constructor(code, message) { super(message); this.code = code } }
const fail = (code, message) => { throw new PreservationError(code, message) }
const identity = fileIdentity.identity
const same = fileIdentity.same
function budgets(value = {}) {
  const result = { ...RAW_LIMITS }
  for (const [key, limit] of Object.entries(value)) {
    if (!Object.hasOwn(result, key) || !Number.isSafeInteger(limit) || limit < 1 || limit > result[key]) fail('INVALID_BUDGET', '原始保留预算无效。')
    result[key] = limit
  }
  return result
}
function checkRoot(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root) fail('INVALID_ROOT', '原始保留目录无效。')
  return path.resolve(root)
}
async function directory(io, parent, name, create = false) {
  const full = path.join(parent, name)
  if (create) await io.mkdir(full).catch(error => { if (error.code !== 'EEXIST') throw error })
  let stat
  try { stat = await fileIdentity.lstat(io, full) } catch (error) { if (error.code === 'ENOENT' && !create) return null; throw error }
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(parent, await io.realpath(full)) !== name) fail('UNSAFE_LAYOUT', '原始数据目录存在不安全类型或链接，未继续恢复。')
  return { full, ...identity(stat) }
}
async function filePath(io, root, relative, createParents = false) {
  const parts = relative.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part.includes('\\'))) fail('UNSAFE_LAYOUT', '原始文件路径不安全。')
  let parent = root
  for (const part of parts.slice(0, -1)) {
    const found = await directory(io, parent, part, createParents)
    if (!found) return null
    parent = found.full
  }
  return path.join(parent, parts.at(-1))
}
async function stream(io, root, relative, limit, assertCurrent, destination, progress) {
  await assertCurrent()
  const full = await filePath(io, root, relative)
  if (!full) return { path: relative, exists: false }
  let before
  try { before = await fileIdentity.lstat(io, full) } catch (error) { if (error.code === 'ENOENT') return { path: relative, exists: false }; throw error }
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n) fail('UNSAFE_FILE', '原始文件不是独立普通文件，已拒绝保留和恢复。')
  if (fileIdentity.exceeds(before, limit)) fail('RAW_TOO_LARGE', '原始文件超过保留预算，请先另行保留原件。')
  if (path.relative(root, await io.realpath(full)) !== relative.split('/').join(path.sep)) fail('UNSAFE_FILE', '原始文件路径越界。')
  let input, output, total = 0
  const digest = createHash('sha256')
  try {
    input = await io.open(full, 'r')
    if (!same(before, await fileIdentity.fstat(input))) fail('RAW_CHANGED', '读取时原始文件被替换。')
    if (destination) {
      const target = await filePath(io, destination, relative, true)
      output = await io.open(target, 'wx', 0o600)
    }
    const buffer = Buffer.alloc(64 * 1024)
    while (true) {
      await assertCurrent()
      const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, limit + 1 - total), null)
      if (!bytesRead) break
      total += bytesRead
      if (total > limit) fail('RAW_TOO_LARGE', '读取中原始文件超过保留预算。')
      const bytes = buffer.subarray(0, bytesRead); digest.update(bytes)
      if (output) { await output.writeFile(bytes); if (progress) await progress(total) }
    }
    if (output) await output.sync()
    if (!same(before, await fileIdentity.fstat(input)) || !same(before, await fileIdentity.lstat(io, full)) || path.relative(root, await io.realpath(full)) !== relative.split('/').join(path.sep)) fail('RAW_CHANGED', '保留过程中原始文件发生变化。')
    return { path: relative, exists: true, bytes: total, sha256: digest.digest('hex') }
  } finally { if (output) await output.close(); if (input) await input.close() }
}
// A captured size is also a copy/read budget, not merely a final comparison.
// stream probes at most one extra byte and never writes that probe to a copy.
async function streamCaptured(io, root, file, assertCurrent, code, destination, progress) {
  let actual
  try { actual = await stream(io, root, file.path, file.bytes, assertCurrent, destination, progress) }
  catch (error) {
    if (['RAW_TOO_LARGE', 'RAW_CHANGED'].includes(error.code)) fail(code, '原始文件或保留副本在核对期间变化，未继续恢复。')
    throw error
  }
  if (!actual.exists || actual.bytes !== file.bytes || actual.sha256 !== file.sha256) fail(code, '原始文件或保留副本与已捕获字节不一致，未继续恢复。')
  return actual
}
async function scan(root, { io, limits, assertCurrent, excludeGeneration, allowNewContainer = false }) {
  await assertCurrent()
  root = await io.realpath(root)
  const rootStat = await fileIdentity.stat(io, root)
  if (!rootStat.isDirectory()) fail('UNSAFE_LAYOUT', '数据根目录无效。')
  const parent = await directory(io, root, 'generations'), generations = []
  if (parent) {
    const entries = await io.opendir(parent.full)
    let count = 0
    for await (const entry of entries) {
      if (++count > limits.generations + (excludeGeneration ? 1 : 0)) fail('RAW_TOO_LARGE', '数据代次数量超过保留预算。')
      if (!UUID.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) fail('UNSAFE_LAYOUT', '发现不支持的数据代次条目，未猜测或跳过。')
      await directory(io, parent.full, entry.name)
      if (entry.name !== excludeGeneration) generations.push(entry.name)
    }
  }
  generations.sort()
  const layout = { identityVersion: fileIdentity.IDENTITY_VERSION, rootIdentity: identity(rootStat), generationContainer: parent && !(allowNewContainer && generations.length === 0) ? { exists: true, dev: parent.dev, ino: parent.ino } : { exists: false }, generations, directories: [], files: [] }
  const learning = await directory(io, root, 'learning')
  layout.directories.push({ path: 'learning', exists: Boolean(learning), ...(learning ? { dev: learning.dev, ino: learning.ino } : {}) })
  for (const id of generations) {
    const gen = await directory(io, parent.full, id), sub = await directory(io, gen.full, 'learning')
    layout.directories.push({ path: 'generations/' + id, exists: true, dev: gen.dev, ino: gen.ino })
    layout.directories.push({ path: 'generations/' + id + '/learning', exists: Boolean(sub), ...(sub ? { dev: sub.dev, ino: sub.ino } : {}) })
  }
  const selected = [...ROOT_FILES, ...generations.flatMap(id => GENERATION_FILES.map(file => 'generations/' + id + '/' + file))].sort()
  if (selected.length > limits.files) fail('RAW_TOO_LARGE', '原始文件数量超过保留预算。')
  let totalBytes = 0
  for (const relative of selected) {
    const record = await stream(io, root, relative, Math.min(limits.fileBytes, limits.totalBytes - totalBytes), assertCurrent)
    if (record.exists) totalBytes += record.bytes
    layout.files.push(record)
  }
  return { root, layout, totalBytes, fingerprint: hash(JSON.stringify(layout)) }
}
async function syncDirectory(io, full) {
  let handle
  try { handle = await io.open(full, 'r'); await handle.sync(); return { supported: true } }
  catch (error) { if (['EPERM', 'EACCES', 'EISDIR', 'ENOTSUP', 'EINVAL'].includes(error.code)) return { supported: false, code: error.code }; throw error }
  finally { if (handle) await handle.close() }
}
async function verifyRawPreservation(receipt, { assertCurrent = () => {}, excludeGeneration } = {}) {
  const state = states.get(receipt)
  if (!state) fail('INVALID_RECEIPT', '原始保留凭证无效，不能跳过保留步骤。')
  const { io, limits, root, folder, original, manifestBytes, manifestHash } = state
  if (excludeGeneration && (!UUID.test(excludeGeneration) || original.layout.generations.includes(excludeGeneration))) fail('INVALID_RECEIPT', '不能排除已有原始代次。')
  await assertCurrent()
  await streamCaptured(io, folder, { path: 'raw-manifest.json', bytes: manifestBytes, sha256: manifestHash }, assertCurrent, 'PRESERVATION_CHANGED')
  for (const file of original.layout.files.filter(file => file.exists)) {
    await streamCaptured(io, folder, file, assertCurrent, 'PRESERVATION_CHANGED')
  }
  const live = await scan(root, { io, limits, assertCurrent, excludeGeneration, allowNewContainer: Boolean(excludeGeneration && !original.layout.generationContainer.exists) })
  if (live.fingerprint !== original.fingerprint) fail('RAW_CHANGED', '保留后原始数据或布局变化，请重新确认。')
  return { root, fingerprint: original.fingerprint, folder }
}
async function preserveRawLayout(root, options = {}) {
  root = checkRoot(root)
  const io = options.io || fs, limits = budgets(options.limits), assertCurrent = options.assertCurrent || (() => {}), checkpoint = options.checkpoint || (async () => {})
  await assertCurrent(); await io.mkdir(root, { recursive: true }); root = await io.realpath(root)
  const original = await scan(root, { io, limits, assertCurrent })
  const backups = await directory(io, root, 'backups', true), id = randomUUID(), folder = path.join(backups.full, 'restore-before-' + id)
  await io.mkdir(folder)
  await checkpoint('raw-created', { id })
  for (const file of original.layout.files.filter(file => file.exists)) {
    await streamCaptured(io, root, file, assertCurrent, 'RAW_CHANGED', folder, total => checkpoint('raw-chunk-copied', { id, path: file.path, bytes: total }))
    await streamCaptured(io, folder, file, assertCurrent, 'PRESERVATION_CHANGED')
    await checkpoint('raw-file-synced', { id, path: file.path })
  }
  const stable = await scan(root, { io, limits, assertCurrent })
  if (stable.fingerprint !== original.fingerprint) fail('RAW_CHANGED', '原始数据正在变化，未生成完整保留凭证。')
  const directorySync = [await syncDirectory(io, folder), await syncDirectory(io, backups.full)]
  const manifest = { version: 2, identityVersion: fileIdentity.IDENTITY_VERSION, complete: true, id, createdAt: (options.now || (() => new Date()))().toISOString(), scope: 'Fixed datastore files, previous/v1/v2 copies and all UUID generations; not recursive user backups or unrelated helper files', sourceFingerprint: original.fingerprint, totalBytes: original.totalBytes, layout: original.layout, directorySync }
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2))
  if (bytes.length > 2 * 1024 * 1024) fail('RAW_TOO_LARGE', '原始保留清单超过预算。')
  let handle
  try { await assertCurrent(); handle = await io.open(path.join(folder, 'raw-manifest.json'), 'wx', 0o600); await handle.writeFile(bytes); await checkpoint('raw-manifest-written', { id }); await handle.sync() }
  finally { if (handle) await handle.close() }
  await syncDirectory(io, folder)
  await checkpoint('raw-complete', { id })
  const receipt = Object.freeze({ id, folder, fingerprint: original.fingerprint, summary: Object.freeze({ files: original.layout.files.filter(file => file.exists).length, missing: original.layout.files.filter(file => !file.exists).length, generations: original.layout.generations.length, bytes: original.totalBytes }), directorySync })
  states.set(receipt, { io, limits, root, folder, original, manifestBytes: bytes.length, manifestHash: hash(bytes) })
  await verifyRawPreservation(receipt, { assertCurrent })
  return receipt
}
module.exports = { RAW_LIMITS, PreservationError, preserveRawLayout, verifyRawPreservation }
