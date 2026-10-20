const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs/promises'), path = require('node:path')
const { prepareToolchain, PATCH, hash } = require('./m1-toolchain-prepare.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function fixture() {
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-tool-exact-')); await fs.mkdir(path.join(directory, 'out'))
  let text = await fs.readFile(path.resolve(__dirname, '../node_modules/builder-util-runtime/out/httpExecutor.js'), 'utf8')
  assert.equal(hash(text), PATCH.afterHash)
  for (const [before, after] of PATCH.replacements) text = text.replace(after, before)
  const source = text.trimEnd(); assert.equal(hash(source), PATCH.beforeHash)
  const file = path.join(directory, 'out/httpExecutor.js'); await fs.writeFile(file, source); await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({ version: PATCH.version }))
  return { directory, file, source }
}
test('工具补丁精确身份：相邻64位编号变化不能按相同Number通过', async () => {
  const f = await fixture(); let calls = 0
  const io = { ...fs, lstat: async (file, options) => {
    const value = await fs.lstat(file, options), id = 2n ** 53n + BigInt(calls++ % 2)
    value.ino = options?.bigint ? id : Number(id); return value
  } }
  await assert.rejects(prepareToolchain({ runtimeDirectory: f.directory, io }), /no automatic patch/)
  assert.equal(calls, 6); assert.equal(await fs.readFile(f.file, 'utf8'), f.source); assert.deepEqual(await fs.readdir(path.dirname(f.file)), ['httpExecutor.js'])
})
test('工具补丁不精确stat拒绝，bootstrap不能回退Number或写入补丁', async () => {
  const f = await fixture(), io = { ...fs, lstat: file => fs.lstat(file) }
  await assert.rejects(prepareToolchain({ runtimeDirectory: f.directory, io }), /no automatic patch/)
  assert.equal(await fs.readFile(f.file, 'utf8'), f.source); assert.deepEqual(await fs.readdir(path.dirname(f.file)), ['httpExecutor.js'])
})
