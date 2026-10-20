// Reproduce the failed test's arithmetic on actual synthetic Windows files.
// No real file replacement or business write; this is not exploit evidence.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { loadBackupInput } = require('../electron/restore-input')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = value => createHash('sha256').update(value).digest('hex')
async function main() {
  let sample
  for (const dir of await fs.readdir(artifacts, { withFileTypes: true })) {
    if (!dir.isDirectory() || !dir.name.startsWith('m1-restore-input-')) continue
    const folder = path.join(artifacts, dir.name), stat = await fs.stat(folder)
    if (Date.now() - stat.birthtimeMs > 15 * 60 * 1000) continue
    const names = await fs.readdir(folder), note = names.find(name => /^notes-.*\.json$/.test(name)), manifest = names.find(name => /^backup-.*\.json$/.test(name))
    if (!note || !manifest) continue
    const file = path.join(folder, note), value = await fs.stat(file)
    if (value.ino + 1 !== value.ino) continue
    try { await loadBackupInput(path.join(folder, manifest)) } catch { continue }
    sample = { file, manifest: path.join(folder, manifest), ino: value.ino, bigIntIno: String((await fs.stat(file, { bigint: true })).ino) }; break
  }
  assert.ok(sample, 'Need a currently existing valid synthetic backup with a rounded ino')
  const before = sha(await fs.readFile(sample.file)), results = []
  for (const mode of ['original-missing-read', 'plus-one-with-real-read', 'guaranteed-different-with-real-read']) {
    let reads = 0, closed = 0, statCalls = 0, changed = false
    const io = { ...fs, open: async (file, flags) => {
      const handle = await fs.open(file, flags)
      if (file !== sample.file) return handle
      const wrapped = { stat: async () => {
        statCalls++; const stat = await handle.stat(), original = stat.ino
        stat.ino = mode.startsWith('guaranteed') ? (stat.ino === 0 ? 1 : 0) : stat.ino + 1
        changed ||= stat.ino !== original; return stat
      }, close: async () => { closed++; await handle.close() } }
      if (mode !== 'original-missing-read') wrapped.read = async (...args) => { reads++; return handle.read(...args) }
      return wrapped
    } }
    let accepted = false, error = null
    try { await loadBackupInput(sample.manifest, { io }); accepted = true } catch (value) { error = value.message }
    assert.equal(closed, 1)
    results.push({ mode, accepted, error, reads, closed, statCalls, numericalIdentityChanged: changed })
  }
  assert.match(results[0].error, /文件缺失、不可读或读取失败/); assert.equal(results[0].numericalIdentityChanged, false)
  assert.equal(results[1].accepted, true); assert.equal(results[1].numericalIdentityChanged, false); assert.ok(results[1].reads > 0)
  assert.match(results[2].error, /被替换/); assert.equal(results[2].numericalIdentityChanged, true); assert.equal(results[2].reads, 0)
  assert.equal(sha(await fs.readFile(sample.file)), before)
  const sourceHashes = {}
  for (const file of ['electron/restore-input.js', 'electron/raw-preservation.js', 'electron/restore-history.js', 'scripts/m1-restore-input.test.cjs', 'scripts/m1-file-identity-repro.cjs']) sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-file-identity-repro-')), reportPath = path.join(directory, 'report.json')
  await fs.writeFile(reportPath, JSON.stringify({ protocol: 'm1-file-identity-repro/1', testedAt: new Date().toISOString(), reproduced: true, m1Passed: false, scope: 'Synthetic test injection arithmetic/handle behavior; not an actual file replacement exploit', sample, results, originalBytesUnchanged: true, sourceHashes, productionExactIdentityAuditRequired: true }, null, 2))
  console.log(JSON.stringify({ reportPath, reproduced: true, sample, results, m1Passed: false }))
}
main().catch(error => { console.error(error.stack); process.exitCode = 1 })
