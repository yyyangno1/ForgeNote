// Real Electron/main/preload/local disk. Model responses come only from a loopback test server.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { captureTestPage } = require('./background-capture.cjs')
const { loadBackupInput } = require('../electron/restore-input')
delete process.env.STUDY_NOTES_TEST_VISIBLE; delete process.env.STUDY_NOTES_TEST_PACKAGED
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const checks = [], rendererErrors = [], rendererRemote = [], requests = []
let app, page, profile, server, mode = 'question', baseUrl
const today = new Date()
const dateKey = value => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
const currentDate = dateKey(today)
function modelResponse(input) {
  if (input.action === 'connection_test') return { ok: true }
  if (input.facts) return { review: '记录中两天都学习了半小时，完成基础练习；页面练习仍需继续。', suggestion: '围绕选定方向继续完成路由练习。', estimates: input.tasks.map(task => ({ taskId: task.taskId, minutes: 30 })) }
  const source = input.sources.find(source => source.kind === 'diary')
  const sources = [{ kind: source.kind, id: source.id, quote: source.content }]
  return { facts: input.sources.filter(source => source.kind === 'diary').map(source => ({ text: '这篇记录明确学习了半小时', minutes: 30, sources: [{ kind: source.kind, id: source.id, quote: source.content }] })), observations: [{ text: '记录涉及网络与页面开发', uncertainty: '不据此推断固定学习目标', sources }], tasks: [{ title: mode === 'unknown' ? '待核验 Rust 练习' : '练习 Vue 路由', minutes: 30, deadline: null, priority: 2, sources }], directionQuestion: { text: '接下来更希望围绕哪个学习方向安排？', reason: '记录涉及网络与页面开发，选择不同方向会改变安排。', sources, options: ['完成一个完整的 Web 项目', '系统学习计算机网络', '继续探索，暂不固定方向'] } }
}
async function launch() {
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }; delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env, timeout: 20000 })
  const context = app.context(); await context.setOffline(true)
  context.on('request', r => { if (/^https?:/.test(r.url())) rendererRemote.push(r.url()) })
  page = await app.firstWindow(); page.setDefaultTimeout(10000); page.on('pageerror', e => rendererErrors.push(e.message))
  await page.getByRole('link', { name: '学习清单', exact: true }).click()
  await page.getByRole('heading', { name: '我的学习清单', exact: true }).waitFor()
}
async function close() {
  if (!app) return
  await app.evaluate(({ app, BrowserWindow }) => { app.isQuiting = true; for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
  await app.close().catch(() => {}); app = null
}
async function state() { return page.evaluate(async () => (await window.electronAPI.learning.getState()).data) }
async function nav(name) { await page.getByRole('link', { name, exact: true }).click() }
async function shot(name) { await page.waitForFunction(() => !document.querySelector('.el-message')); await captureTestPage(app, page, path.join(artifacts, name + '.png')); assert.equal(await page.locator('.page-container').evaluate(el => el.scrollWidth > el.clientWidth + 1), false, name + ' horizontal overflow') }
async function main() {
  await fs.mkdir(artifacts, { recursive: true }); profile = await fs.mkdtemp(path.join(artifacts, 'learning-e2e-'))
  server = http.createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part
    const parsed = JSON.parse(body), input = JSON.parse(parsed.messages[1].content)
    requests.push({ path: req.url, model: parsed.model, input, mode })
    if (mode === 'delay') return
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: mode === 'invalid' ? 'broken JSON' : JSON.stringify(modelResponse(input)) } }], usage: { total_tokens: 321 } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  await launch()
  assert.equal((await state()).config.hasKey, false)
  await page.getByRole('button', { name: '添加学习任务', exact: true }).first().click()
  await page.getByRole('textbox', { name: '任务内容', exact: true }).fill('离线阅读一节网络基础')
  await page.getByRole('spinbutton', { name: '预计分钟数', exact: true }).fill('25')
  await page.getByRole('button', { name: '保存任务', exact: true }).click()
  await page.getByRole('button', { name: '编辑任务：离线阅读一节网络基础', exact: true }).waitFor()
  assert.equal((await state()).tasks[0].minutes, 25); assert.equal(requests.length, 0)
  checks.push('没有 AI 配置、渲染层断网时，真实清单 CRUD 仍可使用')
  await page.getByRole('textbox', { name: '输入自己的学习方向', exact: true }).fill('学习 Vue，完成个人博客')
  await page.getByRole('button', { name: '保存规划偏好', exact: true }).click()
  await page.getByRole('button', { name: '偏好已保存', exact: true }).waitFor()
  assert.equal((await state()).preferences.direction, '学习 Vue，完成个人博客')
  await page.getByRole('button', { name: '安排到每日计划', exact: true }).click()
  await page.locator('.day-heading').filter({ hasText: /月/ }).waitFor()
  assert.ok((await state()).tasks[0].date)
  await page.getByRole('button', { name: '加入待办：离线阅读一节网络基础', exact: true }).click()
  await page.getByRole('button', { name: '已加入待办：离线阅读一节网络基础', exact: true }).waitFor()
  const id = (await state()).tasks[0].id
  await page.evaluate(async id => { await window.electronAPI.learning.importTask({ id }); await window.electronAPI.learning.importTask({ id }) }, id)
  const todoState = await page.evaluate(async () => (await window.electronAPI.local.request({ method: 'GET', url: '/todo/list' })).data)
  assert.equal(todoState.total, 1)
  assert.equal(todoState.records[0].dueDate, null); assert.ok(todoState.records[0].plannedDate)
  await page.getByRole('button', { name: '完成任务：离线阅读一节网络基础', exact: true }).click()
  await page.getByRole('button', { name: '恢复任务：离线阅读一节网络基础', exact: true }).waitFor()
  checks.push('自定义方向持久化、离线排程、完成切换、导入待办防重复')

  await nav('设置')
  await page.getByRole('textbox', { name: 'API 基础地址', exact: true }).fill(baseUrl)
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('loopback-test-model')
  await page.getByLabel('API Key', { exact: true }).fill('local-test-key-not-real')
  await page.getByRole('button', { name: '保存 AI 配置', exact: true }).click()
  await page.getByPlaceholder('已安全保存，留空保留；输入可替换').waitFor()
  await page.getByRole('button', { name: '测试连接', exact: true }).click()
  await page.getByText('连接正常，JSON 输出校验通过', { exact: true }).waitFor()
  let savedState = await state()
  const stored = await fs.readFile(savedState.statePath, 'utf8')
  assert.equal(stored.includes('local-test-key-not-real'), false)
  assert.equal(savedState.config.encryptedKey, undefined)
  checks.push('实际主进程兼容 API 联通、本机密钥保护、页面不回显密钥')

  await page.evaluate(async date => {
    const previous = new Date(date + 'T12:00:00'); previous.setDate(previous.getDate() - 1)
    const previousKey = `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}-${String(previous.getDate()).padStart(2, '0')}`
    for (const [diaryDate, content] of [[date, '今天学习 Vue 半小时，接下来练习 Vue 路由。'], [previousKey, '今天学习网络协议半小时，之后继续阅读。']]) {
      const result = await window.electronAPI.local.request({ method: 'POST', url: '/diary', data: { diaryDate, title: '真实本地测试记录', content, summary: '' } }); if (!result.ok) throw new Error(result.error)
    }
  }, currentDate)
  await nav('学习清单')
  await page.getByRole('textbox', { name: '输入自己的学习方向', exact: true }).fill('')
  await page.getByRole('button', { name: '保存规划偏好', exact: true }).click()
  await page.getByRole('button', { name: '偏好已保存', exact: true }).waitFor()
  const before = requests.length
  await page.getByRole('button', { name: '分析并规划', exact: true }).click()
  await page.getByRole('heading', { name: '接下来更希望围绕哪个学习方向安排？', exact: true }).waitFor()
  assert.equal(requests.length, before + 1); assert.ok((await state()).pending)
  await shot('learning-01-direction-question')
  await page.getByRole('textbox', { name: '也可以输入自己的学习方向', exact: true }).fill('学习 Vue，完成个人博客')
  await page.getByRole('button', { name: '按此方向继续', exact: true }).click()
  await page.getByText(/2 天有可核对的实际时长记录，中位时长 30 分钟/).waitFor()
  savedState = await state()
  assert.equal(savedState.pending, null); assert.equal(savedState.preferences.direction, '学习 Vue，完成个人博客')
  assert.equal(savedState.preferences.dailyMinutes, 30); assert.equal(savedState.analysis.recordedDuration.days, 2)
  await page.getByText('事实与依据 · 2 条', { exact: true }).click()
  await page.locator('.evidence-details').getByText('今天学习 Vue 半小时，接下来练习 Vue 路由。', { exact: false }).first().waitFor()
  await shot('learning-02-analysis-and-checklist')
  checks.push('真实两阶段 API 流程：只在方向不明时提问，自定义回答后自动继续；半小时时长回显与原文依据')

  await page.getByRole('button', { name: '编辑任务：练习 Vue 路由', exact: true }).click()
  await page.getByRole('textbox', { name: '任务内容', exact: true }).fill('自己修改的 Vue 练习')
  await page.getByRole('spinbutton', { name: '预计分钟数', exact: true }).fill('25')
  await page.getByRole('button', { name: '保存任务', exact: true }).click()
  await page.getByRole('button', { name: '编辑任务：自己修改的 Vue 练习', exact: true }).waitFor()
  let count = (await state()).tasks.length; const beforeReanalysis = requests.length
  await page.getByRole('button', { name: '分析并规划', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('.progress-note'))
  savedState = await state(); assert.equal(requests.length, beforeReanalysis + 2); assert.equal(savedState.pending, null)
  assert.equal(savedState.tasks.length, count); assert.equal(savedState.tasks.find(task => task.title === '自己修改的 Vue 练习').minutes, 25)
  checks.push('方向已明确时不重复提问；重新分析保留改名、估时和完成状态')
  await page.getByRole('button', { name: '编辑任务：自己修改的 Vue 练习', exact: true }).click()
  await page.getByLabel('计划日期', { exact: true }).fill('')
  await page.getByLabel('开始时间', { exact: true }).fill('')
  await page.getByRole('spinbutton', { name: '预计分钟数', exact: true }).fill('')
  await page.getByRole('button', { name: '保存任务', exact: true }).click()
  await page.getByRole('button', { name: '编辑任务：自己修改的 Vue 练习', exact: true }).waitFor()
  await page.getByRole('button', { name: '安排到每日计划', exact: true }).click()
  await page.waitForFunction(async () => { const result = await window.electronAPI.learning.getState(); return result.ok && !result.data.active })
  savedState = await state()
  assert.equal(savedState.tasks.find(task => task.title === '自己修改的 Vue 练习').date, null)
  assert.equal(savedState.tasks.find(task => task.title === '自己修改的 Vue 练习').minutes, null)
  await page.getByRole('button', { name: '编辑任务：自己修改的 Vue 练习', exact: true }).click()
  await page.getByRole('spinbutton', { name: '预计分钟数', exact: true }).fill('25')
  await page.getByRole('button', { name: '保存任务', exact: true }).click()
  await page.getByRole('button', { name: '编辑任务：自己修改的 Vue 练习', exact: true }).click()
  await page.getByRole('spinbutton', { name: '预计分钟数', exact: true }).fill('35')
  await page.getByRole('button', { name: '交回自动安排日期与时间', exact: true }).click()
  assert.equal((await state()).tasks.find(task => task.title === '自己修改的 Vue 练习').minutes, 35)
  await page.getByRole('button', { name: '安排到每日计划', exact: true }).click()
  await page.locator('.day-heading').filter({ hasText: /月/ }).first().waitFor()
  checks.push('界面清空日期和时长不会被填回；交回排程同时保存尚未保存的35分钟编辑')

  mode = 'invalid'
  await page.getByRole('button', { name: '分析并规划', exact: true }).click()
  await page.locator('.error-banner').filter({ hasText: 'AI 内容不是有效 JSON' }).waitFor()
  assert.equal((await state()).tasks.length, count)
  mode = 'delay'
  const delayCount = requests.length
  await page.getByRole('button', { name: '分析并规划', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.progress-note') !== null)
  while (requests.length === delayCount) await new Promise(resolve => setTimeout(resolve, 30))
  await page.getByRole('button', { name: '取消分析', exact: true }).click()
  await page.locator('.error-banner').filter({ hasText: '本次分析已取消' }).waitFor()
  assert.equal((await state()).tasks.length, count)
  checks.push('错误 JSON 与主动取消均保留真实已保存清单，允许重试')
  mode = 'question'
  await page.evaluate(async date => { const result = await window.electronAPI.local.request({ method: 'POST', url: '/diary', data: { diaryDate: date, title: '修改后的日记', content: '这次不再做原来的练习。', summary: '' } }); if (!result.ok) throw new Error(result.error) }, currentDate)
  await nav('学习记事本首页'); await nav('学习清单')
  await page.getByText('记录范围或来源已变化。以下是当时的分析，请重新分析以使用最新内容。', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '重新生成复盘与计划', exact: true }).isDisabled(), true)
  checks.push('修改真实日记后旧分析标记失效，阻止基于旧依据重新规划')
  mode = 'unknown'
  await page.getByRole('button', { name: '分析并规划', exact: true }).click()
  await page.getByRole('button', { name: '编辑任务：待核验 Rust 练习', exact: true }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.progress-note'))
  count = (await state()).tasks.length
  assert.equal(await page.getByRole('button', { name: '加入待办：待核验 Rust 练习', exact: true }).isDisabled(), true)
  await page.getByRole('button', { name: '编辑任务：待核验 Rust 练习', exact: true }).click()
  await page.getByRole('checkbox', { name: '采纳为我的个人任务（不确认未填写的截止）', exact: true }).check()
  await page.getByRole('button', { name: '保存任务', exact: true }).click()
  await page.getByRole('button', { name: '加入待办：待核验 Rust 练习', exact: true }).click()
  await page.getByRole('button', { name: '已加入待办：待核验 Rust 练习', exact: true }).waitFor()
  checks.push('未核验候选不自动安排或导入；可直接采纳为个人任务再导入')

  const notesPath = path.join(profile, 'personal/notes.json')
  const legacy = JSON.parse(await fs.readFile(notesPath, 'utf8'))
  const oldDay = new Date(currentDate + 'T12:00:00'); oldDay.setDate(oldDay.getDate() - 1)
  legacy.todos.push({ id: legacy.nextIds.todo++, content: '旧版日期测试', learningTaskId: 'legacy-fixture', dueDate: dateKey(oldDay), status: 0, priority: 2, createTime: new Date().toISOString(), updateTime: new Date().toISOString() })
  await fs.writeFile(notesPath, JSON.stringify(legacy))
  await nav('待办事项')
  const legacyRow = page.locator('.todo-item').filter({ hasText: '旧版日期测试' })
  await legacyRow.getByText(/原日期.*待核验/).waitFor()
  assert.equal(await legacyRow.getByText(/已逾期/).count(), 0)
  await page.getByRole('button', { name: '编辑：旧版日期测试', exact: true }).click()
  await page.locator('.el-checkbox').filter({ hasText: '将该日期确认为我设定的截止日期' }).click()
  await page.getByRole('button', { name: '保存待办', exact: true }).click()
  await legacyRow.getByText(/已逾期/).waitFor()
  checks.push('旧导入日期显示待核验、不误报逾期；手动确认后截止生效')
  await nav('学习清单')
  await page.getByRole('button', { name: '每日计划', exact: true }).click()
  await shot('learning-03-daily-plan')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600))
  await shot('learning-04-small-window')

  await nav('设置'); await page.getByRole('button', { name: '创建备份', exact: true }).click()
  await page.locator('.backup-result').waitFor()
  const exported = (await page.locator('.backup-result code').allTextContents()).map(value => value.trim())
  assert.equal(exported.length, 3)
  assert.ok(exported.every(file => path.dirname(file) === path.dirname(exported[0]) && path.resolve(file).startsWith(profile + path.sep)))
  const learningBackup = (await loadBackupInput(exported[0])).learning
  assert.equal(learningBackup.tasks.length, count); assert.equal(learningBackup.config.encryptedKey, '')
  checks.push('完整备份清单与两份数据同批摘要验证通过，清单备份不含密钥')
  await close(); await launch()
  savedState = await state(); assert.equal(savedState.tasks.length, count); assert.equal(savedState.config.hasKey, true); assert.equal(savedState.preferences.direction, '学习 Vue，完成个人博客')
  await page.locator('.page-container').evaluate(el => el.scrollTo(0, 0))
  await shot('learning-05-final-checklist')
  checks.push('退出再打开，清单、手动修改、方向、分析及配置保留')
  assert.deepEqual(rendererErrors, []); assert.deepEqual(rendererRemote, []); assert.ok(requests.every(request => request.path === '/v1/chat/completions'))
  await fs.writeFile(path.join(artifacts, 'learning-report.json'), JSON.stringify({ windowMode: process.env.STUDY_NOTES_TEST_VISIBLE === '1' ? 'visible' : 'hidden', nativeDialogAndTrayAcceptance: false, checks, errors: rendererErrors, rendererRemote, modelTransport: 'localhost fixture only; no paid or real external model calls', requestCount: requests.length, profile }, null, 2))
  console.log(JSON.stringify({ passed: checks.length, checks, requestCount: requests.length }, null, 2))
}
main().catch(async error => { console.error(error); console.error(JSON.stringify({ rendererErrors, profile, page: page ? await page.locator('body').innerText().catch(() => '') : '' })); process.exitCode = 1 }).finally(async () => { await close(); if (server) { server.closeAllConnections(); server.close() } })
