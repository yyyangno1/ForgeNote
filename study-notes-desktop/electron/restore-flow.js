// Trusted-window/native-chooser orchestration. Renderer values never provide
// filesystem paths, summaries, document IDs or the private audit descriptor.
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { LocalDataError } = require('./local-store')
const { writeRestoreAudit } = require('./restore-audit')
const { readRestoreHistory } = require('./restore-history')
const OPERATIONS = ['choose', 'confirm', 'cancel', 'status', 'reload']
function failure(code, message) { const error = new LocalDataError(message); error.code = code; throw error }
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const noValue = value => { if (value !== undefined && value !== null) failure('INVALID_RESTORE_REQUEST', '此恢复操作不接受路径或其他参数。') }
function createRestoreFlow({ root, coordinator, documents, controller, getWindow, isTrusted, dialog, ipcMain, audit = writeRestoreAudit, readHistory = readRestoreHistory }) {
  let choosing = false, confirming = false, sequence = 0, preview = null, activeOwner = null, lastOutcome = null
  let confirmDone = Promise.resolve(), finishConfirm = () => {}, outcomeOwner = null
  let historyReplaced = false
  const historyReady = Promise.resolve().then(() => readHistory(root)).then(value => { if (!historyReplaced) lastOutcome = value }).catch(() => { if (!historyReplaced) lastOutcome = { committed: 'unknown', status: 'history-unconfirmed', time: null, historical: true, auditWarning: '恢复记录未能完整核对；请检查当前资料，不要直接重复恢复。' } })
  const ownerCurrent = owner => { try { documents.assert(owner, true); return true } catch { return false } }
  const validateSource = event => {
    const window = getWindow()
    return window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && isTrusted(event.senderFrame?.url)
  }
  async function choose(owner, value) {
    noValue(value); documents.assert(owner, true)
    if (choosing || confirming || controller.status().phase !== 'idle') failure('RESTORE_BUSY', '请先取消当前预览或等待后台结束。')
    choosing = true; activeOwner = owner; const ticket = ++sequence
    try {
      const chosen = await dialog.showOpenDialog(getWindow(), { title: '选择完整备份清单', buttonLabel: '预览备份', properties: ['openFile'], filters: [{ name: '完整备份清单（backup-…）', extensions: ['json'] }] })
      documents.assert(owner, true)
      if (ticket !== sequence) return { cancelled: true }
      if (chosen.canceled) return { cancelled: true }
      if (!Array.isArray(chosen.filePaths) || chosen.filePaths.length !== 1 || !path.isAbsolute(chosen.filePaths[0])) failure('INVALID_BACKUP_SELECTION', '请选择一份完整备份清单。')
      const result = await controller.preview(owner, chosen.filePaths[0])
      documents.assert(owner, true)
      if (ticket !== sequence) { await controller.cancel(owner, result.token); return { cancelled: true } }
      preview = { owner, token: result.token }; historyReplaced = true; lastOutcome = null
      return { cancelled: false, ...result, fileName: path.basename(chosen.filePaths[0]) }
    } finally { choosing = false }
  }
  async function confirm(owner, value) {
    documents.assert(owner, true)
    if (!isObject(value) || Object.keys(value).sort().join() !== 'acknowledged,token' || value.acknowledged !== true || typeof value.token !== 'string') failure('INVALID_RESTORE_REQUEST', '请查看恢复范围并明确确认；不接受额外参数。')
    if (confirming || !preview || value.token !== preview.token || preview.owner.documentId !== owner.documentId || preview.owner.leaseId !== owner.leaseId) failure('INVALID_PREVIEW', '预览无效或已确认，请重新选择备份。')
    const descriptor = controller.auditDescriptor(owner, value.token), operationId = randomUUID()
    confirming = true
    confirmDone = new Promise(resolve => { finishConfirm = resolve })
    let requested = false, result
    try {
      await audit(root, operationId, 'request', descriptor); requested = true
      documents.assert(owner, true)
      preview = null
      result = await controller.confirm(owner, value.token)
    } catch (error) {
      if (!requested) { confirming = false; finishConfirm(); throw error }
      result = { committed: false, status: 'refused', reloadRequired: !ownerCurrent(owner), error: error instanceof LocalDataError ? error.message : '恢复未执行，请重新预览。' }
    }
    try { await audit(root, operationId, 'result', result) }
    catch { result = { ...result, auditWarning: '恢复结果记录保存失败；请按当前资料检查，不要重复恢复。' } }
    finally { confirming = false; finishConfirm(result) }
    // A rejected cancellation or navigation can invalidate UI replies, not the
    // factual outcome. No later choose can start while confirming is true;
    // there is no await between clearing it and recording this result.
    historyReplaced = true; lastOutcome = { committed: result.committed, status: result.status, time: new Date().toISOString(), auditWarning: result.auditWarning || null }; outcomeOwner = owner
    return result
  }
  async function cancel(owner, value) {
    documents.assertDocument(owner)
    if (value !== undefined && value !== null && (!isObject(value) || Object.keys(value).join() !== 'token' || typeof value.token !== 'string')) failure('INVALID_RESTORE_REQUEST', '取消参数无效。')
    const ticket = ++sequence, pendingConfirmation = confirming ? confirmDone : null
    let result = await controller.cancel(owner, value?.token)
    if (pendingConfirmation) { const completed = await pendingConfirmation; if (completed) result = completed }
    if (!ownerCurrent(owner) && !result.reloadRequired) result = { committed: outcomeOwner?.documentId === owner.documentId && outcomeOwner?.leaseId === owner.leaseId ? lastOutcome.committed : 'unknown', status: 'needs-reload', reloadRequired: true }
    if (result.reloadRequired && ticket === sequence) { historyReplaced = true; lastOutcome = { committed: result.committed, status: result.status, time: new Date().toISOString(), auditWarning: result.auditWarning || null }; outcomeOwner = owner }
    preview = null; return result
  }
  async function status(owner, value) {
    noValue(value); documents.assertDocument(owner)
    await historyReady; documents.assertDocument(owner)
    const storagePhase = coordinator.status().phase
    return { phase: choosing ? 'choosing' : confirming && controller.status().phase === 'idle' ? 'finishing' : controller.status().phase, storagePhase, needsReload: !['restoring', 'initializing', 'validating'].includes(storagePhase) && !ownerCurrent(owner), lastOutcome }
  }
  function reload(owner, value) {
    noValue(value); documents.assertDocument(owner)
    if (choosing || confirming || controller.status().phase !== 'idle' || ['restoring', 'initializing', 'validating'].includes(coordinator.status().phase)) failure('RESTORE_BUSY', '后台尚未结束，请稍后重新打开。')
    setImmediate(() => { try { documents.assertDocument(owner); const window = getWindow(); if (window && !window.isDestroyed()) window.webContents.reload() } catch {} })
    return { scheduled: true }
  }
  const actions = { choose, confirm, cancel, status, reload }
  for (const operation of OPERATIONS) ipcMain.handle('personal:restore-' + operation, async (event, packet) => {
    if (!validateSource(event)) return { ok: false, error: '无法访问本机数据。' }
    try {
      documents.assertDocument(packet?.session)
      const data = await actions[operation](packet.session, packet.value)
      documents.assertDocument(packet.session)
      return { ok: true, data, documentId: packet.session.documentId }
    } catch (error) { return { ok: false, code: error.code || 'RESTORE_FAILED', error: error instanceof LocalDataError ? error.message : '恢复操作未完成，请检查当前资料后重试。' } }
  })
  return {
    onNavigation: oldDocument => {
      sequence++
      const owner = activeOwner
      if (owner?.documentId === oldDocument) { controller.cancel(owner).catch(() => {}); preview = null }
    },
    dispose: () => { sequence++; return controller.dispose() }
  }
}
module.exports = { createRestoreFlow, OPERATIONS }
