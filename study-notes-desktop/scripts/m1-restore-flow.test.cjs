const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createDocumentSession } = require('../electron/document-session')
const { createRestoreFlow, OPERATIONS } = require('../electron/restore-flow')
const { writeRestoreAudit } = require('../electron/restore-audit')
const { LocalDataError } = require('../electron/local-store')
const { prepareRestoreCandidate } = require('../electron/restore-candidate')
const { makeCorpus } = require('./m1-fixtures.cjs')
async function setup(options = {}) {
  const artifacts = path.resolve(__dirname, '../ui-artifacts'); await fs.mkdir(artifacts, { recursive: true })
  const root = await fs.mkdtemp(path.join(artifacts, 'm1-flow-')), handlers = new Map(), calls = { native: 0, preview: 0, confirm: 0, cancel: 0, reload: 0 }
  let stamp = { epoch: 'legacy', leaseId: randomUUID() }
  const coordinator = { session: () => ({ ...stamp }), status: () => ({ phase: 'ready' }), assertSession: value => { if (value?.epoch !== stamp.epoch || value?.leaseId !== stamp.leaseId) { const error = new LocalDataError('Stale instance'); error.code = 'STALE_SESSION'; throw error } }, advance: () => { stamp = { epoch: randomUUID(), leaseId: randomUUID() } } }
  const documents = createDocumentSession(coordinator), webContents = { mainFrame: { url: 'file:///trusted/index.html' }, reload: () => { calls.reload++ } }, window = { webContents, isDestroyed: () => false }
  const token = randomUUID(), summary = { ...prepareRestoreCandidate(makeCorpus({ scale: 'empty' })).summary, backupCreatedAt: null }
  const descriptor = { sourceFingerprint: 'a'.repeat(64), identityFingerprint: 'b'.repeat(64), summary }
  const controller = { status: () => ({ phase: 'idle' }), preview: async () => { calls.preview++; return { token, summary, expiresInMs: 300000 } }, auditDescriptor: () => descriptor, confirm: async () => { calls.confirm++; coordinator.advance(); return { committed: true, status: 'committed', reloadRequired: true } }, cancel: async () => { calls.cancel++; return { committed: false, status: 'cancelled', reloadRequired: false } }, dispose: async () => {} }
  if (options.controller) Object.assign(controller, options.controller({ calls, coordinator, token }))
  const dialog = { showOpenDialog: async () => { calls.native++; return options.choose ? options.choose() : { canceled: false, filePaths: [path.join(root, 'backup-2026-10-17T00-00-00-000Z-abcd1234.json')] } } }
  const flow = createRestoreFlow({ root, coordinator, documents, controller, dialog, ipcMain: { handle: (channel, callback) => handlers.set(channel, callback) }, getWindow: () => window, isTrusted: url => url === webContents.mainFrame.url, ...(options.audit ? { audit: options.audit } : {}), ...(options.readHistory ? { readHistory: options.readHistory } : {}) })
  const owner = documents.snapshot(), event = { sender: webContents, senderFrame: webContents.mainFrame }
  const invoke = (operation, value, session = owner, source = event) => handlers.get('personal:restore-' + operation)(source, { session, value })
  return { root, calls, token, descriptor, coordinator, documents, window, event, flow, owner, invoke }
}
test('文档轮换撤销旧文档但不依赖后端epoch改变；旧数据lease本身仍未刷新', async () => {
  const f = await setup(), old = f.owner
  const previous = f.documents.rotate()
  assert.equal(previous, old.documentId); assert.throws(() => f.documents.assertDocument(old), /页面或数据会话/)
  assert.doesNotThrow(() => f.coordinator.assertSession(old)); assert.notEqual(f.documents.snapshot().documentId, old.documentId)
})
test('五种恢复通道逐一拒绝外部窗口/frame/URL，不触发原生选择或后台', async () => {
  const f = await setup()
  const events = [{ ...f.event, sender: {} }, { ...f.event, senderFrame: { url: 'https://foreign.invalid' } }, { ...f.event, senderFrame: null }]
  for (const source of events) for (const op of OPERATIONS) { const result = await f.invoke(op, undefined, f.owner, source); assert.equal(result.ok, false); assert.equal(result.error, '无法访问本机数据。') }
  assert.equal(f.calls.native, 0); assert.equal(f.calls.preview, 0)
})
test('页面路径/目标/摘要不能传给原生选择器，用户取消不创建目标文件', async () => {
  const f = await setup({ choose: () => ({ canceled: true, filePaths: [] }) })
  for (const value of [{ path: 'C:/private' }, { manifestPath: '/tmp/a' }, 'a', []]) assert.equal((await f.invoke('choose', value)).code, 'INVALID_RESTORE_REQUEST')
  assert.equal(f.calls.native, 0)
  assert.deepEqual((await f.invoke('choose')).data, { cancelled: true }); assert.equal(f.calls.preview, 0); assert.deepEqual(await fs.readdir(f.root), [])
})
test('选择器迟到/导航后不能读取旧路径或创建预览', async () => {
  let deliver
  const gate = new Promise(resolve => { deliver = resolve }), f = await setup({ choose: () => gate })
  const choosing = f.invoke('choose'), old = f.documents.rotate(); f.flow.onNavigation(old)
  deliver({ canceled: false, filePaths: [path.join(f.root, 'chosen.json')] })
  assert.equal((await choosing).code, 'STALE_SESSION'); assert.equal(f.calls.preview, 0)
})
test('重复选择不弹第二个原生框，取消会使未决选择结果失效', async () => {
  let deliver
  const gate = new Promise(resolve => { deliver = resolve }), f = await setup({ choose: () => gate })
  const choosing = f.invoke('choose')
  assert.equal((await f.invoke('choose')).code, 'RESTORE_BUSY'); await f.invoke('cancel')
  deliver({ canceled: false, filePaths: [path.join(f.root, 'chosen.json')] })
  assert.equal((await choosing).data.cancelled, true); assert.equal(f.calls.native, 1); assert.equal(f.calls.preview, 0)
})
test('确认要求明确ack及精确字段，不接受伪路径或用户提供的摘要', async () => {
  const f = await setup(); await f.invoke('choose')
  for (const value of [{ token: f.token }, { token: f.token, acknowledged: false }, { token: f.token, acknowledged: true, path: '/tmp/x' }, { token: f.token, acknowledged: true, summary: {} }]) assert.equal((await f.invoke('confirm', value)).code, 'INVALID_RESTORE_REQUEST')
  assert.equal(f.calls.confirm, 0); assert.deepEqual(await fs.readdir(f.root), [])
})

test('确认与取消显式拒绝带业务属性的数组及非对象，拒绝后合法预览仍可用', async () => {
  const f = await setup(); await f.invoke('choose')
  const disguisedConfirm = Object.assign([], { token: f.token, acknowledged: true })
  const disguisedCancel = Object.assign([], { token: f.token })
  for (const value of [disguisedConfirm, [], null, true, 1, f.token]) assert.equal((await f.invoke('confirm', value)).code, 'INVALID_RESTORE_REQUEST')
  for (const value of [disguisedCancel, [], true, 1, f.token]) assert.equal((await f.invoke('cancel', value)).code, 'INVALID_RESTORE_REQUEST')
  assert.equal(f.calls.confirm, 0); assert.equal(f.calls.cancel, 0); assert.deepEqual(await fs.readdir(f.root), [])
  assert.equal((await f.invoke('confirm', { token: f.token, acknowledged: true })).data.committed, true)
})
test('恢复自身换代的结果可返回原文档，普通旧写仍拒绝，旧文档仅可状态/重载', async () => {
  const f = await setup(), chosen = await f.invoke('choose')
  const result = await f.invoke('confirm', { token: chosen.data.token, acknowledged: true })
  assert.equal(result.ok, true); assert.equal(result.data.committed, true); assert.equal(result.documentId, f.owner.documentId)
  assert.throws(() => f.documents.assert(f.owner), /Stale/)
  const status = await f.invoke('status'); assert.equal(status.ok, true); assert.equal(status.data.needsReload, true)
  assert.equal((await f.invoke('reload')).ok, true); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.calls.reload, 1)
  const files = await fs.readdir(path.join(f.root, 'restore-history')); assert.equal(files.length, 2)
  const joined = (await Promise.all(files.map(file => fs.readFile(path.join(f.root, 'restore-history', file), 'utf8')))).join('')
  for (const secret of [f.token, f.owner.documentId, f.owner.leaseId, f.root, 'encryptedKey', 'apiKey']) assert.equal(joined.includes(secret), false)
  assert.equal(joined.includes('restore-confirmation/1'), true); assert.equal(joined.includes('sourceFingerprint'), true)
})
test('确认审计开始失败不能执行恢复，结果审计失败不伪报数据未提交', async () => {
  const denied = await setup({ audit: async () => { throw new LocalDataError('Synthetic audit denied') } }); await denied.invoke('choose')
  assert.equal((await denied.invoke('confirm', { token: denied.token, acknowledged: true })).ok, false); assert.equal(denied.calls.confirm, 0)
  const partial = await setup({ audit: async (...args) => { if (args[2] === 'result') throw Error('Synthetic result audit denied'); return writeRestoreAudit(...args) } }); await partial.invoke('choose')
  const result = await partial.invoke('confirm', { token: partial.token, acknowledged: true })
  assert.equal(result.data.committed, true); assert.match(result.data.auditWarning, /不要重复恢复/)
})
test('确认已完成但回复尚未被页面处理时，迟到取消不能把已提交伪报为未提交', async () => {
  const f = await setup(); await f.invoke('choose')
  assert.equal((await f.invoke('confirm', { token: f.token, acknowledged: true })).data.committed, true)
  const cancelled = await f.invoke('cancel', { token: f.token })
  assert.equal(cancelled.ok, true); assert.equal(cancelled.data.committed, true); assert.equal(cancelled.data.reloadRequired, true)
})
test('确认期间导航取消原文档操作，旧确认回复不能给新文档续权', async () => {
  let resolveResult, entered
  const started = new Promise(resolve => { entered = resolve }), gate = new Promise(resolve => { resolveResult = resolve })
  const f = await setup({ controller: ({ coordinator }) => ({ confirm: async () => { entered(); return gate }, cancel: async () => { coordinator.advance(); resolveResult({ committed: false, status: 'cancelled', reloadRequired: true }); return { committed: false, status: 'cancelled', reloadRequired: true } } }) })
  await f.invoke('choose'); const pending = f.invoke('confirm', { token: f.token, acknowledged: true }); await started
  const old = f.documents.rotate(); f.flow.onNavigation(old)
  assert.equal((await pending).code, 'STALE_SESSION'); assert.notEqual(f.documents.snapshot().documentId, f.owner.documentId)
})
test('取消必须等待确认结果审计，不丢失已提交后的审计警告', async () => {
  let releaseAudit, entered
  const auditing = new Promise(resolve => { entered = resolve }), gate = new Promise(resolve => { releaseAudit = resolve })
  const f = await setup({ audit: async (...args) => { if (args[2] === 'result') { entered(); await gate; throw Error('Synthetic result audit failed') }; return writeRestoreAudit(...args) } })
  await f.invoke('choose'); const confirming = f.invoke('confirm', { token: f.token, acknowledged: true }); await auditing
  let cancelledReturned = false; const cancelling = f.invoke('cancel', { token: f.token }).then(value => { cancelledReturned = true; return value })
  await new Promise(resolve => setImmediate(resolve)); assert.equal(cancelledReturned, false)
  releaseAudit(); assert.equal((await confirming).data.committed, true)
  const result = await cancelling; assert.equal(result.data.committed, true); assert.match(result.data.auditWarning, /不要重复恢复/)
})

test('错误取消令牌不能抹去进行中的确认结果或让新页面丢失恢复提示', async () => {
  let releaseAudit, entered
  const auditing = new Promise(resolve => { entered = resolve }), gate = new Promise(resolve => { releaseAudit = resolve })
  const f = await setup({
    audit: async (...args) => { if (args[2] === 'request') { entered(); await gate }; return writeRestoreAudit(...args) },
    controller: ({ token }) => ({ cancel: async (_owner, value) => {
      if (value !== token) { const error = new LocalDataError('Invalid preview'); error.code = 'INVALID_PREVIEW'; throw error }
      return { committed: false, status: 'cancelled', reloadRequired: false }
    } })
  })
  await f.invoke('choose'); const confirming = f.invoke('confirm', { token: f.token, acknowledged: true }); await auditing
  assert.equal((await f.invoke('cancel', { token: randomUUID() })).code, 'INVALID_PREVIEW')
  releaseAudit(); assert.equal((await confirming).data.committed, true)
  assert.equal((await f.invoke('status')).data.lastOutcome?.committed, true)
  f.documents.rotate()
  assert.equal((await f.invoke('status', undefined, f.documents.snapshot())).data.lastOutcome?.committed, true)
})
test('审计不覆盖既有记录，拒绝私密文本伪装计数和目录junction', async () => {
  const f = await setup(), id = randomUUID(); await writeRestoreAudit(f.root, id, 'request', f.descriptor)
  const file = path.join(f.root, 'restore-history', id + '.request.json'), before = await fs.readFile(file)
  await assert.rejects(writeRestoreAudit(f.root, id, 'request', f.descriptor)); assert.deepEqual(await fs.readFile(file), before)
  await assert.rejects(writeRestoreAudit(f.root, randomUUID(), 'request', { ...f.descriptor, summary: { ...f.descriptor.summary, diaries: 'PRIVATE-BODY' } }))
  const other = await setup(), outside = path.join(other.root, 'outside'); await fs.mkdir(outside)
  await fs.symlink(outside, path.join(other.root, 'restore-history'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(writeRestoreAudit(other.root, randomUUID(), 'request', other.descriptor)); assert.deepEqual(await fs.readdir(outside), [])
})

test('迟到启动历史不能盖过新确认；历史读取失败不阻止合法确认', async () => {
  let deliver
  const gate = new Promise(resolve => { deliver = resolve }), f = await setup({ readHistory: () => gate })
  await f.invoke('choose'); assert.equal((await f.invoke('confirm', { token: f.token, acknowledged: true })).data.committed, true)
  deliver({ committed: false, status: 'cancelled', historical: true })
  assert.equal((await f.invoke('status')).data.lastOutcome.committed, true)
  const other = await setup({ readHistory: async () => { throw Error('PRIVATE-HISTORY-FAILURE') } })
  assert.equal((await other.invoke('status')).data.lastOutcome.committed, 'unknown')
  await other.invoke('choose'); assert.equal((await other.invoke('confirm', { token: other.token, acknowledged: true })).data.committed, true)
  assert.equal((await other.invoke('status')).data.lastOutcome.committed, true)
})
