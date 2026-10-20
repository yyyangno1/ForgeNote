const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { archiveEntryPath } = require('./m1-candidate-build.cjs')
test('ASAR逻辑清单统一斜线，查询路径保留本机分隔符', () => {
  for (const value of ['/electron/main.js', '\\electron\\main.js', 'electron/main.js']) assert.deepEqual(archiveEntryPath(value), { logical: 'electron/main.js', native: path.join('electron', 'main.js') })
  for (const value of ['', '/a/../b', '/a/./b', '/a//b', 'C:\\a', null, 1]) assert.throws(() => archiveEntryPath(value))
})
test('真实ASAR深层、scoped包和中文路径均可逐字节查询', async () => {
  const archive = require('@electron/asar'), artifacts = path.resolve(__dirname, '../ui-artifacts')
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-asar-path-')), source = path.join(directory, 'source'), asar = path.join(directory, 'fixture.asar')
  const files = ['electron/main.js', 'node_modules/@m1/synthetic/lib/nested.js', 'dist/assets/中文 空格.txt']
  for (const file of files) { const target = path.join(source, file); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, 'SYNTHETIC:' + file) }
  await archive.createPackage(source, asar)
  const seen = []
  for (const item of archive.listPackage(asar)) {
    const { logical, native } = archiveEntryPath(item), stat = archive.statFile(asar, native, false)
    if (stat.files) continue
    assert.equal(archive.extractFile(asar, native).toString(), 'SYNTHETIC:' + logical); seen.push(logical)
  }
  assert.deepEqual(seen.sort(), files.sort())
})
