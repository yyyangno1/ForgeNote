// Auxiliary read-only metadata. Never chooses a generation, grants permission,
// replays an operation, or makes ordinary notes depend on audit readability.
const fs = require('node:fs/promises')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { readBounded } = require('./restore-input')
const fileIdentity = require('./file-identity')
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}'
const FILE = new RegExp('^(' + UUID + ')\\.(request|result)\\.json$')
const TEMP = new RegExp('^' + UUID + '\\.(request|result)\\.' + UUID + '\\.tmp$')
const LIMITS = Object.freeze({ entries: 2048, fileBytes: 4096, totalBytes: 8 * 1024 * 1024, activeMs: 2000 })
const uncertain = () => ({ committed: 'unknown', status: 'history-unconfirmed', time: null, historical: true, auditWarning: '恢复记录未能完整核对；请检查当前资料，不要直接重复恢复。' })
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === [...keys].sort().join()
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
function validRecord(value, id, stage) {
  const common = ['version', 'operationId', 'stage', 'time', 'confirmationVersion']
  const fields = stage === 'request' ? ['sourceFingerprint', 'identityFingerprint', 'counts', 'conversionVersion', 'ruleVersion', 'backupCreatedAt'] : ['committed', 'status', 'reloadRequired']
  if (!exact(value, [...common, ...fields]) || value.version !== 1 || value.operationId !== id || value.stage !== stage || !iso(value.time) || value.confirmationVersion !== 'restore-confirmation/1') return false
  if (stage === 'request') return [value.sourceFingerprint, value.identityFingerprint].every(text => typeof text === 'string' && /^[a-f0-9]{64}$/.test(text)) && exact(value.counts, ['diaries', 'todos', 'checkins', 'tasks']) && Object.values(value.counts).every(count => Number.isSafeInteger(count) && count >= 0 && count <= 2000000) && value.conversionVersion === 'restore-candidate/1' && typeof value.ruleVersion === 'string' && /^personal-rules\/[1-9]\d{0,2}$/.test(value.ruleVersion) && (value.backupCreatedAt === null || iso(value.backupCreatedAt))
  if (typeof value.reloadRequired !== 'boolean') return false
  if (value.committed === true) return value.reloadRequired && ['committed', 'needs-reload'].includes(value.status)
  if (value.committed === false) return ['cancelled', 'not-committed', 'refused', 'needs-reload'].includes(value.status)
  return value.committed === 'unknown' && value.status === 'needs-reload' && value.reloadRequired
}
async function readRestoreHistory(root, options = {}) {
  const io = options.io || fs, clock = options.clock || (() => performance.now()), limits = { ...LIMITS }
  for (const [name, value] of Object.entries(options.limits || {})) if (!Object.hasOwn(limits, name) || !Number.isSafeInteger(value) || value < 1 || value > limits[name]) return uncertain(); else limits[name] = value
  let directoryHandle
  try {
    if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root) return uncertain()
    const started = clock(), checkTime = () => { if (clock() - started >= limits.activeMs) throw Error('History budget exceeded') }
    let canonical
    try { canonical = await io.realpath(root) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
    const directory = path.join(canonical, 'restore-history')
    let before
    try { before = await fileIdentity.lstat(io, directory) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
    if (!before.isDirectory() || before.isSymbolicLink() || path.relative(canonical, await io.realpath(directory)) !== 'restore-history') return uncertain()
    const operations = new Map(); let entries = 0, totalBytes = 0
    checkTime(); directoryHandle = await io.opendir(directory)
    for await (const entry of directoryHandle) {
      checkTime(); if (++entries > limits.entries) return uncertain()
      if (TEMP.test(entry.name)) continue // Unpublished temp is never a committed audit record.
      const match = FILE.exec(entry.name)
      if (!match) return uncertain()
      const bytes = await readBounded(io, directory, entry.name, Math.min(limits.fileBytes, limits.totalBytes - totalBytes))
      totalBytes += bytes.length; checkTime()
      const [, id, stage] = match, record = JSON.parse(bytes.toString('utf8'))
      if (!validRecord(record, id, stage)) return uncertain()
      const pair = operations.get(id) || {}; pair[stage] = record; operations.set(id, pair)
    }
    const after = await fileIdentity.lstat(io, directory)
    if (!after.isDirectory() || after.isSymbolicLink() || !fileIdentity.same(before, after) || path.relative(canonical, await io.realpath(directory)) !== 'restore-history') return uncertain()
    checkTime()
    if (!operations.size) return null
    for (const pair of operations.values()) if (!pair.request || !pair.result) return uncertain()
    if (operations.size !== 1) return { committed: 'unknown', status: 'history-multiple', time: null, historical: true, auditWarning: null }
    const { result } = operations.values().next().value
    return { committed: result.committed, status: result.status, time: result.time, historical: true, auditWarning: null }
  } catch { return uncertain() }
  finally { if (directoryHandle) await directoryHandle.close().catch(() => {}) }
}
module.exports = { readRestoreHistory, LIMITS }
