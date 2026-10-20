// Exercises real Electron IPC and disk persistence with a fresh profile, without a backend.
const { _electron: electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { captureTestPage } = require('./background-capture.cjs')
const { loadBackupInput } = require('../electron/restore-input')
delete process.env.STUDY_NOTES_TEST_VISIBLE; delete process.env.STUDY_NOTES_TEST_PACKAGED
const root = path.resolve(__dirname, '..')
const artifacts = path.join(root, 'ui-artifacts')
let app, profile, page, dataPath
const checks = [], errors = [], apiCalls = [], remoteCalls = []
function dateKey(value = new Date()) { return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}` }
const today = dateKey()
const readData = async () => JSON.parse(await fs.readFile(dataPath, 'utf8'))
const visible = locator => locator.waitFor({ state: 'visible' })
async function launch() {
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env, timeout: 20000 })
  const context = app.context()
  await context.setOffline(true)
  context.on('request', request => {
    if (/^https?:/.test(request.url())) remoteCalls.push(request.url())
    if (/\/api\//.test(request.url())) apiCalls.push(request.url())
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForLoadState('domcontentloaded')
  await visible(page.getByRole('heading', { name: '今天，也有新的收获。' }))
  await visible(page.getByRole('button', { name: /完成今日打卡|今日已打卡/ }))
  dataPath = (await page.evaluate(() => window.electronAPI.local.info())).data.dataPath
}
async function close() {
  if (!app) return
  await app.evaluate(({ app }) => { app.isQuiting = true; app.quit() }).catch(() => {})
  await app.close().catch(() => {})
  app = null
}
async function screenshot(name) {
  await page.waitForFunction(() => !document.querySelector('.el-message'))
  await captureTestPage(app, page, path.join(artifacts, `${name}.png`))
  const overflow = await page.evaluate(() => [...document.querySelectorAll('.page-container')].some(el => el.scrollWidth > el.clientWidth + 1))
  assert.equal(overflow, false, `Unexpected horizontal overflow: ${name}`)
}
async function nav(name) { await page.getByRole('link', { name, exact: true }).click() }
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  profile = await fs.mkdtemp(path.join(artifacts, 'local-e2e-profile-'))
  await launch()
  assert.equal(await page.getByRole('button', { name: '退出登录', exact: true }).count(), 0)
  assert.equal(await page.getByRole('heading', { name: '欢迎回来' }).count(), 0)
  assert.equal(await page.evaluate(() => localStorage.getItem('token')), null)
  await screenshot('local-01-first-open')
  checks.push('断网时首次打开直接进入首页，无登录和后端请求')

  await page.getByRole('link', { name: '写今日日记', exact: true }).click()
  await visible(page.locator('.cm-content'))
  await page.getByRole('textbox', { name: '日记标题' }).fill('本地生活，从今天开始')
  await page.locator('.cm-content').fill('## 今天的学习\n\n**把收获记下来。**\n\n- 整理思路\n- 完成一个小练习\n\n```js\nconst progress = 1;\n```')
  await page.locator('#diary-summary').fill('每天一点积累，明天继续。')
  await page.keyboard.press('Control+s')
  await visible(page.locator('.save-status').getByText('已保存', { exact: true }))
  assert.equal((await readData()).diaries[0].title, '本地生活，从今天开始')
  await page.locator('.md-editor-toolbar-item[title="预览"]').click()
  await visible(page.locator('.md-editor-preview-wrapper strong').getByText('把收获记下来。', { exact: true }))
  assert.ok((await readData()).diaries[0].content.includes('const progress = 1'))
  await page.locator('.md-editor-toolbar-item[title="预览"]').click()
  await screenshot('local-02-diary')
  await page.getByRole('textbox', { name: '日记标题' }).fill('同一天更新后的日记')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await visible(page.locator('.save-status').getByText('已保存', { exact: true }))
  assert.equal((await readData()).diaries.length, 1)
  checks.push('Markdown 离线编辑/预览/快捷保存，真实文件落盘，同日更新不重复')

  await page.getByRole('textbox', { name: '日记标题' }).fill('还在修改的草稿')
  await nav('日历')
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  assert.equal(await page.getByRole('textbox', { name: '日记标题' }).inputValue(), '还在修改的草稿')
  await nav('日历')
  await page.getByRole('button', { name: '放弃修改并离开', exact: true }).click()
  await visible(page.getByRole('button', { name: '打开日记', exact: true }))
  checks.push('未保存离开提醒：取消保留内容，放弃后才切换')

  await nav('学习记事本首页')
  await page.getByRole('button', { name: '完成今日打卡', exact: true }).click()
  await visible(page.getByRole('button', { name: '今日已打卡', exact: true }))
  assert.deepEqual((await readData()).checkins, [today])
  await nav('日历')
  await visible(page.locator('.day-cell.is-today .checkin-mark'))
  assert.equal(await page.locator('.day-cell.is-today .diary-mark').count(), 1)
  await screenshot('local-03-calendar')
  checks.push('打卡落盘、日历同步显示两种标记')

  await nav('待办事项')
  await page.getByRole('button', { name: '新建待办', exact: true }).click()
  await page.getByPlaceholder('接下来，想完成什么？').fill('读完今天这一小节')
  // Date input accepts a real date through the standard Element Plus picker.
  await page.getByPlaceholder('不设置截止日期').fill(today)
  await page.getByPlaceholder('不设置截止日期').press('Enter')
  await page.getByRole('button', { name: '保存待办', exact: true }).click()
  await visible(page.getByText('读完今天这一小节', { exact: true }))
  assert.equal((await readData()).todos[0].dueDate, today)
  await page.getByRole('button', { name: '完成：读完今天这一小节', exact: true }).click()
  await visible(page.getByRole('button', { name: '标为未完成：读完今天这一小节', exact: true }))
  await page.getByRole('button', { name: '编辑：读完今天这一小节', exact: true }).click()
  const deadlineInput = page.getByPlaceholder('不设置截止日期')
  await deadlineInput.hover()
  await page.locator('.el-date-editor').filter({ has: deadlineInput }).locator('.clear-icon').click()
  await page.getByRole('button', { name: '保存待办', exact: true }).click()
  await visible(page.getByText('无截止日期', { exact: true }))
  assert.equal((await readData()).todos[0].dueDate, null)
  await screenshot('local-04-todo')
  checks.push('待办创建、完成、编辑和清空日期真正写入本机文件')

  await nav('设置')
  await visible(page.getByText('打开即用，无需账号。用一页日记、一份清单，收好自己的积累。'))
  await page.getByLabel('怎么称呼你').fill('我的小空间')
  await page.getByRole('button', { name: '保存昵称', exact: true }).click()
  await visible(page.locator('.profile-text strong').getByText('我的小空间', { exact: true }))
  await page.getByRole('button', { name: '创建备份', exact: true }).click()
  await visible(page.locator('.backup-result'))
  const exported = (await page.locator('.backup-result code').allTextContents()).map(value => value.trim())
  assert.equal(exported.length, 3)
  assert.ok(exported.every(file => path.dirname(file) === path.dirname(exported[0]) && path.resolve(file).startsWith(profile + path.sep)))
  const backup = await loadBackupInput(exported[0])
  assert.equal(backup.notes.diaries.length, 1); assert.equal(backup.notes.todos.length, 1); assert.equal(backup.notes.settings.nickname, '我的小空间')
  assert.equal(backup.learning.config.encryptedKey, '')
  await screenshot('local-05-settings')
  checks.push('昵称本地保存、完整备份可读且包含全部记录')

  await close()
  await launch()
  await visible(page.locator('.profile-text strong').getByText('我的小空间', { exact: true }))
  assert.equal(await page.getByRole('button', { name: '今日已打卡', exact: true }).isDisabled(), true)
  await nav('我的日记')
  await page.getByText('同一天更新后的日记', { exact: true }).click()
  await visible(page.locator('.cm-content'))
  assert.ok((await page.locator('.cm-content').textContent()).includes('const progress = 1'))
  assert.equal(await page.locator('#diary-summary').inputValue(), '每天一点积累，明天继续。')
  checks.push('完全退出再启动：日记正文/复盘、打卡、待办和昵称均保留')

  // Simulate an actual filesystem failure: a directory occupies the data file path.
  const preserved = `${dataPath}.test-preserved`
  await fs.rename(dataPath, preserved)
  await fs.mkdir(dataPath)
  try {
    await page.getByRole('textbox', { name: '日记标题' }).fill('磁盘出错时仍保留的草稿')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await visible(page.getByText('保存未成功，你的内容仍保留在当前页面，请稍后重试。'))
    assert.equal(await page.getByRole('textbox', { name: '日记标题' }).inputValue(), '磁盘出错时仍保留的草稿')
    assert.equal(JSON.parse(await fs.readFile(preserved, 'utf8')).diaries[0].title, '同一天更新后的日记')
  } finally {
    await fs.rmdir(dataPath) // Only the empty directory created above in this test profile.
    await fs.rename(preserved, dataPath)
  }
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await visible(page.locator('.save-status').getByText('已保存', { exact: true }))
  checks.push('真实读写失败时保留草稿和磁盘原文，恢复后可以重试保存')

  await page.getByRole('textbox', { name: '日记标题' }).fill('切换日期前的草稿')
  await page.locator('.diary-date-picker input').click()
  const currentDay = new Date().getDate()
  const targetDay = currentDay === 1 ? 2 : 1
  await page.locator('.el-picker-panel:visible .el-date-table td.available:not(.prev-month):not(.next-month)').filter({ hasText: new RegExp(`^${targetDay}$`) }).click()
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  assert.ok(page.url().endsWith(`/diary/${today}`))
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await visible(page.locator('.save-status').getByText('已保存', { exact: true }))
  checks.push('切换日期取消后恢复原日期并保留草稿')

  await nav('待办事项')
  await page.getByRole('button', { name: '删除：读完今天这一小节', exact: true }).click()
  await page.getByRole('button', { name: '保留', exact: true }).click()
  assert.equal((await readData()).todos.length, 1)
  await page.getByRole('button', { name: '删除：读完今天这一小节', exact: true }).click()
  await page.getByRole('button', { name: '删除', exact: true }).click()
  await visible(page.getByRole('heading', { name: '从一件小事开始' }))
  assert.equal((await readData()).todos.length, 0)
  checks.push('待办删除确认和取消操作与本地文件一致')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600))
  for (const label of ['学习记事本首页', '我的日记', '日历', '待办事项', '设置']) {
    await nav(label)
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'))
    const overflow = await page.evaluate(() => [...document.querySelectorAll('.page-container')].some(el => el.scrollWidth > el.clientWidth + 1))
    assert.equal(overflow, false, `Small-window overflow: ${label}`)
  }
  await screenshot('local-06-small-settings')
  checks.push('最小桌面窗口的各页面布局正常')
  assert.deepEqual(apiCalls, [], 'Local mode must never call a backend')
  assert.deepEqual(remoteCalls, [], 'Basic Markdown and personal pages must work without external dependencies')
  assert.deepEqual(errors, [], 'No uncaught renderer errors')
  await fs.writeFile(path.join(artifacts, 'local-report.json'), JSON.stringify({ mode: 'real Electron IPC and disk, network offline, isolated test profile', windowMode: process.env.STUDY_NOTES_TEST_VISIBLE === '1' ? 'visible' : 'hidden', nativeDialogAndTrayAcceptance: false, checks, errors, apiCalls, remoteCalls, profile }, null, 2))
  console.log(JSON.stringify({ passed: checks.length, checks, profile }, null, 2))
}
main().catch(async error => { if (page && !page.isClosed()) await captureTestPage(app, page, path.join(artifacts, 'local-failure.png')).catch(() => {}); console.error(error); console.error(JSON.stringify({ completed: checks, errors, apiCalls, remoteCalls })); process.exitCode = 1 }).finally(close)
