const { contextBridge, ipcRenderer } = require('electron')
const invalidated = new Set()
let cachedStamp = null, revoked = false
ipcRenderer.on('personal:session-invalidated', (_event, value) => {
  if (typeof value?.leaseId === 'string') {
    invalidated.add(value.leaseId)
    if (cachedStamp?.leaseId === value.leaseId) revoked = true
    if (invalidated.size > 16) invalidated.delete(invalidated.values().next().value)
  }
})

// One private stamp per document. Info polling cannot renew an old editor's
// authority after restore/failed maintenance. A real reload obtains a new stamp.
const documentReady = document.readyState === 'loading'
  ? new Promise(resolve => window.addEventListener('DOMContentLoaded', resolve, { once: true }))
  : Promise.resolve()
const session = documentReady.then(async () => {
  const result = await ipcRenderer.invoke('personal:session')
  if (!result.ok) throw new Error(result.error || '无法建立本机数据会话。')
  cachedStamp = Object.freeze(result.data)
  revoked ||= invalidated.has(cachedStamp.leaseId)
  return cachedStamp
})
session.catch(() => {}) // Failure is reported to each actual caller, not globally.
const invoke = async (channel, value) => {
  const stale = () => ({ ok: false, code: 'STALE_SESSION', error: '数据或运行实例已变化，请重新打开页面；旧操作未继续写入。' })
  try {
    const stamp = await session
    if (revoked || invalidated.has(stamp.leaseId)) return stale()
    const result = await ipcRenderer.invoke(channel, { session: stamp, value })
    // Epoch/lease admission precedes every view's revision comparison.
    if (revoked || invalidated.has(stamp.leaseId) || (result.ok && result.epoch !== stamp.epoch)) return stale()
    return result
  }
  catch (error) { return { ok: false, code: 'SESSION_UNAVAILABLE', error: error.message || '本机数据会话不可用，请重新打开程序。' } }
}
const restoreInvoke = async (operation, value) => {
  try {
    const stamp = await session
    if (['choose', 'confirm'].includes(operation) && (revoked || invalidated.has(stamp.leaseId))) return { ok: false, code: 'STALE_SESSION', error: '页面会话已变化，请重新打开后恢复。' }
    const result = await ipcRenderer.invoke('personal:restore-' + operation, { session: stamp, value })
    if (result.ok && result.documentId !== stamp.documentId) return { ok: false, code: 'STALE_SESSION', error: '页面已变化，旧恢复回复未采用。' }
    // A confirmation revokes this very lease. Admit only its fixed restore
    // reply; do not renew cachedStamp or let ordinary old writes through.
    if (operation === 'choose' && (revoked || invalidated.has(stamp.leaseId))) return { ok: false, code: 'STALE_SESSION', error: '页面会话已变化，预览已失效。' }
    return { ok: result.ok, data: result.data, error: result.error, code: result.code }
  } catch { return { ok: false, code: 'RESTORE_UNAVAILABLE', error: '恢复会话不可用，请重新打开程序。' } }
}

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  restore: Object.fromEntries(['choose', 'confirm', 'cancel', 'status', 'reload'].map(operation => [operation, value => restoreInvoke(operation, value)])),
  learning: Object.fromEntries(['getState', 'savePreferences', 'saveConfig', 'testConnection', 'analyze', 'continueAnalysis', 'replan', 'cancel', 'saveSupplement', 'saveTask', 'toggleTask', 'recordFeedback', 'deleteTask', 'importTask', 'schedule'].map(operation => [operation, value => invoke(`learning:${operation}`, value)])),
  local: {
    request: value => invoke('personal:request', value),
    info: () => invoke('personal:info'),
    backup: () => invoke('personal:backup'),
    openFolder: () => invoke('personal:open-folder')
  }
})
