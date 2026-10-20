// Private main-process owner. No renderer path, raw state, lease renewal or force
// option is exposed here. Public IPC/chooser/draft/reload integration is separate.
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { LocalDataError } = require('./local-store')
const { spawnRestoreUtility } = require('./restore-process')
const { markRunning, clearRunning } = require('./restore-running')
const { RULE_VERSION } = require('./learning-guards')
const DEFAULT_LIMITS = Object.freeze({ heapMiB: 384, rssBytes: 768 * 1024 * 1024, previewMs: 30000, verifyMs: 30000, executeMs: 180000, ttlMs: 300000, stopMs: 5000, pollMs: 100 })
const MESSAGES = {
  RESTORE_BUSY: '已有恢复预览或后台操作，请先取消或等待结束。', INVALID_PREVIEW: '恢复预览无效、已过期或已确认，请重新选择备份。',
  INPUT_CHANGED: '所选备份文件已变化或被替换，请重新预览。', INPUT_INVALID: '所选备份未通过校验，当前资料未覆盖。',
  ROOT_CHANGED: '本机活动数据指针已变化，预览已失效，请重新打开检查。',
  CANCELLED: '本次恢复已取消，请检查是否需要重新打开页面。', TIMEOUT: '恢复后台超过时间预算，已停止继续操作。',
  RESOURCE_LIMIT: '恢复后台超过资源预算，未继续操作。', BACKGROUND_EXIT: '恢复后台异常退出，请检查当前资料，不要自动重复恢复。',
  STOP_PENDING: '后台尚未确认退出，已阻止重复恢复；请等待后重新打开。', PROTOCOL_ERROR: '恢复后台通信异常，未继续操作。',
  MAINTENANCE_FAILED: '恢复未正常返回，请重新打开检查实际资料，不要重复恢复。'
}
class RestoreError extends LocalDataError { constructor(code) { super(MESSAGES[code] || MESSAGES.MAINTENANCE_FAILED); this.code = code } }
const error = code => new RestoreError(code)
const sameBackend = (a, b) => a?.epoch === b?.epoch && a?.leaseId === b?.leaseId
const sameOwner = (a, b) => sameBackend(a, b) && a?.documentId === b?.documentId
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const numbers = ['diaries', 'todos', 'checkins', 'tasks', 'feedbackEvents', 'cancelledTasks', 'notesVersion', 'learningVersion', 'interruptedRuns', 'unverifiedActions', 'rebuiltTaskIdentities', 'invalidatedTaskDeadlines', 'invalidatedTodoDeadlines', 'releasedSchedules', 'unverifiableAnalysisItems']
const booleans = ['credentialExcluded', 'serviceConfigReset', 'pendingDiscarded', 'historicalAnalysis', 'analysisTruncated']
function safeSummary(value) {
  const keys = [...numbers, ...booleans, 'conversionVersion', 'ruleVersion', 'backupCreatedAt']
  if (!value || typeof value !== 'object' || Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) throw error('PROTOCOL_ERROR')
  for (const name of numbers) if (!Number.isSafeInteger(value[name]) || value[name] < 0 || value[name] > 2000000) throw error('PROTOCOL_ERROR')
  for (const name of booleans) if (typeof value[name] !== 'boolean') throw error('PROTOCOL_ERROR')
  if (value.conversionVersion !== 'restore-candidate/1' || value.ruleVersion !== RULE_VERSION) throw error('PROTOCOL_ERROR')
  if (value.backupCreatedAt !== null && (typeof value.backupCreatedAt !== 'string' || !Number.isFinite(Date.parse(value.backupCreatedAt)) || new Date(value.backupCreatedAt).toISOString() !== value.backupCreatedAt)) throw error('PROTOCOL_ERROR')
  return Object.fromEntries(keys.map(key => [key, value[key]]))
}
function createRestoreController(root, coordinator, options = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root) throw error('PROTOCOL_ERROR')
  const limits = { ...DEFAULT_LIMITS }, clock = options.clock || (() => performance.now()), spawn = options.spawn || spawnRestoreUtility
  for (const [name, value] of Object.entries(options.limits || {})) {
    if (!Object.hasOwn(limits, name) || !Number.isSafeInteger(value) || value < (name === 'heapMiB' ? 16 : 1) || value > limits[name]) throw error('PROTOCOL_ERROR')
    limits[name] = value
  }
  let active = null
  const observe = (method, value) => { try { options[method]?.(value) } catch {} }
  function rejectPending(job, reason) { for (const pending of job.requests.values()) { clearTimeout(pending.timer); pending.reject(reason) }; job.requests.clear() }
  function stop(job, code = 'CANCELLED') {
    if (job.stopPromise) return job.stopPromise
    job.closing = true; job.reason ||= code; clearInterval(job.poll); clearTimeout(job.expiry)
    rejectPending(job, error(job.reason))
    job.stopPromise = (async () => {
      if (!job.closed) { try { job.child.kill() } catch {} }
      let timer
      try { await Promise.race([job.exited, new Promise((_, reject) => { timer = setTimeout(() => reject(error('STOP_PENDING')), limits.stopMs) })]) }
      finally { clearTimeout(timer) }
    })()
    job.stopPromise.catch(() => {})
    return job.stopPromise
  }
  function request(job, type, expected, milliseconds) {
    if (job.closed || job.closing) return Promise.reject(error(job.reason || 'BACKGROUND_EXIT'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { stop(job, 'TIMEOUT').catch(() => {}); reject(error('TIMEOUT')) }, milliseconds)
      job.requests.set(expected, { resolve, reject, timer })
      try { job.child.postMessage({ nonce: job.nonce, type }) } catch { stop(job, 'BACKGROUND_EXIT').catch(() => {}) }
    })
  }
  function reply(job, packet) {
    const pending = job.requests.get(packet.type)
    if (!pending) return
    job.requests.delete(packet.type); clearTimeout(pending.timer); pending.resolve(packet)
  }
  function launch(owner, manifestPath) {
    const job = { owner: { ...owner }, nonce: randomUUID(), requests: new Map(), phase: 'previewing', closed: false, closing: false, marker: null, maintenance: false, stagedEpoch: null }
    job.exited = new Promise(resolve => { job.onExit = resolve })
    job.child = spawn({ heapMiB: limits.heapMiB })
    active = job
    job.child.on('exit', () => {
      job.closed = true; clearInterval(job.poll); clearTimeout(job.expiry)
      rejectPending(job, error(job.reason || 'BACKGROUND_EXIT')); job.onExit()
      if (active === job && !job.maintenance) active = null
    })
    job.child.on('fault', () => { stop(job, 'BACKGROUND_EXIT').catch(() => {}) })
    job.child.on('message', packet => {
      if (!packet || packet.nonce !== job.nonce || job.closing || job.closed) return
      if (packet.type === 'memory' || packet.type === 'boot' || packet.type === 'ready' || packet.type === 'result') {
        const metrics = Object.fromEntries(['rss', 'maxRss', 'heapUsed', 'heapLimit'].filter(name => Number.isFinite(packet[name]) && packet[name] >= 0).map(name => [name, packet[name]]))
        observe('onMetrics', metrics)
        if (metrics.rss > limits.rssBytes || metrics.maxRss > limits.rssBytes) { stop(job, 'RESOURCE_LIMIT').catch(() => {}); return }
      }
      if (packet.type === 'checkpoint') {
        if (typeof packet.point !== 'string' || !/^[a-z-]{1,40}$/.test(packet.point) || (packet.epoch && !UUID.test(packet.epoch))) { stop(job, 'PROTOCOL_ERROR').catch(() => {}); return }
        if (packet.point === 'stage-created') job.stagedEpoch = packet.epoch
        observe('onEvent', { point: packet.point, epoch: packet.epoch || null }); return
      }
      if (packet.type === 'guard') {
        Promise.resolve().then(async () => {
          let allowed = false
          try {
            if (active === job && !job.closing && job.phase === 'executing' && job.guard) {
              await job.guard()
              allowed = active === job && !job.closing && !job.closed && job.phase === 'executing'
            }
          } catch {}
          if (!job.closed) try { job.child.postMessage({ nonce: job.nonce, type: 'guard-result', id: packet.id, allowed }) } catch {}
        }); return
      }
      if (packet.type === 'failed') { job.failure = Object.hasOwn(MESSAGES, packet.code) ? packet.code : 'MAINTENANCE_FAILED'; stop(job, job.failure).catch(() => {}); return }
      reply(job, packet)
    })
    job.poll = setInterval(() => {
      try {
        const rss = job.child.rss()
        if (Number.isFinite(rss)) observe('onMetrics', { parentSampledRss: rss })
        if (Number.isFinite(rss) && rss > limits.rssBytes) stop(job, 'RESOURCE_LIMIT').catch(() => {})
        if (!job.closing && (!job.lastPing || performance.now() - job.lastPing >= 1000)) { job.lastPing = performance.now(); job.child.postMessage({ nonce: job.nonce, type: 'ping' }) }
      } catch { stop(job, 'BACKGROUND_EXIT').catch(() => {}) }
    }, limits.pollMs)
    return job
  }
  async function preview(owner, manifestPath) {
    coordinator.assertSession(owner, true)
    if (active && !sameOwner(active.owner, owner) && !active.maintenance) await stop(active)
    if (active) throw error('RESTORE_BUSY')
    coordinator.assertSession(owner, true)
    if (typeof manifestPath !== 'string' || !path.isAbsolute(manifestPath)) throw error('INPUT_INVALID')
    const job = launch(owner, manifestPath)
    try {
      // The waiter must be installed before init; no synthetic "preview" command.
      const ready = new Promise((resolve, reject) => { const timer = setTimeout(() => stop(job, 'TIMEOUT').catch(() => {}), limits.previewMs); job.requests.set('ready', { resolve, reject, timer }) })
      job.child.postMessage({ nonce: job.nonce, type: 'init', root, manifestPath, heapMiB: limits.heapMiB })
      const packet = await ready
      coordinator.assertSession(owner, true)
      if (typeof packet.pointerWasAbsent !== 'boolean') throw error('PROTOCOL_ERROR')
      job.pointerWasAbsent = packet.pointerWasAbsent
      if (![packet.sourceFingerprint, packet.identityFingerprint].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) throw error('PROTOCOL_ERROR')
      job.sourceFingerprint = packet.sourceFingerprint; job.identityFingerprint = packet.identityFingerprint
      job.summary = safeSummary(packet.summary); job.phase = 'ready'; job.token = randomUUID(); job.expiresAt = clock() + limits.ttlMs
      job.expiry = setTimeout(() => stop(job, 'INVALID_PREVIEW').catch(() => {}), limits.ttlMs)
      return { token: job.token, expiresInMs: limits.ttlMs, summary: { ...job.summary } }
    } catch (failure) { await stop(job, failure.code || 'BACKGROUND_EXIT'); throw failure }
  }
  async function execute(job) {
    let entered = false
    try {
      job.phase = 'verifying'; await request(job, 'verify', 'verified', limits.verifyMs)
      if (job.closing || job.closed) throw error(job.reason || 'CANCELLED')
      coordinator.assertSession(job.owner, true)
      const transition = await coordinator.withMaintenance(job.owner, async context => {
        entered = true; job.maintenance = true; job.phase = 'executing'; job.guard = context.assertCurrent
        try {
          context.assertCurrent()
          job.marker = await markRunning(root, job.child.getPid(), job.nonce, { pointerWasAbsent: job.pointerWasAbsent })
          context.assertCurrent()
          const packet = await request(job, 'execute', 'result', limits.executeMs)
          if (!packet.result || packet.result.committed !== true || !UUID.test(packet.result.epoch)) throw error('PROTOCOL_ERROR')
          return packet.result
        } finally {
          try { await stop(job); await clearRunning(root, job.marker) }
          catch (failure) {
            if (!job.closed) context.deferActivationUntil(job.exited.then(() => clearRunning(root, job.marker)))
            throw failure
          }
        }
      })
      const observed = coordinator.status(), expected = job.stagedEpoch || transition.value?.epoch
      const committed = expected && observed.epoch === expected ? true : observed.phase === 'ready' && !transition.changedEpoch ? false : 'unknown'
      return { committed, status: committed === true && transition.value?.status === 'committed' && observed.phase === 'ready' ? 'committed' : 'needs-reload', reloadRequired: true }
    } catch (failure) {
      let stopFailure
      try { await stop(job) } catch (failure) { stopFailure = failure }
      if (!entered && job.failure === 'ROOT_CHANGED') {
        // Force old document/instance revocation; never keep writing the stale
        // root merely because the external pointer change bypassed an IPC event.
        try { await coordinator.withMaintenance(job.owner, async () => {}) } catch {}
      }
      const observed = coordinator.status()
      const committed = job.stagedEpoch && observed.epoch === job.stagedEpoch ? true : !entered || (observed.phase === 'ready' && observed.epoch === job.owner.epoch) ? false : 'unknown'
      return { committed, status: committed === true || committed === 'unknown' ? 'needs-reload' : job.reason === 'CANCELLED' ? 'cancelled' : 'not-committed', reloadRequired: entered || !sameBackend(job.owner, coordinator.session()), error: (stopFailure || error(job.failure || job.reason || failure.code)).message }
    } finally {
      job.maintenance = false
      if (job.closed && active === job) active = null
    }
  }
  function confirm(owner, token) {
    coordinator.assertSession(owner, true)
    const job = active
    if (!job || job.phase !== 'ready' || !sameOwner(job.owner, owner) || token !== job.token || typeof token !== 'string') return Promise.reject(error('INVALID_PREVIEW'))
    if (clock() >= job.expiresAt) { stop(job, 'INVALID_PREVIEW').catch(() => {}); return Promise.reject(error('INVALID_PREVIEW')) }
    clearTimeout(job.expiry); job.confirmation = execute(job)
    return job.confirmation
  }
  async function cancel(owner, token) {
    const job = active
    if (!job) return { committed: false, status: 'cancelled', reloadRequired: false }
    if (!sameOwner(job.owner, owner) || (token != null && token !== job.token)) throw error('INVALID_PREVIEW')
    await stop(job, 'CANCELLED')
    return job.confirmation ? job.confirmation : { committed: false, status: 'cancelled', reloadRequired: false }
  }
  return {
    preview, confirm, cancel,
    auditDescriptor: (owner, token) => {
      coordinator.assertSession(owner, true)
      const job = active
      if (!job || job.phase !== 'ready' || !sameOwner(job.owner, owner) || token !== job.token || clock() >= job.expiresAt) throw error('INVALID_PREVIEW')
      return { sourceFingerprint: job.sourceFingerprint, identityFingerprint: job.identityFingerprint, summary: { ...job.summary } }
    },
    status: () => ({ phase: active ? active.closing ? 'stopping' : active.phase : 'idle' }),
    dispose: async () => { if (active) { const job = active; await stop(job); if (job.confirmation) await job.confirmation } }
  }
}
module.exports = { DEFAULT_LIMITS, RestoreError, createRestoreController }
