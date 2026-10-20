// First-party CI test: private byte-matched source/bundle, hidden Electron only.
// No Windows input injection, foreground activation, real API or native-dialog claim.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { sources, tree, read } = require('./m1-todo-verify.cjs')
const { cleanEnvironment } = require('../electron/restore-process')
const { markerColor, validateCurrentFrame } = require('./capture-marker.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts'), sha = bytes => createHash('sha256').update(bytes).digest('hex')
const constructionPath = path.resolve(root, process.argv[2] || '')
const injection = `{
  const E = require('electron'); const H = E.ipcMain.handle.bind(E.ipcMain);
  globalThis.__uiVisibilityEvents = []; globalThis.__uiFetches = 0; globalThis.__uiDrop = null; globalThis.__uiPreventedUnloads = [];
  globalThis.fetch = async () => { globalThis.__uiFetches++; throw Error('No provider calls in isolated UI tests'); };
  E.app.on('browser-window-created', (_, w) => { w.on('show', () => globalThis.__uiVisibilityEvents.push('show')); w.on('focus', () => globalThis.__uiVisibilityEvents.push('focus')); w.webContents.on('will-prevent-unload', () => globalThis.__uiPreventedUnloads.push(w.webContents.getURL())); });
  E.ipcMain.handle = (channel, callback) => H(channel, async (...args) => {
    const result = await callback(...args), value = args[1]?.value, drop = globalThis.__uiDrop;
    if (result?.ok && drop && channel === drop.channel && (!drop.url || value?.url === drop.url) && (!drop.method || value?.method === drop.method)) {
      globalThis.__uiDrop = null; return { ok: false, code: 'SYNTHETIC_REPLY_LOST', error: '合成：已保存但回复丢失，请重试原请求。' };
    }
    return result;
  });
}
`
let app, page, owned = false, output, privateApp, profile
const checks = [], screenshots = [], errors = [], remote = [], routeSnapshots = []
async function hidden() {
  const view = await app.evaluate(({ app, BrowserWindow }) => ({ profile: app.getPath('userData'), electron: process.versions.electron, packaged: app.isPackaged, windows: BrowserWindow.getAllWindows().map(w => ({ visible: w.isVisible(), focused: w.isFocused() })), events: globalThis.__uiVisibilityEvents, fetches: globalThis.__uiFetches }))
  assert.equal(view.profile, profile); owned = true
  assert.equal(view.packaged, false); assert.ok(view.windows.length === 1 && view.windows.every(w => !w.visible && !w.focused))
  assert.deepEqual(view.events, []); assert.equal(view.fetches, 0)
  return view
}
async function close() {
  if (!app || !owned) return
  await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
  await app.close().catch(() => {}); app = null; owned = false
}
async function launch() {
  const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(privateApp, 'scripts/electron-test-entry.cjs')], env: { ...cleanEnvironment(), NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }, timeout: 20000 })
  const initial = await app.evaluate(({ app }) => app.getPath('userData'))
  assert.equal(initial, profile); owned = true
  app.context().on('request', request => { if (/^https?:/.test(request.url())) remote.push(request.url()) })
  await app.context().setOffline(true)
  page = await app.firstWindow(); page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message))
  await page.getByRole('link', { name: '学习清单', exact: true }).click()
  await page.getByRole('heading', { name: '我的学习清单', exact: true }).waitFor()
  await page.evaluate(() => {
    window.__uiRouteTrace = []
    for (const kind of ['popstate', 'hashchange']) window.addEventListener(kind, () => window.__uiRouteTrace.push({ kind, href: location.href, state: history.state }))
    const go = history.go.bind(history)
    history.go = delta => { window.__uiRouteTrace.push({ kind: 'history.go', delta, href: location.href, length: history.length }); return go(delta) }
    window.addEventListener('beforeunload', event => window.__uiRouteTrace.push({ kind: 'beforeunload', href: location.href, prevented: event.defaultPrevented }))
    const globals = document.getElementById('app').__vue_app__.config.globalProperties
    globals.$router.afterEach((to, from, failure) => window.__uiRouteTrace.push({ kind: 'router.afterEach', to: to.fullPath, from: from.fullPath, failureType: failure?.type, failureMessage: failure?.message }))
    globals.$router.onError(error => window.__uiRouteTrace.push({ kind: 'router.error', message: error.message }))
    const box = globals.$msgbox, confirm = box.confirm
    box.confirm = (...args) => {
      window.__uiRouteTrace.push({ kind: 'confirm.start', title: args[1] })
      return confirm(...args).then(result => { window.__uiRouteTrace.push({ kind: 'confirm.resolve' }); return result }, error => { window.__uiRouteTrace.push({ kind: 'confirm.reject', error: String(error) }); throw error })
    }
  })
  await hidden()
}
const state = () => page.evaluate(async () => { const result = await window.electronAPI.learning.getState(); if (!result.ok) throw Error(result.error); return result.data })
const dialog = title => page.getByRole('dialog', { name: title, exact: true })
async function bounded(promise, label, milliseconds = 10000) {
  let timer
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(label + ' exceeded ' + milliseconds + 'ms')), milliseconds) })]) }
  finally { clearTimeout(timer) }
}
async function shot(name) {
  const target = path.join(output, name + '.png')
  console.log(JSON.stringify({ phase: 'capture-start', name }))
  await hidden()
  await bounded(page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))) }), 'settle renderer')
  const marker = markerColor(screenshots.length + 1)
  await page.evaluate(color => {
    if (document.getElementById('__m1CaptureFrame')) throw Error('Capture marker already exists')
    const node = document.createElement('div'); node.id = '__m1CaptureFrame'; node.setAttribute('aria-hidden', 'true')
    node.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:8px;height:8px;z-index:2147483647;pointer-events:none;display:block;contain:strict;'
    node.style.backgroundColor = `rgb(${color.join(',')})`; document.body.appendChild(node)
  }, marker)
  // Repaint only the owned hidden window. capturePage's capturer count may
  // temporarily make the WebContents logically visible for rendering without
  // showing/focusing its BrowserWindow. This is NOT foreground performance.
  const size = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0], size = w.getSize(); w.setSize(size[0] + 1, size[1]); return size })
  await bounded(page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))), 'resize frame')
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), size)
  await bounded(page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))), 'restored frame')
  const dom = await page.evaluate(() => ({ hash: location.hash, width: innerWidth, height: innerHeight, headings: [...document.querySelectorAll('h1,h2')].map(el => el.textContent), dialogs: [...document.querySelectorAll('[role=dialog]')].filter(el => el.getBoundingClientRect().height && getComputedStyle(el).visibility !== 'hidden').map(el => el.getAttribute('aria-label')), devicePixelRatio }))
  const captureFrame = () => bounded(app.evaluate(async ({ BrowserWindow }, ratio) => {
    const window = BrowserWindow.getAllWindows()[0]
    if (window.isVisible() || window.isFocused()) throw Error('Capture requires an owned hidden window')
    window.webContents.invalidate()
    const image = await window.webContents.capturePage(undefined, { stayHidden: false, stayAwake: false })
    if (window.isVisible() || window.isFocused() || image.isEmpty()) throw Error('Capture showed/focused a window or returned no image')
    const bitmap = image.toBitmap(), size = image.getSize(), index = (Math.floor(2 * ratio) * size.width + Math.floor(2 * ratio)) * 4
    if (bitmap.length !== size.width * size.height * 4) throw Error('Unexpected native bitmap layout')
    return { data: image.toPNG().toString('base64'), width: size.width, height: size.height, rgba: [bitmap[index + 2], bitmap[index + 1], bitmap[index], bitmap[index + 3]] }
  }, dom.devicePixelRatio), 'hidden-window capture')
  // One unconditional warm-up, not a best-of retry loop. It may expose the
  // initial empty native surface; only the next frame can be accepted.
  const warmup = await captureFrame()
  await bounded(page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))), 'warm-up frame')
  const capture = await captureFrame(), bytes = Buffer.from(capture.data, 'base64')
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a'); assert.ok(bytes.length > 100)
  assert.ok(Math.abs(bytes.readUInt32BE(16) - dom.width * dom.devicePixelRatio) <= 1)
  assert.ok(Math.abs(bytes.readUInt32BE(20) - dom.height * dom.devicePixelRatio) <= 1)
  await fs.writeFile(target, bytes, { flag: 'wx' })
  validateCurrentFrame(capture, marker, dom)
  assert.equal(await page.locator('.page-container').evaluate(el => el.scrollWidth > el.clientWidth + 1), false)
  const visibleDialog = page.locator('.el-dialog:visible')
  if (await visibleDialog.count()) assert.equal(await visibleDialog.last().evaluate(el => el.scrollWidth > el.clientWidth + 1), false)
  await page.evaluate(() => document.getElementById('__m1CaptureFrame').remove())
  screenshots.push({ path: target, sha256: sha(await read(target)), dom, marker, rgba: capture.rgba, warmup: { rgba: warmup.rgba, sha256: sha(Buffer.from(warmup.data, 'base64')) }, method: 'owned-hidden-window/invalidate/capturePage/one-warmup/current-marker', transientLogicalPageVisibility: true, browserWindowShown: false }); await hidden()
  console.log(JSON.stringify({ phase: 'capture-complete', name }))
}
async function chooseConfirmation(name) {
  const box = page.locator('.el-message-box').filter({ visible: true })
  await box.getByRole('button', { name, exact: true }).click()
  await box.waitFor({ state: 'hidden' })
}
async function navigateWithChoice(target, choice, expected) {
  await page.evaluate(hash => { location.hash = hash }, target)
  await chooseConfirmation(choice)
  await page.waitForURL(url => url.hash === expected)
  assert.equal(await page.evaluate(() => document.getElementById('app').__vue_app__.config.globalProperties.$router.currentRoute.value.fullPath), expected.slice(1))
}
async function copy(relative, destination, expected) {
  assert.ok(relative && !relative.includes('\\') && !relative.includes(':') && !relative.split('/').some(part => !part || part === '..' || part === '.'))
  const bytes = await read(path.join(destination.source, relative)); assert.equal(sha(bytes), expected)
  const target = path.join(destination.target, relative)
  await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes, { flag: 'wx' })
  assert.equal(sha(await read(target)), expected)
}
async function main() {
  assert.equal(process.argv.length, 3, 'Pass the exact implementation report path')
  assert.match(path.relative(artifacts, constructionPath), /^m1-execution-implementation-[A-Za-z0-9]+[\\/]report\.json$/)
  const constructionBytes = await read(constructionPath), construction = JSON.parse(constructionBytes), before = await sources(), ordinary = await tree(path.join(root, 'dist'))
  assert.equal(construction.passed, true); assert.equal(construction.implementationRegressionPassed, true)
  for (const [name, hash] of Object.entries(construction.sourceHashes)) assert.equal(before[name], hash, 'Implementation source changed: ' + name)
  assert.deepEqual(Object.keys(before).filter(name => !Object.hasOwn(construction.sourceHashes, name)), [])
  output = await fs.mkdtemp(path.join(artifacts, 'm1-execution-ui-private-')); privateApp = path.join(output, 'app'); profile = path.join(privateApp, 'ui-artifacts/profile')
  await fs.mkdir(profile, { recursive: true })
  const copied = {}
  for (const [relative, hash] of Object.entries(before).filter(([name]) => name.startsWith('electron/') || name === 'package.json' || name === 'build/icon.png')) { await copy(relative, { source: root, target: privateApp }, hash); copied[relative] = hash }
  const bundle = construction.builds.find(row => row.mode === 'local'); assert.ok(bundle)
  for (const [relative, hash] of Object.entries(bundle.files)) { await copy(relative, { source: bundle.path, target: path.join(privateApp, 'dist') }, hash); copied['dist/' + relative] = hash }
  const originalEntry = await read(path.join(root, 'scripts/electron-test-entry.cjs'))
  await fs.mkdir(path.join(privateApp, 'scripts')); await fs.writeFile(path.join(privateApp, 'scripts/electron-test-entry.cjs'), Buffer.concat([Buffer.from(injection), originalEntry]), { flag: 'wx' })
  let result
  try {
    await launch()
    // Actual form creation, including a committed response loss and exact retry.
    await page.getByRole('button', { name: '添加学习任务', exact: true }).first().click()
    let form = dialog('添加学习任务')
    await form.getByRole('textbox', { name: '任务内容', exact: true }).fill('隔离 UI 执行样本')
    await form.getByRole('spinbutton', { name: '预计分钟数', exact: true }).fill('45')
    await app.evaluate(() => { globalThis.__uiDrop = { channel: 'learning:saveTask' } })
    await form.getByRole('button', { name: '保存任务', exact: true }).click()
    await page.getByText('合成：已保存但回复丢失，请重试原请求。', { exact: true }).first().waitFor()
    assert.equal((await state()).tasks.length, 1)
    await form.getByRole('button', { name: '保存任务', exact: true }).click(); await form.waitFor({ state: 'hidden' })
    assert.equal((await state()).tasks.length, 1); checks.push('actual task form committed-reply-loss retry creates once')
    let row = page.locator('.learning-task').filter({ has: page.getByRole('button', { name: '编辑任务：隔离 UI 执行样本', exact: true }) })
    await row.getByRole('button', { name: '记录执行结果：隔离 UI 执行样本', exact: true }).click()
    form = dialog('记录执行结果')
    assert.equal(await form.getByRole('spinbutton', { name: '累计实际分钟', exact: true }).count(), 0)
    await form.getByRole('combobox', { name: /^执行动作/ }).selectOption('cancel')
    await form.getByRole('combobox', { name: /^累计实际用时/ }).selectOption('value')
    await form.getByRole('spinbutton', { name: '累计实际分钟', exact: true }).fill('0')
    await form.getByLabel('发生时间', { exact: false }).fill('')
    await form.getByRole('textbox', { name: '理由（可选）', exact: true }).fill('<img src=x onerror="window.__uiInjected=1">')
    await shot('cancel-form')
    await form.getByRole('button', { name: '保存执行结果', exact: true }).click(); await form.waitFor({ state: 'hidden' })
    await row.getByText('已取消', { exact: true }).waitFor()
    assert.equal((await state()).feedbackSummary.zeroMinuteTasks, 1); checks.push('cancel form keeps explicit zero, unknown time, and estimate separate')
    const filter = page.getByRole('combobox', { name: '执行状态筛选', exact: true })
    await filter.selectOption('cancelled'); await row.waitFor()
    await filter.selectOption('completed'); await row.waitFor({ state: 'hidden' })
    await page.getByRole('region', { name: '清单执行概览', exact: true }).getByText('0 分钟', { exact: true }).waitFor()
    await filter.selectOption('all'); await row.waitFor()
    checks.push('cancelled filter is separate from completed and explicit zero is displayed')
    await row.getByRole('button', { name: '执行历史：隔离 UI 执行样本', exact: true }).click()
    form = dialog('执行历史')
    await form.getByText('<img src=x onerror="window.__uiInjected=1">', { exact: true }).waitFor()
    assert.equal(await form.locator('img').count(), 0); assert.equal(await page.evaluate(() => window.__uiInjected), undefined)
    await form.getByRole('button', { name: '纠正这条记录', exact: true }).click()
    form = dialog('纠正执行记录')
    assert.equal(await form.getByRole('spinbutton', { name: '累计实际分钟', exact: true }).inputValue(), '0')
    await form.getByRole('combobox', { name: /^累计实际用时/ }).selectOption('unknown')
    await form.getByRole('textbox', { name: '理由（可选）', exact: true }).fill('纠正后的取消说明')
    await form.getByRole('button', { name: '保存纠正', exact: true }).click(); await form.waitFor({ state: 'hidden' })
    assert.equal((await state()).feedbackSummary.unknownMinutesTasks, 1); checks.push('effective history, literal HTML and correction to unknown')
    await row.getByRole('button', { name: '重开任务：隔离 UI 执行样本', exact: true }).click()
    await row.getByText('待进行', { exact: true }).waitFor()
    await row.getByRole('button', { name: '记录执行结果：隔离 UI 执行样本', exact: true }).click()
    form = dialog('记录执行结果')
    await form.getByRole('combobox', { name: /^累计实际用时/ }).selectOption('value')
    await form.getByRole('spinbutton', { name: '累计实际分钟', exact: true }).fill('15')
    await app.evaluate(() => { globalThis.__uiDrop = { channel: 'learning:recordFeedback' } })
    await form.getByRole('button', { name: '保存执行结果', exact: true }).click()
    await form.getByRole('alert').waitFor(); assert.equal((await state()).tasks[0].execution.events.length, 4)
    await form.getByRole('button', { name: '保存执行结果', exact: true }).click(); await form.waitFor({ state: 'hidden' })
    assert.equal((await state()).tasks[0].execution.events.length, 4); checks.push('reopen and actual feedback committed-reply-loss retry records once')
    await row.getByRole('button', { name: '记录执行结果：隔离 UI 执行样本', exact: true }).click()
    form = dialog('记录执行结果'); await form.getByRole('spinbutton', { name: '累计实际分钟', exact: true }).fill('12')
    await page.evaluate(async () => { const s = (await window.electronAPI.learning.getState()).data, task = s.tasks[0]; const r = await window.electronAPI.learning.saveTask({ id: task.id, title: task.title, minutes: task.minutes, date: task.date, deadline: task.deadline, startTime: task.startTime, priority: 1, changedFields: ['priority'], expectedTaskRevision: task.taskRevision, operationId: 'synthetic-other-page' }); if (!r.ok) throw Error(r.error) })
    await form.getByRole('button', { name: '保存执行结果', exact: true }).click()
    await form.getByRole('alert').waitFor(); assert.equal(await form.getByRole('spinbutton', { name: '累计实际分钟', exact: true }).inputValue(), '12')
    assert.equal((await state()).feedbackSummary.knownMinutes, 15)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 820))
    await shot('conflict-narrow')
    await form.getByRole('button', { name: '取消编辑', exact: true }).click(); await chooseConfirmation('继续编辑')
    await form.getByRole('button', { name: '取消编辑', exact: true }).click(); await chooseConfirmation('放弃修改'); await form.waitFor({ state: 'hidden' })
    checks.push('stale CAS cannot overwrite, failed draft retained and close confirmation works')
    await row.getByRole('button', { name: '记录执行结果：隔离 UI 执行样本', exact: true }).click()
    form = dialog('记录执行结果'); await form.getByRole('spinbutton', { name: '累计实际分钟', exact: true }).fill('25')
    // A modal intentionally blocks sidebar pointer input. Exercise the history/hash
    // navigation channel instead, then wait for the router's asynchronous rollback.
    await page.evaluate(() => { location.hash = '#/todo' })
    await chooseConfirmation('继续编辑'); await form.waitFor()
    try { await page.waitForURL(url => url.hash === '#/learning-list') }
    finally {
      routeSnapshots.push(await page.evaluate(() => ({ url: location.href, history: history.state, length: history.length, route: document.getElementById('app')?.__vue_app__?.config.globalProperties.$router.currentRoute.value.fullPath, trace: window.__uiRouteTrace })))
      routeSnapshots.push({ preventedUnloads: await app.evaluate(() => globalThis.__uiPreventedUnloads) })
    }
    assert.equal(await form.getByRole('spinbutton', { name: '累计实际分钟', exact: true }).inputValue(), '25')
    await form.getByRole('button', { name: '取消编辑', exact: true }).click(); await chooseConfirmation('放弃修改')
    await page.getByRole('link', { name: '待办事项', exact: true }).click()
    await page.getByRole('button', { name: '新建待办', exact: true }).click()
    form = dialog('新建待办'); await form.getByRole('textbox', { name: /待办内容/ }).fill('隔离 UI 独立待办')
    await app.evaluate(() => { globalThis.__uiDrop = { channel: 'personal:request', url: '/todo', method: 'POST' } })
    await form.getByRole('button', { name: '保存待办', exact: true }).click(); await form.getByRole('alert').waitFor()
    await page.evaluate(() => { location.hash = '#/learning-list' })
    await chooseConfirmation('继续编辑')
    await page.waitForURL(url => url.hash === '#/todo')
    assert.equal(await form.getByRole('textbox', { name: /待办内容/ }).inputValue(), '隔离 UI 独立待办')
    await form.getByRole('button', { name: '保存待办', exact: true }).click(); await form.waitFor({ state: 'hidden' })
    assert.equal((await page.evaluate(async () => (await window.electronAPI.local.request({ method: 'GET', url: '/todo/list' })).data)).total, 1)
    checks.push('feedback route guard and actual todo reply-loss retry')
    await page.getByRole('button', { name: '完成：隔离 UI 独立待办', exact: true }).click()
    await page.getByRole('button', { name: '标为未完成：隔离 UI 独立待办', exact: true }).waitFor()
    assert.equal((await state()).feedbackSummary.completed, 1)
    await page.getByRole('link', { name: '学习清单', exact: true }).click(); await shot('overview-narrow')
    await row.getByRole('button', { name: '恢复任务：隔离 UI 执行样本', exact: true }).click()
    await row.getByText('待进行', { exact: true }).waitFor()
    await row.getByRole('button', { name: '记录执行结果：隔离 UI 执行样本', exact: true }).click()
    form = dialog('记录执行结果')
    await form.getByRole('combobox', { name: /^执行动作/ }).selectOption('postpone')
    const plannedDate = new Date(Date.now() + 48 * 3600000).toISOString().slice(0, 10)
    await form.getByLabel('改期日期', { exact: true }).fill(plannedDate)
    const beforeSubmit = (await state()).tasks[0].execution.events.length
    await form.locator('form').evaluate(el => { el.requestSubmit(); el.requestSubmit() })
    await form.waitFor({ state: 'hidden' })
    const postponed = await state()
    assert.equal(postponed.tasks[0].date, plannedDate)
    assert.equal(postponed.tasks[0].execution.events.length, beforeSubmit + 1)
    assert.equal(postponed.feedbackSummary.effectivePostponements, 1)
    assert.equal(postponed.feedbackSummary.knownMinutes, 15)
    const todoAfter = await page.evaluate(async () => (await window.electronAPI.local.request({ method: 'GET', url: '/todo/list' })).data)
    assert.equal(todoAfter.records[0].status, 1)
    checks.push('postpone double submit records once without overwriting actual minutes or independent todo')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1360, 1020))
    await shot('overview-wide')
    const beforeRestart = await state(); await close(); await launch()
    row = page.locator('.learning-task').filter({ has: page.getByRole('button', { name: '编辑任务：隔离 UI 执行样本', exact: true }) })
    assert.deepEqual((await state()).tasks[0].execution, beforeRestart.tasks[0].execution)
    assert.equal((await state()).feedbackSummary.knownMinutes, 15); checks.push('hidden restart keeps actual UI feedback and summary')
    await row.getByRole('button', { name: '编辑任务：隔离 UI 执行样本', exact: true }).click()
    form = dialog('编辑学习任务')
    await form.getByRole('textbox', { name: '任务内容', exact: true }).fill('不会保存的任务草稿')
    await navigateWithChoice('#/todo', '继续编辑', '#/learning-list')
    assert.equal(await form.getByRole('textbox', { name: '任务内容', exact: true }).inputValue(), '不会保存的任务草稿')
    await navigateWithChoice('#/todo', '放弃修改', '#/todo')
    assert.equal((await state()).tasks[0].title, '隔离 UI 执行样本')
    checks.push('task editor hash guard retains or explicitly discards without saving')
    await page.getByRole('link', { name: '设置', exact: true }).click()
    const nickname = page.getByRole('textbox', { name: '怎么称呼你', exact: true })
    await nickname.fill('不会保存的昵称草稿')
    await navigateWithChoice('#/todo', '继续编辑', '#/settings')
    assert.equal(await nickname.inputValue(), '不会保存的昵称草稿')
    await navigateWithChoice('#/todo', '放弃修改', '#/todo')
    await page.getByRole('link', { name: '设置', exact: true }).click()
    assert.notEqual(await nickname.inputValue(), '不会保存的昵称草稿')
    const model = page.getByRole('textbox', { name: '模型名称', exact: true })
    await model.fill('synthetic-unsaved-model')
    await navigateWithChoice('#/learning-list', '继续编辑', '#/settings')
    assert.equal(await model.inputValue(), 'synthetic-unsaved-model')
    await navigateWithChoice('#/learning-list', '放弃修改', '#/learning-list')
    assert.notEqual((await state()).config.model, 'synthetic-unsaved-model')
    checks.push('nickname and AI settings hash guards both settle keep/discard without persistence or API')
    await page.evaluate(() => { location.hash = '#/diary/2026-10-19' })
    const diaryTitle = page.getByRole('textbox', { name: '日记标题', exact: true })
    await diaryTitle.fill('不会保存的日记草稿')
    await navigateWithChoice('#/todo', '继续编辑', '#/diary/2026-10-19')
    assert.equal(await diaryTitle.inputValue(), '不会保存的日记草稿')
    await navigateWithChoice('#/todo', '放弃修改并离开', '#/todo')
    const diaries = await page.evaluate(async () => (await window.electronAPI.local.request({ method: 'GET', url: '/diary/list' })).data)
    assert.equal(diaries.total, 0)
    checks.push('diary hash guard preserves draft on cancel and explicit discard never writes')
    const runtime = await hidden(); assert.deepEqual(errors, []); assert.deepEqual(remote, [])
    assert.deepEqual(await sources(), before); assert.deepEqual(await tree(path.join(root, 'dist')), ordinary)
    result = { protocol: 'm1-execution-ui-private/1', testedAt: new Date().toISOString(), passed: true, focusedUiCasesPassed: true, cPassed: false, m1_2Passed: false, m1Passed: false, scope: 'Actual hidden source Electron DOM forms/IPC on private production-byte copy; synthetic response faults, no native confirmation/tray or real EXE/ASAR acceptance', checks, runtime, screenshots, errors, routeSnapshots, rendererHttpRequests: remote, profile, privateApp, construction: { path: constructionPath, sha256: sha(constructionBytes) }, copied, sourceHashes: before, sourceInventoryEqualBeforeAndAfter: true, ordinaryDistUnchanged: true, testEntry: { originalSha256: sha(originalEntry), injectionSha256: sha(Buffer.from(injection)) }, visibleStarts: 0 }
  } catch (error) {
    if (page && owned) await fs.writeFile(path.join(output, 'failure-dom.txt'), await page.locator('body').innerText({ timeout: 2000 }).catch(() => 'DOM unavailable'), { flag: 'wx' }).catch(() => {})
    if (page && owned) await fs.writeFile(path.join(output, 'failure-aria.txt'), await page.locator('body').ariaSnapshot({ timeout: 2000 }).catch(() => 'ARIA unavailable'), { flag: 'wx' }).catch(() => {})
    result = { protocol: 'm1-execution-ui-private/1', testedAt: new Date().toISOString(), passed: false, cPassed: false, m1_2Passed: false, m1Passed: false, error: error.stack, checks, screenshots, errors, routeSnapshots, profile, privateApp, copied, sourceHashes: before }
  }
  finally { await close() }
  const reportPath = path.join(output, 'report.json'); await fs.writeFile(reportPath, JSON.stringify(result, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ reportPath, passed: result.passed, checks: checks.length, m1_2Passed: false })); if (!result.passed) process.exitCode = 1
}
main().catch(async error => { console.error(error.stack); await close(); process.exitCode = 1 })
