// The parser runs in separate bounded children: pathological input cannot hang tests/UI.
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const root = path.resolve(__dirname, '..')
if (process.argv.includes('--child')) {
  const MarkdownIt = require('markdown-it'), kind = process.argv[3], n = Number(process.argv[4])
  const text = kind === 'emails' ? 'a@b.co\n'.repeat(n) : kind === 'unregistered-scheme' ? 'a://'.repeat(n) : '普通中文段落，用于独立解析性能对照。\n\n'.repeat(n)
  const md = new MarkdownIt({ linkify: true }), start = performance.now()
  const html = md.render(text)
  console.log(JSON.stringify({ kind, n, bytes: Buffer.byteLength(text), durationMs: performance.now() - start, outputBytes: Buffer.byteLength(html) }))
} else {
  async function measure(kind, n) {
    const child = spawn(process.execPath, [__filename, '--child', kind, String(n)], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = '', errors = '', timedOut = false
    child.stdout.on('data', bytes => { output += bytes }); child.stderr.on('data', bytes => { errors += bytes })
    return new Promise(resolve => {
      const timer = setTimeout(() => { timedOut = true; child.kill() }, 5000)
      child.once('error', error => { clearTimeout(timer); resolve({ kind, n, passed: false, error: error.message }) })
      child.once('exit', code => {
        clearTimeout(timer)
        try { resolve({ ...JSON.parse(output), passed: code === 0 && !timedOut, timedOut }) }
        catch { resolve({ kind, n, passed: false, timedOut, error: errors || 'Child exited without complete result' }) }
      })
    })
  }
  async function main() {
    const cases = []
    for (const kind of ['emails', 'unregistered-scheme']) for (const n of [1000, 5000, 20000]) cases.push(await measure(kind, n))
    cases.push(await measure('ordinary', 2000))
    const report = { testedAt: new Date().toISOString(), scope: 'Isolated Node parser measurements only; 5-second child kill bound, not Electron page responsiveness/whole-M1 performance acceptance', markdownIt: JSON.parse(await fs.readFile(path.join(root, 'node_modules/markdown-it/package.json'), 'utf8')).version, node: process.version, cases, passed: cases.every(row => row.passed), m1Passed: false }
    const reportPath = path.join(root, 'ui-artifacts/m1-markdown-budget.json')
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, ...report }, null, 2))
    if (!report.passed) process.exitCode = 2
  }
  main().catch(error => { console.error(error); process.exitCode = 1 })
}
