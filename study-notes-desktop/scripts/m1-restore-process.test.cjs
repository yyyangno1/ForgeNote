const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createRestoreController } = require('../electron/restore-controller')
const { createDataCoordinator } = require('../electron/data-coordinator')
const { prepareRestoreCandidate } = require('../electron/restore-candidate')
const { FILE, readRunning, assertNoRestoreWriter, markRunning, clearRunning } = require('../electron/restore-running')
const { digest } = require('./m1-fixtures.cjs')
const { nodeSpawner, fixture, originalBytes, readFresh } = require('./m1-restore-process-helper.cjs')
async function setup(config = {}, options = {}) {
  const f = await fixture(config), c = await createDataCoordinator(f.root), controller = createRestoreController(f.root, c, { spawn: nodeSpawner(), ...options })
  return { ...f, c, controller }
}
for (const [scale, seed] of [['empty', 101], ['small', 101], ['long', 101], ['target', 101], ['target', 202], ['target', 303]]) test('独立进程预览零写入/确认整批提交：' + scale + '/' + seed, { timeout: 30000 }, async t => {
  let pid = null, peakRss = 0
  const f = await setup({ scale, seed }, { spawn: nodeSpawner({ onSpawn: child => { pid = child.getPid() } }), onMetrics: value => { peakRss = Math.max(peakRss, value.rss || 0, value.maxRss || 0) } }); t.after(() => f.controller.dispose())
  const owner = f.c.session(), before = await originalBytes(f.root), listing = await fs.readdir(f.root)
  const preview = await f.controller.preview(owner, f.manifestPath)
  assert.notEqual(pid, process.pid); assert.equal(preview.summary.diaries, f.input.notes.diaries.length)
  assert.deepEqual(await fs.readdir(f.root), listing); assert.deepEqual(await originalBytes(f.root), before)
  assert.equal(Object.keys(preview).sort().join(), 'expiresInMs,summary,token'); assert.equal(JSON.stringify(preview).includes(f.root), false)
  assert.ok(peakRss > 0 && peakRss <= 768 * 1024 * 1024)
  const result = await f.controller.confirm(owner, preview.token)
  assert.equal(result.committed, true); assert.equal(result.status, 'committed'); assert.equal(result.reloadRequired, true)
  assert.throws(() => f.c.assertSession(owner), /变化/)
  const state = await f.c.invoke(f.c.session(), 'learning', 'getState'), expected = prepareRestoreCandidate(f.input)
  assert.equal(digest(state.tasks.map(row => row.id)), digest(expected.learning.tasks.map(row => row.id)))
  const notes = await f.c.invoke(f.c.session(), 'local', 'request', { method: 'GET', url: '/diary/list', params: { page: 1, size: 1 } })
  assert.equal(notes.total, expected.notes.diaries.length)
  assert.deepEqual(await originalBytes(f.root), before); assert.equal(await readRunning(f.root), null)
  assert.equal(f.controller.status().phase, 'idle')
})
test('坏指针仍可预览并凭内部维护许可恢复，旧坏字节留在独立副本', async t => {
  const f = await setup({ bad: true }); t.after(() => f.controller.dispose())
  assert.equal(f.c.status().phase, 'recovery')
  const p = await f.controller.preview(f.c.session(), f.manifestPath), result = await f.controller.confirm(f.c.session(), p.token)
  assert.equal(result.committed, true); assert.equal(f.c.status().phase, 'ready')
  const [folder] = await fs.readdir(path.join(f.root, 'backups'))
  assert.equal(await fs.readFile(path.join(f.root, 'backups', folder, 'active.json'), 'utf8'), '{BAD-POINTER')
})
test('预览重复/伪token/跨会话/过期/二次确认拒绝，不消费别人的有效预览', async t => {
  let clock = 1
  const f = await setup({}, { clock: () => clock }); t.after(() => f.controller.dispose())
  const owner = f.c.session(), p = await f.controller.preview(owner, f.manifestPath)
  await assert.rejects(f.controller.preview(owner, f.manifestPath), error => error.code === 'RESTORE_BUSY')
  await assert.rejects(f.controller.confirm(owner, randomUUID()), error => error.code === 'INVALID_PREVIEW')
  assert.throws(() => f.controller.confirm({ ...owner, leaseId: randomUUID() }, p.token), /变化/)
  clock += p.expiresInMs
  await assert.rejects(f.controller.confirm(owner, p.token), error => error.code === 'INVALID_PREVIEW')
  await f.controller.dispose(); assert.equal(f.c.session().leaseId, owner.leaseId)
  const second = await f.controller.preview(owner, f.manifestPath), done = f.controller.confirm(owner, second.token)
  await assert.rejects(f.controller.confirm(owner, second.token), error => error.code === 'INVALID_PREVIEW')
  assert.equal((await done).committed, true)
})
for (const mode of ['bytes', 'same-bytes-replaced']) test('确认前选中文件变化/身份替换拒绝：' + mode, async t => {
  const f = await setup(); t.after(() => f.controller.dispose())
  const before = await originalBytes(f.root), owner = f.c.session(), p = await f.controller.preview(owner, f.manifestPath)
  if (mode === 'bytes') await fs.appendFile(f.notesPath, ' ')
  else { await fs.rename(f.notesPath, f.notesPath + '.original'); await fs.copyFile(f.notesPath + '.original', f.notesPath) }
  const result = await f.controller.confirm(owner, p.token)
  assert.equal(result.committed, false); assert.equal(result.reloadRequired, false); assert.match(result.error, /变化或被替换/)
  assert.equal(f.c.session().leaseId, owner.leaseId); assert.deepEqual(await originalBytes(f.root), before)
})
test('预览取消和无效Schema不留下worker、运行标记或数据写入', async t => {
  const f = await setup(); t.after(() => f.controller.dispose())
  const owner = f.c.session(), before = await originalBytes(f.root), p = await f.controller.preview(owner, f.manifestPath)
  assert.equal((await f.controller.cancel(owner, p.token)).committed, false)
  assert.equal(f.controller.status().phase, 'idle'); assert.equal(await readRunning(f.root), null)
  await fs.writeFile(f.notesPath, '{BAD')
  await assert.rejects(f.controller.preview(owner, f.manifestPath))
  assert.equal(f.controller.status().phase, 'idle'); assert.deepEqual(await originalBytes(f.root), before)
})
test('读取超时和RSS阈值实际终止后台进程，不启动第二份恢复', async t => {
  for (const mode of ['timeout', 'rss']) {
    const f = await setup({}, { limits: mode === 'timeout' ? { previewMs: 1 } : { rssBytes: 1 } }); t.after(() => f.controller.dispose())
    await assert.rejects(f.controller.preview(f.c.session(), f.manifestPath), error => error.code === (mode === 'timeout' ? 'TIMEOUT' : 'RESOURCE_LIMIT'))
    assert.equal(f.controller.status().phase, 'idle'); assert.equal(await readRunning(f.root), null)
  }
})
for (const point of ['before-switch', 'switched']) test('真正终止后台进程后按实际指针分类：' + point, async t => {
  const spawn = nodeSpawner({ onPacket: (packet, child) => { if (packet.type === 'checkpoint' && packet.point === point) child.kill('SIGKILL') } })
  const f = await setup({}, { spawn }); t.after(() => f.controller.dispose())
  const owner = f.c.session(), before = await originalBytes(f.root), p = await f.controller.preview(owner, f.manifestPath)
  const result = await f.controller.confirm(owner, p.token)
  assert.equal(result.committed, point === 'switched'); assert.equal(result.reloadRequired, true)
  assert.equal(f.c.status().phase, 'ready'); assert.deepEqual(await originalBytes(f.root), before); assert.equal(await readRunning(f.root), null)
})
test('退出观察超时不能重新activate或启动第二worker，真实退出后才解封', async t => {
  let worker, sentExecute = false
  const spawn = nodeSpawner({ denyKill: true, send: packet => { if (packet.type === 'execute') { sentExecute = true; return false } }, onSpawn: child => { worker = child } })
  const f = await setup({}, { spawn, limits: { executeMs: 50, stopMs: 20 } })
  t.after(async () => { worker?.forceKill(); await f.controller.dispose().catch(() => {}) })
  const owner = f.c.session(), p = await f.controller.preview(owner, f.manifestPath), result = await f.controller.confirm(owner, p.token)
  assert.equal(sentExecute, true); assert.equal(result.committed, 'unknown'); assert.equal(f.c.status().phase, 'recovery')
  await assert.rejects(f.controller.preview(f.c.session(), f.manifestPath), error => error.code === 'STOP_PENDING')
  const fresh = await readFresh(f.root); assert.notEqual(fresh.pid, process.pid); assert.equal(fresh.phase, 'recovery')
  worker.forceKill()
  const until = Date.now() + 3000
  while (f.c.status().phase !== 'ready' && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(f.c.status().phase, 'ready'); assert.equal(await readRunning(f.root), null)
  assert.equal((await readFresh(f.root)).phase, 'ready')
})
test('运行标记存活PID/坏JSON阻止新写，死亡PID才允许清理；不杀无关进程', async () => {
  const f = await fixture()
  const own = await markRunning(f.root, process.pid, randomUUID())
  await assert.rejects(assertNoRestoreWriter(f.root)); await assert.rejects(clearRunning(f.root, own))
  assert.equal((await createDataCoordinator(f.root)).status().phase, 'recovery')
  await fs.rename(path.join(f.root, FILE), path.join(f.root, FILE + '.saved-test-control'))
  await fs.writeFile(path.join(f.root, FILE), '{BAD')
  await assert.rejects(assertNoRestoreWriter(f.root)); assert.equal((await createDataCoordinator(f.root)).status().phase, 'recovery')
})
test('维护开始同步撤销旧lease，标记读取的await不能留下旧写窗口', async () => {
  const f = await fixture(), c = await createDataCoordinator(f.root), owner = c.session()
  const maintaining = c.withMaintenance(owner, async () => {})
  assert.throws(() => c.assertSession(owner), /变化/)
  await maintaining; assert.notEqual(c.session().leaseId, owner.leaseId)
})
test('外部指针变化使预览失效，撤销旧服务后保持恢复态，不覆盖外部坏指针', async t => {
  const f = await setup(); t.after(() => f.controller.dispose())
  const owner = f.c.session(), p = await f.controller.preview(owner, f.manifestPath), before = await originalBytes(f.root)
  await fs.writeFile(path.join(f.root, 'active.json'), '{EXTERNAL-POINTER')
  const result = await f.controller.confirm(owner, p.token)
  assert.equal(result.committed, false); assert.equal(result.reloadRequired, true); assert.match(result.error, /指针已变化/)
  assert.throws(() => f.c.assertSession(owner), /变化/); assert.equal(f.c.status().phase, 'recovery')
  assert.equal(await fs.readFile(path.join(f.root, 'active.json'), 'utf8'), '{EXTERNAL-POINTER'); assert.deepEqual(await originalBytes(f.root), before)
})
test('相同后端lease的不同文档不能确认旧token，新文档可终止旧只读预览', async t => {
  const f = await setup(); t.after(() => f.controller.dispose())
  const first = { ...f.c.session(), documentId: 'document-one' }, second = { ...f.c.session(), documentId: 'document-two' }
  const old = await f.controller.preview(first, f.manifestPath)
  await assert.rejects(f.controller.confirm(second, old.token), error => error.code === 'INVALID_PREVIEW')
  const next = await f.controller.preview(second, f.manifestPath)
  assert.notEqual(next.token, old.token); assert.equal((await f.controller.cancel(second, next.token)).committed, false)
})
test('维护失败后旧预览不能堵住新实例的预览', async t => {
  const f = await setup(); t.after(() => f.controller.dispose())
  const owner = f.c.session(); await f.controller.preview(owner, f.manifestPath)
  await assert.rejects(f.c.withMaintenance(owner, async () => { throw Error('Synthetic aborted maintenance') }))
  const next = await f.controller.preview(f.c.session(), f.manifestPath)
  await f.controller.cancel(f.c.session(), next.token)
})
test('最终rename之前再次核对备份，不能只信确认前的读取', async t => {
  let changed = false, edit
  const f = await fixture()
  const spawn = nodeSpawner({ onPacket: packet => { if (packet.type === 'checkpoint' && packet.point === 'before-switch') { changed = true; edit = fs.appendFile(f.learningPath, ' ') } }, send: (packet, child) => {
    if (changed && packet.type === 'guard-result') { edit.then(() => child.send(packet)); return false }
  } })
  const c = await createDataCoordinator(f.root), controller = createRestoreController(f.root, c, { spawn }); t.after(() => controller.dispose())
  const owner = c.session(), p = await controller.preview(owner, f.manifestPath), result = await controller.confirm(owner, p.token)
  assert.equal(changed, true); assert.equal(result.committed, false); assert.equal(result.reloadRequired, true); assert.match(result.error, /变化或被替换/)
  assert.equal(c.status().phase, 'ready')
})
test('取消发生于维护/暂存后也要按旧状态返回，并允许持原token取消', async t => {
  let controller, owner, token, cancellation
  const spawn = nodeSpawner({ onPacket: packet => { if (packet.type === 'checkpoint' && packet.point === 'notes-synced') cancellation = controller.cancel(owner, token) } })
  const f = await setup({}, { spawn }); controller = f.controller; owner = f.c.session(); t.after(() => controller.dispose())
  const p = await controller.preview(owner, f.manifestPath); token = p.token
  const result = await controller.confirm(owner, token)
  assert.equal(result.committed, false); assert.equal(result.reloadRequired, true); assert.equal((await cancellation).committed, false)
  assert.equal(f.c.status().phase, 'ready')
})
test('后台返回多余字段/错版本的摘要不能泄露原内容或变成有效预览', async t => {
  for (const mode of ['extra', 'type']) {
    const f = await setup({}, { spawn: nodeSpawner({ filter: packet => {
      if (packet.type === 'ready') { if (mode === 'extra') packet.summary.apiKey = 'PRIVATE-SENTINEL'; else packet.summary.conversionVersion = ['restore-candidate/1'] }
    } }) }); t.after(() => f.controller.dispose())
    await assert.rejects(f.controller.preview(f.c.session(), f.manifestPath), error => error.code === 'PROTOCOL_ERROR' && !error.message.includes('PRIVATE-'))
    assert.equal(f.controller.status().phase, 'idle')
  }
})
test('被终止worker的运行标记只在PID明确死亡后清理', async t => {
  let transport
  const f = await setup({}, { spawn: nodeSpawner({ onSpawn: worker => { transport = worker } }) }); t.after(() => f.controller.dispose())
  const owner = f.c.session(), p = await f.controller.preview(owner, f.manifestPath)
  const record = await markRunning(f.root, transport.getPid(), randomUUID())
  await assert.rejects(clearRunning(f.root, record))
  await f.controller.cancel(owner, p.token)
  await clearRunning(f.root, record); assert.equal(await readRunning(f.root), null)
})
test('旧清理与新登记按根目录串行，旧记录不得删除新的存活标记', async t => {
  let transport
  const f = await setup({}, { spawn: nodeSpawner({ onSpawn: worker => { transport = worker } }) }); t.after(() => f.controller.dispose())
  const owner = f.c.session(), preview = await f.controller.preview(owner, f.manifestPath)
  const old = await markRunning(f.root, transport.getPid(), randomUUID())
  await f.controller.cancel(owner, preview.token)
  const nonce = randomUUID()
  await Promise.all([clearRunning(f.root, old), markRunning(f.root, process.pid, nonce)])
  const current = await readRunning(f.root)
  assert.equal(current.value.nonce, nonce); assert.equal(current.value.pid, process.pid)
  await assert.rejects(clearRunning(f.root, old)); assert.equal((await readRunning(f.root)).value.nonce, nonce)
})
test('旧退出的迟到activate不得覆盖已开始的新维护实例', async () => {
  const f = await fixture(), c = await createDataCoordinator(f.root)
  let releaseOld, releaseNew, entered, guard
  const oldExit = new Promise(resolve => { releaseOld = resolve }), newGate = new Promise(resolve => { releaseNew = resolve }), newEntered = new Promise(resolve => { entered = resolve })
  await assert.rejects(c.withMaintenance(c.session(), async context => { context.deferActivationUntil(oldExit); throw Error('Synthetic stop pending') }))
  const next = c.withMaintenance(c.session(), async context => { guard = context.assertCurrent; entered(); await newGate; context.assertCurrent() })
  await newEntered; releaseOld(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(c.status().phase, 'restoring'); assert.doesNotThrow(() => guard())
  releaseNew(); await next; assert.equal(c.status().phase, 'ready')
})
test('父端失联的独立监督器主动退出，不依赖重CPU线程处理断连回调', { timeout: 18000 }, async t => {
  let worker
  const f = await setup({}, { spawn: nodeSpawner({ onSpawn: child => { worker = child }, send: packet => packet.type === 'ping' ? false : undefined }) }); t.after(() => f.controller.dispose())
  const owner = f.c.session(), before = await originalBytes(f.root)
  await f.controller.preview(owner, f.manifestPath)
  await new Promise(resolve => worker.once('exit', resolve))
  assert.equal(f.controller.status().phase, 'idle'); assert.equal(f.c.status().phase, 'ready')
  assert.deepEqual(await originalBytes(f.root), before); assert.equal(await readRunning(f.root), null)
})
