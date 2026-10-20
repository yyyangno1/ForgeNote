// Single-writer repository only. The restore coordinator must fence/drain business
// writes before invoking this module. No renderer-supplied paths or active AI calls.
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { LocalDataError } = require('./local-store')
const { LIMITS, readBounded, validateBackupStates } = require('./restore-input')
const { replaceSyncedFile } = require('./atomic-file')
const { preserveRawLayout, verifyRawPreservation } = require('./raw-preservation')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const HASH = /^[0-9a-f]{64}$/
const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex')
class GenerationError extends LocalDataError {
  constructor(code, message) { super(message); this.code = code }
}
const fail = (code, message) => { throw new GenerationError(code, message) }
function exact(value, names) {
  return value && !Array.isArray(value) && typeof value === 'object' && Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key))
}
const json = bytes => { try { return JSON.parse(bytes.toString('utf8')) } catch { fail('INVALID_LAYOUT', '本机数据指针或代次信息损坏，已停止写入。') } }

function createGenerationRepository(root, options = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root) fail('INVALID_ROOT', '数据仓库目录无效。')
  root = path.resolve(root)
  const io = options.io || fs, now = options.now || (() => new Date())
  const checkpoint = options.checkpoint || (async () => {})
  const staged = new Map()
  const preservationPermits = new Map(), clock = options.clock || (() => performance.now())
  let busy = false, staging = 0, preserving = false
  async function canonicalRoot(create = false) {
    if (create) await io.mkdir(root, { recursive: true })
    try {
      const info = await io.stat(root)
      if (!info.isDirectory()) fail('INVALID_LAYOUT', '数据目录不是有效文件夹。')
      return await io.realpath(root)
    } catch (error) { if (!create && error.code === 'ENOENT') return null; throw error }
  }
  async function safeDirectory(parent, name, create = false) {
    const result = path.join(parent, name)
    if (create) await io.mkdir(result).catch(error => { if (error.code !== 'EEXIST') throw error })
    const stat = await io.lstat(result)
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(parent, await io.realpath(result)) !== name) fail('INVALID_LAYOUT', '数据代次目录或链接不安全。')
    return result
  }
  async function pointer() {
    const directory = await canonicalRoot()
    if (!directory) return { directory: root, value: null, fingerprint: null }
    try { await io.lstat(path.join(directory, 'active.json')) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      let children = []
      try { children = await io.readdir(await safeDirectory(directory, 'generations')) } catch (error) { if (error.code !== 'ENOENT') throw error }
      if (children.length) fail('MISSING_POINTER', '检测到数据代次但活动指针缺失，已停止写入，请从独立备份恢复。')
      return { directory, value: null, fingerprint: null }
    }
    const bytes = await readBounded(io, directory, 'active.json', 16 * 1024), value = json(bytes)
    if (!exact(value, ['version', 'epoch', 'generation']) || value.version !== 1 || !((value.epoch === 'legacy' && value.generation === null) || (UUID.test(value.epoch) && value.generation === value.epoch))) fail('INVALID_POINTER', '活动指针格式不支持，已停止写入。')
    return { directory, value, fingerprint: fingerprint(bytes) }
  }
  async function files(base, epoch, validateData = true) {
    const generations = await safeDirectory(base, 'generations')
    const directory = await safeDirectory(generations, epoch)
    const learningDirectory = await safeDirectory(directory, 'learning')
    const ready = json(await readBounded(io, directory, 'ready.json', 16 * 1024))
    if (!exact(ready, ['version', 'complete', 'epoch', 'generation', 'preparedAt', 'notesHash', 'learningHash']) || ready.version !== 1 || ready.complete !== true || ready.epoch !== epoch || ready.generation !== epoch || typeof ready.notesHash !== 'string' || !HASH.test(ready.notesHash) || typeof ready.learningHash !== 'string' || !HASH.test(ready.learningHash) || typeof ready.preparedAt !== 'string' || !Number.isFinite(Date.parse(ready.preparedAt)) || new Date(ready.preparedAt).toISOString() !== ready.preparedAt) fail('INVALID_READY', '数据代次未完整准备，已停止写入。')
    const notesBytes = await readBounded(io, directory, 'notes.json', LIMITS.notesBytes)
    const learningBytes = await readBounded(io, learningDirectory, 'learning.json', LIMITS.learningBytes)
    // The ready hashes describe initial staging, not later ordinary business writes.
    const pair = validateData ? validateBackupStates(json(notesBytes), json(learningBytes)) : null
    return { directory, learningDirectory, ready, notesHash: fingerprint(notesBytes), learningHash: fingerprint(learningBytes), pair }
  }
  async function readActive() {
    try {
      const current = await pointer()
      if (!current.value || current.value.epoch === 'legacy') return { kind: 'legacy', epoch: 'legacy', directory: current.directory, pointerFingerprint: current.fingerprint }
      const data = await files(current.directory, current.value.epoch)
      return { kind: 'generation', epoch: current.value.epoch, directory: data.directory, pointerFingerprint: current.fingerprint, notes: data.pair.notes, learning: data.pair.learning }
    } catch (error) {
      if (error instanceof GenerationError) throw error
      fail('ACTIVE_UNREADABLE', '本机活动数据不可读，已停止写入；原文件仍保留，请从独立备份恢复。')
    }
  }
  async function syncDirectory(directory) {
    let handle
    try { handle = await io.open(directory, 'r'); await handle.sync(); return { supported: true } }
    catch (error) {
      if (['EPERM', 'EACCES', 'EISDIR', 'ENOTSUP', 'EINVAL'].includes(error.code)) return { supported: false, code: error.code }
      throw error
    } finally { if (handle) await handle.close() }
  }
  async function writeNew(file, bytes) {
    let handle
    try { handle = await io.open(file, 'wx'); await handle.writeFile(bytes); await handle.sync() }
    finally { if (handle) await handle.close() }
  }
  async function initializeLegacy() {
    if (busy || preserving || staging) fail('BUSY', '数据仓库正在切换，请稍候。')
    busy = true
    let temp
    try {
      const existing = await pointer()
      if (existing.value) return await readActive()
      const directory = await canonicalRoot(true)
      temp = path.join(directory, 'active-init-' + randomUUID() + '.tmp')
      await writeNew(temp, Buffer.from(JSON.stringify({ version: 1, epoch: 'legacy', generation: null })))
      await replaceSyncedFile(temp, path.join(directory, 'active.json'), { io, beforeAttempt: async () => {
        if ((await pointer()).value) fail('CONFLICT', '数据指针已变化，请重新打开。')
      } })
      await syncDirectory(directory)
      return await readActive()
    } finally { if (temp) await io.unlink(temp).catch(() => {}); busy = false }
  }
  async function stageInternal(pair, { kind = 'restore' } = {}, recovery = null) {
    if (!['restore', 'migration'].includes(kind)) fail('INVALID_KIND', '数据操作类型无效。')
    if (busy || preserving || staged.size + staging >= 4) fail('BUSY', '已有数据操作尚未结束。')
    staging++
    try {
    const valid = validateBackupStates(pair.notes, pair.learning)
    if (kind === 'restore' && (valid.learning.config.encryptedKey !== '' || valid.learning.config.model !== '' || valid.learning.pending !== null || valid.learning.runs.some(run => ['running', 'awaiting_direction'].includes(run.status)))) fail('UNPREPARED_RESTORE', '恢复候选尚未排除凭据、活动配置或未完成请求。')
    // Serialize synchronously before the first await so the caller cannot change
    // the accepted objects while filesystem operations are pending.
    const notes = Buffer.from(JSON.stringify(valid.notes, null, 2)), learning = Buffer.from(JSON.stringify(valid.learning, null, 2))
    if (notes.length > LIMITS.notesBytes || learning.length > LIMITS.learningBytes) fail('TOO_LARGE', '数据代次超过大小限制。')
    let current
    if (recovery) {
      const checked = await verifyRawPreservation(recovery.receipt, { assertCurrent: recovery.assertCurrent })
      if (await canonicalRoot() !== checked.root) fail('CONFLICT', '数据根目录已变化，请重新保留原件。')
      current = { directory: checked.root }
    } else {
      current = await pointer()
      if (!current.value) fail('NOT_INITIALIZED', '请先初始化旧路径登记，不自动启用孤立代次。')
    }
    const generations = await safeDirectory(current.directory, 'generations', true)
    const epoch = randomUUID(), directory = path.join(generations, epoch)
    await io.mkdir(directory)
    const learningDirectory = await safeDirectory(directory, 'learning', true), directorySync = []
    await checkpoint('stage-created', { epoch })
    await writeNew(path.join(directory, 'notes.json'), notes); await checkpoint('notes-synced', { epoch })
    await writeNew(path.join(learningDirectory, 'learning.json'), learning); await checkpoint('learning-synced', { epoch })
    directorySync.push(await syncDirectory(learningDirectory))
    const ready = { version: 1, complete: true, epoch, generation: epoch, preparedAt: now().toISOString(), notesHash: fingerprint(notes), learningHash: fingerprint(learning) }
    await writeNew(path.join(directory, 'ready.json'), Buffer.from(JSON.stringify(ready)))
    directorySync.push(await syncDirectory(directory), await syncDirectory(generations))
    await checkpoint('ready-synced', { epoch })
    const checked = await files(current.directory, epoch)
    if (checked.notesHash !== ready.notesHash || checked.learningHash !== ready.learningHash) fail('STAGE_CHANGED', '暂存数据变化，请重新选择备份。')
    const token = randomUUID()
    if (recovery) await verifyRawPreservation(recovery.receipt, { assertCurrent: recovery.assertCurrent, excludeGeneration: epoch })
    staged.set(token, { epoch, base: current.directory, ready, directorySync, recovery })
    return { token, epoch, directorySync }
    } finally { staging-- }
  }
  const stage = (pair, settings) => stageInternal(pair, settings)
  async function preserveForRestore({ assertCurrent, limits } = {}) {
    if (typeof assertCurrent !== 'function') fail('MAINTENANCE_REQUIRED', '原始保留需要有效的维护检查。')
    if (busy || staging || preserving) fail('BUSY', '数据仓库正在处理其他操作。')
    for (const [token, permit] of preservationPermits) if (clock() >= permit.expiresAt) preservationPermits.delete(token)
    if (preservationPermits.size >= 2) fail('BUSY', '已有原始保留许可尚未使用。')
    preserving = true
    try {
      await assertCurrent()
      const receipt = await preserveRawLayout(root, { io, limits, assertCurrent, checkpoint, now })
      const token = randomUUID(), expiresAt = clock() + 5 * 60 * 1000
      preservationPermits.set(token, { receipt, assertCurrent, expiresAt })
      return { token, expiresAt, folder: receipt.folder, summary: receipt.summary, directorySync: receipt.directorySync }
    } finally { preserving = false }
  }
  async function stageRecovery(pair, permitToken) {
    const permit = preservationPermits.get(permitToken)
    if (!permit || clock() >= permit.expiresAt) { preservationPermits.delete(permitToken); fail('INVALID_PRESERVATION', '原始保留许可无效、已使用或已过期。') }
    preservationPermits.delete(permitToken)
    return stageInternal(pair, { kind: 'restore' }, permit)
  }
  async function commit(token, { expected, assertCurrent = () => {}, beforeSwitch = () => {} } = {}) {
    if (busy || preserving || staging) fail('BUSY', '已有数据切换正在进行。')
    const entry = staged.get(token)
    if (!entry) fail('INVALID_TOKEN', '暂存令牌不存在、已使用或已过期。')
    if (!entry.recovery && (!expected || typeof expected.epoch !== 'string' || !HASH.test(expected.pointerFingerprint || ''))) fail('INVALID_EXPECTED', '缺少有效的预期数据版本。')
    staged.delete(token); busy = true
    let temp, switched = false
    const pointerBytes = Buffer.from(JSON.stringify({ version: 1, epoch: entry.epoch, generation: entry.epoch }))
    const checkExpected = async () => {
      await assertCurrent()
      if (entry.recovery) {
        if (clock() >= entry.recovery.expiresAt) fail('INVALID_PRESERVATION', '原始保留许可已过期，未提交恢复。')
        await entry.recovery.assertCurrent()
        const raw = await verifyRawPreservation(entry.recovery.receipt, { assertCurrent: entry.recovery.assertCurrent, excludeGeneration: entry.epoch })
        if (await canonicalRoot() !== raw.root) fail('CONFLICT', '数据根目录已变化，未提交恢复。')
        return
      }
      const current = await pointer()
      if (!current.value || current.value.epoch !== expected.epoch || current.fingerprint !== expected.pointerFingerprint) fail('CONFLICT', '数据版本已变化，请重新预览备份。')
    }
    const checkPrepared = async (validateData = false) => {
      const checked = await files(entry.base, entry.epoch, validateData)
      if (checked.notesHash !== entry.ready.notesHash || checked.learningHash !== entry.ready.learningHash || JSON.stringify(checked.ready) !== JSON.stringify(entry.ready)) fail('STAGE_CHANGED', '暂存内容或准备记录已变化，未切换当前资料。')
    }
    try {
      await checkExpected()
      await checkPrepared(true)
      temp = path.join(entry.base, 'active-' + entry.epoch + '.tmp')
      await writeNew(temp, pointerBytes); await checkpoint('pointer-synced', { epoch: entry.epoch })
      await checkExpected(); await checkpoint('before-switch', { epoch: entry.epoch })
      await replaceSyncedFile(temp, path.join(entry.base, 'active.json'), { io, beforeAttempt: async () => { await checkExpected(); await checkPrepared(); await beforeSwitch(); await checkExpected() } })
      switched = true
      await checkpoint('switched', { epoch: entry.epoch })
      const directorySync = [...entry.directorySync, await syncDirectory(entry.base)]
      const active = await readActive()
      if (active.epoch !== entry.epoch) fail('CONFLICT', '切换后活动版本不同，请重启检查。')
      await checkpoint('verified', { epoch: entry.epoch })
      return { committed: true, status: 'committed', epoch: entry.epoch, directory: active.directory, directorySync }
    } catch (error) {
      // A syscall/return-path error is not proof that the atomic switch failed.
      if (!switched) try { const current = await pointer(); switched = current.fingerprint === fingerprint(pointerBytes) } catch {}
      if (switched) return { committed: true, status: 'needs-reload', epoch: entry.epoch, error: '数据已切换，但校验或重载未完成；请重启检查，不要重复恢复。' }
      if (error instanceof LocalDataError) throw error
      fail('SWITCH_FAILED', '数据切换失败，当前指针未确认变化；原文件与暂存数据仍保留。')
    } finally { if (temp) await io.unlink(temp).catch(() => {}); busy = false }
  }
  return { readActive, initializeLegacy, stage, preserveForRestore, stageRecovery, commit, discard: token => staged.delete(token) }
}
module.exports = { createGenerationRepository, GenerationError }
