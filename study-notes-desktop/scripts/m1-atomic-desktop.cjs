// Real Windows sharing locks + real main/preload/UI, fresh profile only.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const { digest } = require('./m1-fixtures.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app, holder
async function hold(file) {
  assert.ok(file.startsWith(artifacts + path.sep))
  const script = `$taskLockPath = '${file.replace(/'/g, "''")}'; $taskStream = [System.IO.File]::Open($taskLockPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read); try { [Console]::Out.WriteLine('READY'); [Console]::Out.Flush(); [Console]::In.ReadLine() | Out-Null } finally { $taskStream.Dispose() }`
  holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let errors = ''
  holder.stderr.on('data', bytes => { errors += bytes.toString() })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Lock helper timeout')), 10000)
    holder.stdout.on('data', bytes => { if (bytes.toString().includes('READY')) { clearTimeout(timer); resolve() } })
    holder.once('error', error => { clearTimeout(timer); reject(error) })
    holder.once('exit', code => { clearTimeout(timer); reject(Error(`Lock helper exited ${code}: ${errors}`)) })
  })
}
async function release() {
  if (!holder) return
  const process = holder; holder = null
  if (process.exitCode !== null) return
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { process.kill(); reject(Error('Lock release timeout')) }, 10000)
    process.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(Error('Lock release failed: ' + code)) })
    process.stdin.end('\n')
  })
}
async function main() {
  assert.equal(process.platform, 'win32', 'This test requires real Windows sharing semantics')
  await fs.mkdir(artifacts, { recursive: true })
  const profile = await fs.mkdtemp(path.join(artifacts, 'm1-atomic-desktop-'))
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }; delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env })
  const page = await app.firstWindow(); page.setDefaultTimeout(15000)
  await app.context().setOffline(true)
  const remote = [], rendererErrors = []
  app.context().on('request', req => { if (/^https?:/.test(req.url())) remote.push(req.url()) })
  page.on('pageerror', error => rendererErrors.push(error.message))
  await page.getByRole('link', { name: '写今日日记', exact: true }).click()
  await page.locator('.cm-content').waitFor()
  await page.getByRole('textbox', { name: '日记标题' }).fill('已确认原件')
  await page.locator('.cm-content').fill('只用于真实Windows文件锁测试。')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.save-status').getByText('已保存', { exact: true }).waitFor()
  const info = (await page.evaluate(() => window.electronAPI.local.info())).data
  const original = await fs.readFile(info.dataPath)
  await app.evaluate((_, target) => {
    const io = globalThis.__m1TestIO, rename = io.rename
    globalThis.__m1Atomic = { attempts: [], failures: [] }
    io.rename = async (from, to) => {
      if (to !== target) return rename(from, to)
      globalThis.__m1Atomic.attempts.push([from, to])
      try { return await rename(from, to) }
      catch (error) { globalThis.__m1Atomic.failures.push(error.code); throw error }
    }
  }, info.dataPath)
  await hold(info.dataPath)
  await page.getByRole('textbox', { name: '日记标题' }).fill('持续占用时保留草稿')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByText('保存未成功，你的内容仍保留在当前页面，请稍后重试。').waitFor()
  const permanent = await app.evaluate(() => globalThis.__m1Atomic)
  assert.equal(permanent.attempts.length, 5); assert.equal(permanent.failures.length, 5)
  assert.ok(permanent.failures.every(code => ['EPERM', 'EACCES', 'EBUSY'].includes(code)))
  assert.equal(new Set(permanent.attempts.map(args => args[0])).size, 1)
  assert.deepEqual(await fs.readFile(info.dataPath), original)
  assert.deepEqual(await fs.readFile(info.backupPath), original)
  assert.equal(await page.getByRole('textbox', { name: '日记标题' }).inputValue(), '持续占用时保留草稿')
  assert.ok(!(await fs.readdir(path.dirname(info.dataPath))).some(name => name.endsWith('.tmp')))
  await release()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.save-status').getByText('已保存', { exact: true }).waitFor()
  assert.equal(JSON.parse(await fs.readFile(info.dataPath, 'utf8')).diaries[0].title, '持续占用时保留草稿')
  await app.evaluate(() => { globalThis.__m1Atomic = { attempts: [], failures: [] } })
  await hold(info.dataPath)
  await page.getByRole('textbox', { name: '日记标题' }).fill('临时占用后自动成功')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  for (let i = 0; i < 60; i++) {
    if (await app.evaluate(() => globalThis.__m1Atomic.failures.length > 0)) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  await release()
  await page.locator('.save-status').getByText('已保存', { exact: true }).waitFor()
  const transient = await app.evaluate(() => globalThis.__m1Atomic)
  assert.ok(transient.failures.length >= 1 && transient.attempts.length <= 5)
  assert.equal(transient.attempts.length, transient.failures.length + 1)
  assert.equal(new Set(transient.attempts.map(args => args[0])).size, 1)
  assert.equal(JSON.parse(await fs.readFile(info.dataPath, 'utf8')).diaries[0].title, '临时占用后自动成功')
  assert.deepEqual(remote, []); assert.deepEqual(rendererErrors, [])
  const report = { testedAt: new Date().toISOString(), profile, scope: 'Real Windows FileShare.Read lock, synthetic diary UI only; no real data or API', permanent, transient, draftPreserved: true, originalPreserved: true, manualRetrySucceeded: true, automaticTransientRetrySucceeded: true, remote, rendererErrors, sourceHashes: Object.fromEntries(await Promise.all(['electron/atomic-file.js', 'electron/local-store.js', 'electron/learning.js', 'scripts/m1-atomic-desktop.cjs'].map(async file => [file, digest(await fs.readFile(path.join(root, file), 'utf8'))]))), passed: true, m1Passed: false }
  const reportPath = path.join(profile, 'report.json')
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ reportPath, ...report }, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => {
  await release().catch(() => {})
  if (app) { await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {}); await app.close().catch(() => {}) }
})
