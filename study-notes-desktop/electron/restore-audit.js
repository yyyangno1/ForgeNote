const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { LocalDataError } = require('./local-store')
const { RULE_VERSION } = require('./learning-guards')
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
async function writeRestoreAudit(root, id, stage, data) {
  if (!UUID.test(id) || !['request', 'result'].includes(stage) || !path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root) throw new LocalDataError('恢复确认记录参数无效。')
  const record = { version: 1, operationId: id, stage, time: new Date().toISOString(), confirmationVersion: 'restore-confirmation/1' }
  if (stage === 'request') {
    if (![data.sourceFingerprint, data.identityFingerprint].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) throw new LocalDataError('恢复确认依据无效。')
    if (!data.summary || !['diaries', 'todos', 'checkins', 'tasks'].every(name => Number.isSafeInteger(data.summary[name]) && data.summary[name] >= 0 && data.summary[name] <= 2000000) || data.summary.conversionVersion !== 'restore-candidate/1' || data.summary.ruleVersion !== RULE_VERSION) throw new LocalDataError('恢复确认摘要无效。')
    const time = data.summary.backupCreatedAt
    if (time !== null && (typeof time !== 'string' || !Number.isFinite(Date.parse(time)) || new Date(time).toISOString() !== time)) throw new LocalDataError('备份时间格式无效。')
    Object.assign(record, { sourceFingerprint: data.sourceFingerprint, identityFingerprint: data.identityFingerprint, counts: { diaries: data.summary.diaries, todos: data.summary.todos, checkins: data.summary.checkins, tasks: data.summary.tasks }, conversionVersion: data.summary.conversionVersion, ruleVersion: data.summary.ruleVersion, backupCreatedAt: data.summary.backupCreatedAt })
  } else Object.assign(record, { committed: [true, false, 'unknown'].includes(data.committed) ? data.committed : 'unknown', status: ['committed', 'needs-reload', 'cancelled', 'not-committed', 'refused'].includes(data.status) ? data.status : 'needs-reload', reloadRequired: data.reloadRequired === true })
  const bytes = Buffer.from(JSON.stringify(record, null, 2))
  if (bytes.length > 4096) throw new LocalDataError('恢复确认记录超出预算。')
  let handle, temp
  try {
    await fs.mkdir(root, { recursive: true }); const canonical = await fs.realpath(root), directory = path.join(canonical, 'restore-history')
    await fs.mkdir(directory).catch(error => { if (error.code !== 'EEXIST') throw error })
    const stat = await fs.lstat(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(canonical, await fs.realpath(directory)) !== 'restore-history') throw Error('Unsafe audit directory')
    const target = path.join(directory, id + '.' + stage + '.json')
    try { await fs.lstat(target); throw Error('Audit already exists') } catch (error) { if (error.code !== 'ENOENT') throw error }
    temp = path.join(directory, id + '.' + stage + '.' + randomUUID() + '.tmp')
    handle = await fs.open(temp, 'wx', 0o600); await handle.writeFile(bytes); await handle.sync(); await handle.close(); handle = null
    await fs.rename(temp, target)
  } catch { throw new LocalDataError('恢复确认记录保存失败，未自动重复恢复；请检查数据目录权限和可用空间。') }
  finally { if (handle) await handle.close(); if (temp) await fs.unlink(temp).catch(() => {}) }
}
module.exports = { writeRestoreAudit }
