// Internal service-lifetime boundary. Not a backup importer or a renderer API.
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { LocalDataError, createLocalStore } = require('./local-store')
const { createLearningService } = require('./learning')
const { createGenerationRepository } = require('./generation-store')
const { assertNoRestoreWriter } = require('./restore-running')

const LEARNING = new Set(['getState', 'savePreferences', 'saveConfig', 'testConnection', 'analyze', 'continueAnalysis', 'replan', 'cancel', 'saveSupplement', 'saveTask', 'toggleTask', 'recordFeedback', 'deleteTask', 'importTask', 'schedule'])
const NETWORK = new Set(['testConnection', 'analyze', 'continueAnalysis', 'replan'])
class SessionError extends LocalDataError {
  constructor(code, message) { super(message); this.code = code }
}
const stale = () => { throw new SessionError('STALE_SESSION', '数据或运行实例已变化，请重新打开页面；旧操作未继续写入。') }

async function createDataCoordinator(root, options = {}) {
  const repo = options.repository || createGenerationRepository(root)
  const resolveActive = options.resolveActive || (() => repo.readActive())
  let phase = 'initializing', current = null, storageError = null
  const buildServices = options.createServices || ((active, assertWritable) => {
    const store = createLocalStore(active.directory, { ...options.storeOptions, assertWritable })
    const learning = createLearningService(path.join(active.directory, 'learning'), { ...options.learningOptions, store, secureStorage: options.secureStorage, assertWritable })
    return { store, learning }
  })
  function assertLease(lease) {
    if (lease !== current || lease.revoked || phase !== 'ready') stale()
  }
  function checkSession(session, allowRecovery = false) {
    if (!current || !session || session.epoch !== current.epoch || session.leaseId !== current.id || current.revoked) stale()
    if (phase === 'recovery' && !allowRecovery) throw new SessionError('STORAGE_UNAVAILABLE', storageError?.message || '活动数据无法读取，已停止正常写入，请恢复独立备份。')
    if (phase !== 'ready' && !(allowRecovery && phase === 'recovery')) throw new SessionError('MAINTENANCE_BUSY', '正在切换或检查本机数据，请稍候。')
  }
  function session() { return Object.freeze({ epoch: current.epoch, leaseId: current.id }) }
  async function activate() {
    // The previous instance is never un-revoked, even when the epoch is unchanged.
    let active
    try { await assertNoRestoreWriter(root); active = await resolveActive() }
    catch (error) {
      storageError = error instanceof LocalDataError ? error : new LocalDataError('活动数据无法读取，正常写入已停止，请恢复独立备份。')
      current = { id: randomUUID(), epoch: 'unavailable', active: null, services: null, revoked: false, shortCalls: new Set() }
      phase = 'recovery'; return
    }
    const lease = { id: randomUUID(), epoch: active.epoch, active, revoked: false, shortCalls: new Set(), services: null }
    try {
      lease.services = buildServices(active, () => assertLease(lease))
      current = lease; phase = 'validating'
      // This read-only snapshot validates learning and awaits the notes snapshot.
      // Legacy paths must not bypass paired corruption checks at startup/resume.
      await lease.services.learning.snapshot()
      storageError = null; phase = 'ready'
    } catch (error) {
      lease.revoked = true
      storageError = error instanceof LocalDataError ? error : new LocalDataError('本机数据服务无法启动，正常写入已停止，请从独立备份恢复。')
      current = { id: randomUUID(), epoch: 'unavailable', active: null, services: null, revoked: false, shortCalls: new Set() }
      phase = 'recovery'
    }
  }
  async function perform(stamp, action, { network = false } = {}) {
    checkSession(stamp)
    const lease = current
    let finish
    const completion = new Promise(resolve => { finish = resolve })
    if (!network) lease.shortCalls.add(completion)
    try {
      const result = await action(lease.services, lease.active)
      assertLease(lease); checkSession(stamp)
      return result
    } catch (error) {
      assertLease(lease) // A late error must not masquerade as a current result.
      throw error
    } finally { finish(); lease.shortCalls.delete(completion) }
  }
  async function invoke(stamp, area, operation, value) {
    if (area === 'local' && ['request', 'info'].includes(operation)) return perform(stamp, async ({ store, learning }) => {
      const result = await store[operation](value)
      // Primary deletion is already committed; failed derived cleanup must not
      // turn it into an implied rollback. Read-time provenance checks still apply.
      if (operation === 'request' && value?.method?.toUpperCase() === 'DELETE' && /^\/(diary|todo)\//.test(value.url)) await learning.reconcileSources().catch(() => {})
      return result
    })
    if (area === 'learning' && LEARNING.has(operation)) return perform(stamp, ({ learning }) => learning[operation](value), { network: NETWORK.has(operation) })
    throw new SessionError('INVALID_OPERATION', '此数据操作未开放。')
  }
  async function withMaintenance(stamp, action) {
    if (phase === 'restoring' || phase === 'initializing') throw new SessionError('MAINTENANCE_BUSY', '已有数据维护正在进行，请勿重复操作。')
    checkSession(stamp, true)
    const previous = current
    previous.revoked = true; phase = 'restoring'
    // Notification is not the storage fence: the old lease is already revoked.
    try { options.onInvalidated?.({ epoch: previous.epoch, leaseId: previous.id }) } catch {}
    let value, failure, deferredExit
    const assertCurrent = () => {
      if (phase !== 'restoring' || current !== previous || !previous.revoked) throw new SessionError('MAINTENANCE_EXPIRED', '维护运行实例已失效。')
    }
    try {
      // Revoke synchronously before any filesystem await; the marker check must
      // not reopen a window for old writes or two maintenance calls.
      await assertNoRestoreWriter(root)
      previous.services?.learning.abortActive('restore')
      // Queue barriers acquire no queue lock. Learning may already be awaiting
      // a notes snapshot; do not hold one queue while waiting for the other.
      await Promise.all([
        previous.services?.learning.drain(), previous.services?.store.drain(),
        ...previous.shortCalls
      ])
      assertCurrent()
      value = await action({ active: previous.active, assertCurrent, repository: repo, deferActivationUntil: promise => { deferredExit = Promise.resolve(promise) } })
    } catch (error) { failure = error }
    finally {
      if (!deferredExit) await activate()
      else {
        // A stop timeout is not proof of process exit. Keep all normal writers
        // fenced until the trusted controller observes actual termination.
        const held = { id: randomUUID(), epoch: 'unavailable', active: null, services: null, revoked: false, shortCalls: new Set() }
        current = held; phase = 'recovery'; storageError = new LocalDataError('恢复后台尚未确认退出，已暂停写入；请等待后重新打开，不要重复恢复。')
        deferredExit.then(async () => {
          if (current === held && !held.revoked && phase === 'recovery') {
            phase = 'initializing' // Fence a new maintenance call before I/O.
            await activate()
          }
        }).catch(() => {})
      }
    }
    const changedEpoch = current.epoch !== previous.epoch && current.epoch !== 'unavailable'
    if (failure) {
      if (changedEpoch) return { value: { committed: true, status: 'needs-reload', error: '活动数据已切换，但维护返回异常；请重新打开页面检查，不要重复恢复。' }, session: session(), phase, changedEpoch: true, reloadRequired: true }
      const error = new SessionError('MAINTENANCE_FAILED', failure instanceof LocalDataError ? failure.message : '数据维护未完成；原资料未自动清空，请重新打开页面检查。')
      error.cause = failure // Internal diagnostics only; IPC exposes the safe message.
      error.committed = phase === 'recovery' ? 'unknown' : false
      error.reloadRequired = true
      error.session = session()
      throw error
    }
    return { value, session: session(), phase, changedEpoch, reloadRequired: true }
  }
  await activate()
  return {
    session, invoke, perform, withMaintenance,
    status: () => ({ phase, epoch: current.epoch, error: storageError?.message || null }),
    assertSession: (stamp, allowRecovery = false) => checkSession(stamp, allowRecovery)
  }
}
module.exports = { createDataCoordinator, SessionError }
