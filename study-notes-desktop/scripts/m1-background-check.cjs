const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { captureTestPage } = require('./background-capture.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let app
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const profile = await fs.mkdtemp(path.join(artifacts, 'm1-background-'))
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env })
  const page = await app.firstWindow(); page.setDefaultTimeout(10000)
  await app.context().setOffline(true)
  await page.getByRole('heading', { name: '今天，也有新的收获。' }).waitFor()
  const inspect = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({ visible: window.isVisible(), focused: window.isFocused(), backgroundThrottling: window.webContents.backgroundThrottling })))
  const before = await inspect()
  assert.ok(before.every(window => !window.visible && !window.focused && window.backgroundThrottling === false))
  await page.getByRole('link', { name: '写今日日记', exact: true }).click()
  await page.locator('.cm-content').waitFor()
  await page.getByRole('textbox', { name: '日记标题' }).fill('后台保存验证')
  await page.locator('.cm-content').fill('后台测试不弹出窗口，不使用真实记录。')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.save-status').getByText('已保存', { exact: true }).waitFor()
  const info = (await page.evaluate(() => window.electronAPI.local.info())).data
  assert.ok(info.dataPath.startsWith(profile + path.sep))
  assert.equal(JSON.parse(await fs.readFile(info.dataPath, 'utf8')).diaries[0].title, '后台保存验证')
  await captureTestPage(app, page, path.join(profile, 'background.png'))
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); BrowserWindow.getAllWindows()[0].focus() })
  const after = await inspect()
  assert.ok(after.every(window => !window.visible && !window.focused))
  const events = await app.evaluate(() => globalThis.__m1BackgroundEvents)
  assert.deepEqual(events, ['suppressed-window-show', 'suppressed-window-focus'])
  const report = { testedAt: new Date().toISOString(), scope: 'Hidden source Electron window with native-dialog cancellation stubs; not foreground-startup or tray/native-dialog acceptance', profile, before, after, events, durableSave: true, passed: true }
  const reportPath = path.join(profile, 'report.json')
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ reportPath, ...report }, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => {
  if (app) { await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {}); await app.close().catch(() => {}) }
})
