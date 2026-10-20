// Reproduce write failures without retrying them away. Synthetic profile only.
const fs = require('node:fs/promises')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { createLocalStore } = require('../electron/local-store')
const { makeCorpus, editPayload, digest, anchor } = require('./m1-fixtures.cjs')
async function main() {
  const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
  await fs.mkdir(artifacts, { recursive: true })
  const folder = await fs.mkdtemp(path.join(artifacts, 'm1-write-probe-'))
  const personal = path.join(folder, 'personal'), data = makeCorpus({ scale: 'small', seed: 101 })
  await fs.mkdir(personal)
  await fs.writeFile(path.join(personal, 'notes.json'), JSON.stringify(data.notes, null, 2))
  const store = createLocalStore(personal), samples = []
  let lastConfirmed = digest(data.notes), error = null
  for (let i = 0; i < 200; i++) {
    const start = performance.now()
    try {
      await store.request({ method: 'POST', url: '/diary', data: editPayload(data, i, '文件占用诊断') })
      const current = await store.snapshot()
      if (current.diaries.find(row => row.diaryDate === anchor).content !== editPayload(data, i).content) throw Error('Readback mismatch')
      lastConfirmed = digest(current)
      samples.push(performance.now() - start)
    } catch (failure) { error = { code: failure.code || null, message: failure.message, sample: i }; break }
  }
  const final = await store.snapshot()
  const preserved = digest(final) === lastConfirmed
  const files = await fs.readdir(personal)
  const report = { testedAt: new Date().toISOString(), scope: '200 sequential synthetic small-profile saves and readbacks; no automatic retry, no real profile', executionLabel: process.argv.find(arg => arg.startsWith('--context='))?.slice(10) || 'unspecified', profile: personal, sourceHash: digest(await fs.readFile(path.join(root, 'electron/local-store.js'), 'utf8')), requested: 200, confirmed: samples.length, samplesMs: samples, error, lastConfirmedPreserved: preserved, temporaryFiles: files.filter(name => name.endsWith('.tmp')), m1Passed: false }
  report.passed = !error && preserved && !report.temporaryFiles.length && samples.length === 200
  const reportPath = path.join(folder, 'report.json')
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ reportPath, ...report, samplesMs: undefined }, null, 2))
  if (!report.passed) process.exitCode = 2
}
main().catch(error => { console.error(error); process.exitCode = 1 })
