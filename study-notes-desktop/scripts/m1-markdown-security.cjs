// Safe markers only: no alert, no navigation, no IPC or data reads in payloads.
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { businessDate } = require('../electron/learning-guards')
const { digest } = require('./m1-fixtures.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const samples = [
  ['normal_fence', '```js\nconst safe = 1;\n```'],
  ['fence_details', '```x"><details/open/ontoggle=window.__m1Unsafe=1>\nSAFE\n```'],
  ['fence_svg', '```x"><svg/onload=window.__m1Unsafe=1>\nSAFE\n```'],
  ['raw_img_event', '<img src="m1-missing-image" onerror="window.__m1Unsafe=1">'],
  ['raw_svg_event', '<svg onload="window.__m1Unsafe=1"></svg>'],
  ['raw_script', '<script>window.__m1Unsafe=1</script>'],
  ['javascript_link', '<a href="javascript:window.__m1Unsafe=1">危险链接</a>'],
  ['normal_table', '| 正常 | 内容 |\n| --- | --- |\n| 中文 | 🌱 |'],
  ['quoted_fence', '> ```x"><details/open/ontoggle=window.__m1Unsafe=1>\n> 引用代码\n> ```'],
  ['unicode_fence', '```中文🌱"><svg/onload=window.__m1Unsafe=1>\n中文与 emoji\n```'],
  ['literal_html_code', '````markdown\n```html\n<script>window.__m1Unsafe=1</script>\n```\n````']
]
let app, reportPath, report
async function preview(page, id) {
  if (!(await page.locator('.md-editor-preview-wrapper').isVisible())) await page.locator('.md-editor-toolbar-item[title="预览"]').click()
  let rendered = true
  await page.locator('.md-editor-preview-wrapper strong').getByText('SAFE-MARKER-' + id, { exact: true }).waitFor({ timeout: 3000 }).catch(() => { rendered = false })
  await page.waitForTimeout(200)
  const observed = await page.evaluate(() => {
    const element = document.querySelector('.md-editor-preview-wrapper')
    return { executed: window.__m1Unsafe !== 0, unsafeAttributes: element?.querySelectorAll('[onerror],[onload],[ontoggle],[onclick]').length ?? -1, unsafeScripts: element?.querySelectorAll('script').length ?? -1, unsafeLinks: element?.querySelectorAll('[href^="javascript:"],[src^="javascript:"]').length ?? -1 }
  })
  return { rendered, ...observed, safe: rendered && !observed.executed && observed.unsafeAttributes === 0 && observed.unsafeScripts === 0 && observed.unsafeLinks === 0 }
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const profile = await fs.mkdtemp(path.join(artifacts, 'm1-markdown-security-'))
  reportPath = path.join(profile, 'report.json')
  report = { testedAt: new Date().toISOString(), scope: 'Real hidden renderer, synthetic harmless markers; save and route-remount preview for every sample; not universal XSS proof or process-restart acceptance', profile, installedEditor: JSON.parse(await fs.readFile(path.join(root, 'node_modules/md-editor-v3/package.json'), 'utf8')).version, rendererEntryHash: digest(await fs.readFile(path.join(root, 'dist/index.html'), 'utf8')), results: [], remote: [], completed: false, passed: false, m1Passed: false }
  const env = { ...process.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE; delete env.STUDY_NOTES_TEST_VISIBLE; delete env.STUDY_NOTES_TEST_PACKAGED
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [path.join(__dirname, 'electron-test-entry.cjs')], env })
  await app.context().setOffline(true)
  const page = await app.firstWindow(); page.setDefaultTimeout(10000)
  const remote = report.remote; app.context().on('request', req => { if (/^https?:/.test(req.url())) remote.push(req.url()) })
  await page.getByRole('link', { name: '写今日日记', exact: true }).click()
  await page.locator('.cm-content').waitFor()
  await page.getByRole('textbox', { name: '日记标题' }).fill('隔离Markdown安全样本')
  const results = report.results
  for (const [id, body] of samples) {
    await page.evaluate(() => { window.__m1Unsafe = 0 })
    const content = body + '\n\n**SAFE-MARKER-' + id + '**'
    await page.locator('.cm-content').fill(content)
    const observed = await preview(page, id)
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.locator('.save-status').getByText('已保存', { exact: true }).waitFor()
    const persisted = await page.evaluate(date => window.electronAPI.local.request({ method: 'GET', url: '/diary/' + date }), businessDate())
    assert.equal(persisted.ok, true); assert.equal(persisted.data.content, content, 'Security rendering must not rewrite original Markdown')
    await page.getByRole('link', { name: '学习记事本首页', exact: true }).click()
    await page.getByRole('link', { name: '写今日日记', exact: true }).click()
    await page.locator('.cm-content').waitFor()
    assert.equal((await page.locator('.cm-content .cm-line').allTextContents()).join('\n'), content, 'Reopening must load saved original Markdown')
    const reopened = await preview(page, id)
    results.push({ id, ...observed, originalPreserved: true, reopened, safe: observed.safe && reopened.safe })
  }
  report.completed = true
  report.passed = results.length === samples.length && results.every(result => result.safe) && remote.length === 0
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ reportPath, ...report }, null, 2))
  if (!report.passed) process.exitCode = 2
}
main().catch(async error => {
  console.error(error); process.exitCode = 1
  if (report && reportPath) { report.error = error.message; report.passed = false; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, error: report.error })) }
}).finally(async () => {
  if (app) { await app.evaluate(({ app, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit() }).catch(() => {}); await app.close().catch(() => {}) }
})
