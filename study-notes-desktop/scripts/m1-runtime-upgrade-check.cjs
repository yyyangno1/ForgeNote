// True old/new Electron runtimes, same synthetic profile, local auth fixture only.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { digest } = require('./m1-fixtures.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const oldRuntime = path.resolve(process.argv.find(arg => arg.startsWith('--old='))?.slice(6) || '')
const newRuntime = path.join(root, 'node_modules/electron/dist/electron.exe')
let app, server, profile, page
const requests = [], checks = [], runtimeVersions = [], rendererErrors = [], rendererRemote = []
let expectedKey = 'SYNTHETIC_LOCAL_RUNTIME_KEY_A'
async function launch(executablePath, expectedVersion) {
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath, args: [path.join(__dirname, 'electron-test-entry.cjs')], env, timeout: 30000 })
  await app.context().setOffline(true)
  app.context().on('request', req => { if (/^https?:/.test(req.url())) rendererRemote.push(req.url()) })
  page = await app.firstWindow(); page.setDefaultTimeout(15000)
  page.on('pageerror', error => rendererErrors.push(error.message))
  await page.getByRole('heading', { name: '今天，也有新的收获。' }).waitFor()
  const actual = await app.evaluate(({ app, BrowserWindow }) => ({ electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome, userData: app.getPath('userData'), visible: BrowserWindow.getAllWindows().some(window => window.isVisible() || window.isFocused()) }))
  assert.equal(actual.electron, expectedVersion); assert.equal(actual.userData, profile); assert.equal(actual.visible, false)
  runtimeVersions.push(actual)
}
async function close() {
  if (!app) return
  await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {})
  await app.close().catch(() => {}); app = null
}
async function call(area, operation, value) {
  const reply = await page.evaluate(async ({ area, operation, value }) => window.electronAPI[area][operation](value), { area, operation, value })
  assert.equal(reply.ok, true, operation + ': ' + reply.error)
  return reply.data
}
const notes = (method, url, data) => call('local', 'request', { method, url, data })
async function main() {
  assert.ok(oldRuntime.startsWith(artifacts + path.sep), 'Old runtime must be the project-owned preserved copy')
  await fs.access(oldRuntime)
  await fs.mkdir(artifacts, { recursive: true }); profile = await fs.mkdtemp(path.join(artifacts, 'm1-runtime-migration-'))
  server = http.createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part
    const request = JSON.parse(body), input = JSON.parse(request.messages[1].content)
    const accepted = req.headers.authorization === 'Bearer ' + expectedKey && input.action === 'connection_test'
    requests.push({ accepted, path: req.url, action: input.action })
    res.setHeader('Content-Type', 'application/json'); res.statusCode = accepted ? 200 : 401
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }], usage: { total_tokens: 1 } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const config = { baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'synthetic-local', maxTokens: 1024, temperature: 0.2, timeoutMs: 15000 }
  await launch(oldRuntime, '30.5.1')
  await notes('POST', '/diary', { diaryDate: '2026-10-17', title: '升级前日记', content: '## 合成记录\n保留中文、emoji 🌱 和人工修改。', summary: '仅隔离迁移验证。' })
  await notes('POST', '/todo', { content: '升级前待办', priority: 1, dueDate: null })
  await notes('PUT', '/todo/1/complete')
  await notes('PUT', '/local/settings', { nickname: '合成升级用户' })
  let state = await call('learning', 'saveTask', { title: '升级前计划', minutes: 30, date: null, startTime: null, deadline: null, priority: 2 })
  const task = state.tasks[0]
  state = await call('learning', 'saveTask', { id: task.id, expectedTaskRevision: task.taskRevision, title: '人工改名45分钟', minutes: 45, date: null, startTime: null, deadline: null, priority: 3 })
  const expectedTasks = digest(state.tasks)
  await call('learning', 'saveConfig', { ...config, apiKey: expectedKey })
  await call('learning', 'testConnection')
  const notesPath = path.join(profile, 'personal/notes.json'), learningPath = path.join(profile, 'personal/learning/learning.json')
  const notesHash = digest(await fs.readFile(notesPath, 'utf8')), beforeLearning = await fs.readFile(learningPath, 'utf8')
  assert.ok(!beforeLearning.includes(expectedKey))
  assert.ok(JSON.parse(beforeLearning).config.encryptedKey)
  await close()
  await launch(newRuntime, '44.8.0')
  state = await call('learning', 'getState')
  assert.equal(digest(state.tasks), expectedTasks)
  assert.equal(await fs.readFile(learningPath, 'utf8'), beforeLearning, 'Read-only upgrade must not rewrite original learning file')
  assert.equal(digest(await fs.readFile(notesPath, 'utf8')), notesHash)
  assert.equal((await notes('GET', '/diary/2026-10-17')).title, '升级前日记')
  assert.equal((await notes('GET', '/todo/list')).records[0].status, 1)
  assert.equal((await notes('GET', '/local/settings')).nickname, '合成升级用户')
  checks.push('old_to_new_notes_todos_manual_fields_read_without_rewrite')
  await call('learning', 'testConnection')
  checks.push('old_runtime_synthetic_key_decrypts_in_new_runtime_and_authenticates_to_loopback')
  expectedKey = 'SYNTHETIC_LOCAL_RUNTIME_KEY_B'
  await call('learning', 'saveConfig', { ...config, apiKey: expectedKey })
  assert.ok(!(await fs.readFile(learningPath, 'utf8')).includes(expectedKey))
  await close()
  await launch(oldRuntime, '30.5.1')
  state = await call('learning', 'getState'); assert.equal(digest(state.tasks), expectedTasks)
  await call('learning', 'testConnection')
  checks.push('new_runtime_synthetic_key_decrypts_after_old_runtime_rollback')
  await close()
  const fixture = JSON.parse(await fs.readFile(learningPath, 'utf8'))
  await fs.copyFile(learningPath, path.join(profile, 'learning-valid-key-fixture.json'), require('node:fs').constants.COPYFILE_EXCL)
  fixture.config.encryptedKey = Buffer.from('not-a-valid-dpapi-blob').toString('base64')
  await fs.writeFile(learningPath, JSON.stringify(fixture, null, 2))
  await launch(newRuntime, '44.8.0')
  const beforeCalls = requests.length
  const invalid = await page.evaluate(() => window.electronAPI.learning.testConnection())
  assert.equal(invalid.ok, false); assert.match(invalid.error, /无法解密/)
  assert.equal(requests.length, beforeCalls)
  assert.equal(JSON.parse(await fs.readFile(learningPath, 'utf8')).config.encryptedKey, fixture.config.encryptedKey)
  assert.equal(digest(await fs.readFile(notesPath, 'utf8')), notesHash)
  checks.push('invalid_encrypted_key_errors_without_network_or_silent_reset')
  assert.equal(requests.length, 3); assert.ok(requests.every(request => request.accepted && request.path === '/v1/chat/completions'))
  assert.deepEqual(rendererErrors, []); assert.deepEqual(rendererRemote, [])
  const report = { testedAt: new Date().toISOString(), scope: 'Hidden source runtimes only; same synthetic profile, synthetic DPAPI keys and loopback auth; not packaged exe, native dialogs, tray or real provider acceptance', profile, oldRuntime, newRuntime, runtimeVersions, checks, requests, rendererErrors, rendererRemote, sourceHashes: Object.fromEntries(await Promise.all(['electron/main.js', 'electron/learning.js', 'electron/local-store.js', 'electron/atomic-file.js', 'electron/window-mode.js', 'scripts/electron-test-entry.cjs', 'package-lock.json'].map(async file => [file, digest(await fs.readFile(path.join(root, file), 'utf8'))]))), passed: true, m1Passed: false }
  await fs.writeFile(path.join(profile, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ reportPath: path.join(profile, 'report.json'), ...report }, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => { await close(); if (server) { server.closeAllConnections(); server.close() } })
