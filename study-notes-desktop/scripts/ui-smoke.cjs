// UI-only verification. All API calls are intercepted; no real accounts or records are used.
const { chromium } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const http = require('node:http')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const output = path.join(root, 'ui-artifacts')
const checks = []
const errors = []
const unexpectedRequests = []
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
function day(offset) { const value = new Date(`${today}T12:00:00+08:00`); value.setDate(value.getDate() + offset); return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(value) }
const diaries = [
  { id: 1, diaryDate: today, title: '把复杂的问题，拆成小小的一步', content: '## 今天的收获\n\n重新梳理了 Vue 的组件通信，也给自己的学习清单做了一次减法。\n\n- 理解一个概念，再动手做一个例子\n- 把暂时不懂的地方记下来\n\n慢一点没有关系，重要的是知道自己在往哪里走。', summary: '完成比完美更重要。明天试着独立写一个小组件。' },
  { id: 2, diaryDate: day(-1), title: '留一点时间，读懂原理', content: '今天读了几页技术书。把熟悉的代码放慢看，发现了之前忽略的细节。', summary: '' },
  { id: 3, diaryDate: day(-3), title: '一个小功能，和一点成就感', content: '练习了接口请求与异常处理。今天的目标不大，但完成时很开心。', summary: '' }
]
let todos = [
  { id: 1, content: '读完《JavaScript 高级程序设计》的这一小节', dueDate: today, priority: 2, status: 0 },
  { id: 2, content: '整理今天的 Vue 学习笔记', dueDate: today, priority: 1, status: 0 },
  { id: 3, content: '给自己留 20 分钟，复盘本周的收获', dueDate: day(1), priority: 2, status: 0 },
  { id: 4, content: '完成组件通信的小练习', dueDate: day(-1), priority: 2, status: 1 }
]
const checkins = new Set([day(-1), day(-2), day(-3)])
let failPath = ''
let failSave = false
let saveCalls = 0
let browser
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' }
const server = http.createServer(async (req, res) => {
  const relative = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html'
  const file = path.resolve(root, 'dist', relative)
  if (!file.startsWith(path.join(root, 'dist') + path.sep)) { res.writeHead(403); res.end(); return }
  try { const body = await fs.readFile(file); res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream'); res.end(body) }
  catch { res.writeHead(404); res.end() }
})
async function main() {
  await fs.mkdir(output, { recursive: true })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  browser = await chromium.launch({ headless: true, ...(process.env.UI_BROWSER_PATH ? { executablePath: process.env.UI_BROWSER_PATH } : { channel: 'msedge' }) })
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' })
  await context.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === origin) return route.continue()
    if (!url.pathname.includes('/api/')) return route.abort()
    const api = url.pathname.slice(url.pathname.indexOf('/api/') + 4)
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' } })
    const send = (data, code = 200) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ code, message: code === 200 ? 'success' : '测试：暂时无法连接', data }) })
    if (failPath && api.startsWith(failPath)) return send(null, 500)
    const payload = req.postData() ? JSON.parse(req.postData()) : {}
    const page = Number(url.searchParams.get('page') || 1)
    const size = Number(url.searchParams.get('size') || 20)
    const paged = rows => ({ records: rows.slice((page - 1) * size, page * size), total: rows.length, current: page, size })
    const month = `${url.searchParams.get('year')}-${String(url.searchParams.get('month')).padStart(2, '0')}`
    if (api === '/user/login' || api === '/user/register') return send({ token: 'ui-fixture-token', userId: 100, username: 'ui_preview', nickname: '小拾' })
    if (api === '/user/info') return send({ userId: 100, username: 'ui_preview', nickname: '小拾' })
    if (api === '/user/password') return send(null)
    if (api === '/diary/list') return send(paged([...diaries].sort((a, b) => b.diaryDate.localeCompare(a.diaryDate))))
    if (api === '/diary/calendar') return send(diaries.map(d => d.diaryDate).filter(d => d.startsWith(month)))
    if (api === '/diary' && method === 'POST') {
      saveCalls++
      if (failSave) return send(null, 500)
      const existing = diaries.find(d => d.diaryDate === payload.diaryDate)
      if (existing) Object.assign(existing, payload)
      else diaries.push({ id: diaries.length + 10, ...payload })
      return send(null)
    }
    if (/^\/diary\/\d{4}-\d{2}-\d{2}$/.test(api)) return send(diaries.find(d => d.diaryDate === api.split('/').pop()) || null)
    if (api === '/checkin/stats') return send({ checkedToday: checkins.has(today), streakDays: checkins.has(today) ? 4 : 3, totalDays: checkins.size })
    if (api === '/checkin/calendar') return send([...checkins].filter(d => d.startsWith(month)))
    if (api === '/checkin' && method === 'POST') { checkins.add(today); return send(null) }
    if (api === '/todo/today') return send(todos.filter(t => t.status === 0 && t.dueDate && t.dueDate <= today))
    if (api === '/todo/list') { const status = url.searchParams.get('status'); return send(paged(todos.filter(t => status === null || t.status === Number(status)))) }
    if (api === '/todo' && method === 'POST') { todos.unshift({ id: 100 + todos.length, status: 0, ...payload }); return send(null) }
    if (/^\/todo\/\d+(\/complete)?$/.test(api)) {
      const id = Number(api.split('/')[2]); const todo = todos.find(t => t.id === id)
      if (method === 'DELETE') todos = todos.filter(t => t.id !== id)
      else if (api.endsWith('/complete')) todo.status = todo.status ? 0 : 1
      else Object.assign(todo, payload)
      return send(null)
    }
    unexpectedRequests.push(`${method} ${api}`)
    return send(null, 500)
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(10000)
  const visible = async locator => { await locator.waitFor({ state: 'visible' }) }
  const shot = async name => {
    await page.waitForFunction(() => !document.querySelector('.el-message'))
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true, animations: 'disabled' })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.page-container')].some(el => el.scrollWidth > el.clientWidth + 1))
    assert.equal(overflow, false, `${name}: unexpected horizontal overflow`)
  }
  const nav = async name => { await page.getByRole('link', { name, exact: true }).click() }
  await page.goto(origin)
  await visible(page.getByRole('heading', { name: '欢迎回来' }))
  await shot('01-login')
  await page.getByRole('button', { name: '进入我的空间' }).click()
  await visible(page.getByText('请输入用户名', { exact: true }))
  await page.getByPlaceholder('输入你的用户名').fill('ui_preview')
  await page.getByPlaceholder('输入密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '进入我的空间' }).click()
  await visible(page.getByRole('heading', { name: '今天，也有新的收获。' }))
  await visible(page.getByRole('button', { name: '完成今日打卡', exact: true }))
  await shot('02-home')
  await page.reload()
  await visible(page.getByRole('button', { name: '完成今日打卡', exact: true }))
  checks.push('登录校验、登录持久化与首页展示')
  await page.getByRole('button', { name: '完成今日打卡', exact: true }).click()
  await visible(page.getByRole('button', { name: '今日已打卡', exact: true }))
  checks.push('今日打卡与首页刷新')
  await nav('我的日记')
  await visible(page.getByText('把复杂的问题，拆成小小的一步', { exact: true }))
  await shot('03-diaries')
  await page.getByText('把复杂的问题，拆成小小的一步', { exact: true }).click()
  await visible(page.locator('.cm-content'))
  assert.equal(await page.locator('.md-editor-toolbar-item svg').count(), 11, 'All toolbar icons must render locally')
  await shot('04-editor')
  await page.locator('.md-editor-toolbar-item[title="预览"]').click()
  await visible(page.locator('.md-editor-preview-wrapper'))
  await page.locator('.md-editor-toolbar-item[title="预览"]').click()
  await page.locator('.cm-content').fill('## Markdown 回显测试\n\n**加粗内容**与一段学习记录。')
  await page.getByRole('textbox', { name: '日记标题' }).fill('交互测试：已保存的标题')
  await page.keyboard.press('Control+s')
  await visible(page.locator('.save-status').getByText('已保存', { exact: true }))
  assert.equal(diaries[0].title, '交互测试：已保存的标题')
  assert.ok(diaries[0].content.includes('**加粗内容**'))
  const savedCalls = saveCalls
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, isComposing: true, bubbles: true })))
  assert.equal(saveCalls, savedCalls, 'IME composition must not save')
  checks.push('本地编辑器图标、Markdown 编辑/预览/保存、中文输入快捷键保护')
  await page.getByRole('textbox', { name: '日记标题' }).fill('未保存的修改')
  await nav('日历')
  await visible(page.getByRole('button', { name: '继续编辑', exact: true }))
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  assert.equal(await page.getByRole('textbox', { name: '日记标题' }).inputValue(), '未保存的修改')
  failSave = true
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await visible(page.getByText('保存未成功，你的内容仍保留在当前页面，请稍后重试。'))
  assert.equal(await page.getByRole('textbox', { name: '日记标题' }).inputValue(), '未保存的修改')
  failSave = false
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await visible(page.locator('.save-status').getByText('已保存', { exact: true }))
  checks.push('未保存离开确认、保存失败保留内容、重试成功')
  // A cancelled date change must restore the picker as well as the route.
  const targetDay = today.endsWith('-01') ? '2' : '1'
  const targetDate = `${today.slice(0, 8)}${targetDay.padStart(2, '0')}`
  await page.getByRole('textbox', { name: '日记标题' }).fill('取消切换时保留的草稿')
  await page.locator('.diary-date-picker input').click()
  await page.locator('.el-picker-panel:visible .el-date-table td.available:not(.prev-month):not(.next-month)').filter({ hasText: new RegExp(`^${targetDay}$`) }).click()
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  assert.ok(page.url().endsWith(`/diary/${today}`))
  assert.equal(await page.getByRole('textbox', { name: '日记标题' }).inputValue(), '取消切换时保留的草稿')
  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  await page.getByRole('button', { name: '退出', exact: true }).click()
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  assert.equal(await page.evaluate(() => localStorage.getItem('token')), 'ui-fixture-token')
  failPath = `/diary/${targetDate}`
  await page.locator('.diary-date-picker input').click()
  await page.locator('.el-picker-panel:visible .el-date-table td.available:not(.prev-month):not(.next-month)').filter({ hasText: new RegExp(`^${targetDay}$`) }).click()
  await page.getByRole('button', { name: '放弃修改并离开', exact: true }).click()
  await visible(page.getByRole('heading', { name: '这一页暂时未能打开' }))
  assert.equal(await page.getByRole('button', { name: '保存', exact: true }).isDisabled(), true)
  failPath = ''
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await visible(page.locator('.cm-content'))
  checks.push('取消日期切换/退出保留草稿和账号、读取失败禁止覆盖、重试恢复')
  await nav('日历')
  await visible(page.locator('.month-caption').getByText(/本月/))
  assert.equal(await page.locator('.day-cell').count(), 42)
  assert.ok(await page.locator('.day-cell .diary-mark').count() >= 1)
  assert.ok(await page.locator('.day-cell .checkin-mark').count() >= 1)
  await shot('05-calendar')
  const openButtonBox = await page.getByRole('button', { name: '打开日记', exact: true }).boundingBox()
  assert.ok(openButtonBox.y + openButtonBox.height <= 800, 'Calendar diary action must be visible without scrolling')
  const monthBefore = await page.locator('.month-heading h2').textContent()
  await page.getByRole('button', { name: '上个月', exact: true }).click()
  assert.notEqual(await page.locator('.month-heading h2').textContent(), monthBefore)
  await page.getByRole('button', { name: '回到今天', exact: true }).click()
  await visible(page.getByRole('button', { name: '打开日记', exact: true }))
  await page.getByRole('button', { name: '打开日记', exact: true }).click()
  await visible(page.locator('.cm-content'))
  checks.push('日历双标记、切月、返回今天、打开对应日记')
  await nav('待办事项')
  await visible(page.locator('.todo-content').first())
  await shot('06-todos')
  await page.getByRole('button', { name: `完成：${todos[0].content}`, exact: true }).click()
  await visible(page.getByRole('button', { name: `标为未完成：${todos[0].content}`, exact: true }))
  await page.getByRole('button', { name: '已完成', exact: true }).click()
  await visible(page.locator('.record-count').getByText('2 项已完成', { exact: true }))
  await page.getByRole('button', { name: '全部', exact: true }).click()
  await page.getByRole('button', { name: '新建待办', exact: true }).click()
  await visible(page.getByRole('dialog'))
  await page.getByPlaceholder('接下来，想完成什么？').fill('只用于界面验证的待办')
  await shot('07-todo-dialog')
  await page.getByRole('button', { name: '保存待办', exact: true }).click()
  await visible(page.getByText('只用于界面验证的待办', { exact: true }))
  await page.getByRole('button', { name: '编辑：只用于界面验证的待办', exact: true }).click()
  await page.getByPlaceholder('接下来，想完成什么？').fill('编辑后的测试待办')
  await page.getByRole('button', { name: '保存待办', exact: true }).click()
  await visible(page.getByText('编辑后的测试待办', { exact: true }))
  await page.getByRole('button', { name: '删除：编辑后的测试待办', exact: true }).click()
  await page.getByRole('button', { name: '保留', exact: true }).click()
  await visible(page.getByText('编辑后的测试待办', { exact: true }))
  await page.getByRole('button', { name: '删除：编辑后的测试待办', exact: true }).click()
  await page.getByRole('button', { name: '删除', exact: true }).click()
  await page.getByText('编辑后的测试待办', { exact: true }).waitFor({ state: 'hidden' })
  checks.push('待办完成、筛选、新建、编辑、删除确认')
  const realFixtureTodos = [...todos]
  todos.push(...Array.from({ length: 14 }, (_, i) => ({ id: 500 + i, content: `分页测试 ${i + 1}`, priority: 2, status: 0, dueDate: null })))
  await page.getByRole('button', { name: '未完成', exact: true }).click()
  await visible(page.locator('.el-pagination'))
  await page.locator('.el-pagination .btn-next').click()
  await visible(page.getByText('分页测试 14', { exact: true }))
  todos = realFixtureTodos
  await page.getByRole('button', { name: '全部', exact: true }).click()
  checks.push('待办真实分页及筛选重置页码')
  await nav('设置')
  await visible(page.getByRole('heading', { name: '设置', exact: true }))
  await shot('08-settings')
  for (const [name, label] of [['home', '学习记事本首页'], ['diaries', '我的日记'], ['calendar', '日历'], ['todos', '待办事项'], ['settings', '设置']]) {
    await page.setViewportSize({ width: 900, height: 600 })
    await nav(label)
    await page.waitForLoadState('networkidle')
    await shot(`small-${name}`)
  }
  checks.push('1200×800 和 900×600 窗口无横向溢出')
  await page.setViewportSize({ width: 1200, height: 800 })
  failPath = '/todo/list'
  await nav('待办事项')
  await visible(page.getByRole('heading', { name: '暂时无法读取待办' }))
  await shot('09-error-state')
  failPath = ''
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await visible(page.locator('.todo-content').first())
  todos = []
  await page.getByRole('button', { name: '未完成', exact: true }).click()
  await visible(page.getByRole('heading', { name: '没有待完成的事' }))
  await shot('10-empty-state')
  checks.push('接口失败与重试、无记录空状态')
  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  await page.getByRole('button', { name: '退出', exact: true }).click()
  await visible(page.getByRole('heading', { name: '欢迎回来' }))
  assert.equal(await page.evaluate(() => localStorage.getItem('token')), null)
  checks.push('正常退出登录并清理登录状态')
  assert.deepEqual(unexpectedRequests, [], 'Unexpected API calls')
  assert.deepEqual(errors, [], 'Uncaught browser exceptions')
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ mode: 'isolated UI fixtures; no live backend', checks, browserErrors: errors, unexpectedRequests }, null, 2))
  console.log(JSON.stringify({ passed: checks.length, checks, output }, null, 2))
}
main().catch(async error => { console.error(error); console.error(JSON.stringify({ completed: checks, errors, unexpectedRequests })); process.exitCode = 1 }).finally(async () => { if (browser) await browser.close(); server.close() })
