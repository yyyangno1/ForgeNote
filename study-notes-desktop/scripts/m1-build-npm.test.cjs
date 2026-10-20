const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createNpmRunner, LIST } = require('./m1-build-npm.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function fixture(name = 'ordinary', execute) {
  await fs.mkdir(artifacts, { recursive: true }); const base = await fs.mkdtemp(path.join(artifacts, 'm1-npm-runner-'))
  const root = path.join(base, name), temporary = path.join(base, 'tmp'), configuration = path.join(base, 'config')
  for (const directory of [root, temporary, configuration]) await fs.mkdir(directory)
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'm1-synthetic-empty-project', version: '1.0.0' }))
  const runner = await createNpmRunner({ projectRoot: root, temporaryRoot: temporary, configurationRoot: configuration, execute })
  return { base, root, temporary, configuration, runner, output: path.join(temporary, 'tree.json') }
}
for (const name of ['ordinary', '中文 空格', "特殊 & 单引号 ' 目录"]) test('真实官方npm参数数组，无shell路径：' + name, async () => {
  const f = await fixture(name)
  await f.runner.run('npm.cmd', [...LIST], f.root, f.output)
  const tree = JSON.parse(await fs.readFile(f.output, 'utf8'))
  assert.equal(tree.name, 'm1-synthetic-empty-project'); assert.equal(f.runner.metadata.calls.length, 1)
  assert.deepEqual(await fs.readdir(f.root), ['package.json'])
})
test('不接受任意命令、追加注入参数、其他cwd或越界输出', async () => {
  let calls = 0; const f = await fixture('ordinary', async () => { calls++; return { stdout: '{}' } })
  const sentinel = path.join(f.base, 'sentinel.txt'); await fs.writeFile(sentinel, 'ORIGINAL')
  for (const args of [['cmd.exe', LIST, f.root, f.output], ['npm', [...LIST, ';echo injected'], f.root, f.output], ['npm', LIST, f.base, f.output], ['npm', LIST, f.root, sentinel]]) await assert.rejects(f.runner.run(...args))
  assert.equal(calls, 0); assert.equal(await fs.readFile(sentinel, 'utf8'), 'ORIGINAL'); assert.deepEqual(await fs.readdir(f.temporary), [])
})
test('坏JSON、空结果、错根身份及漏生产依赖拒绝，不写假图', async () => {
  const samples = ['', '{}', '[]', 'broken', JSON.stringify({ name: 'wrong', version: '1.0.0' }), JSON.stringify({ name: 'm1-synthetic-empty-project', version: '2.0.0' })]
  for (const stdout of samples) {
    const f = await fixture('ordinary', async () => ({ stdout, stderr: '' }))
    await assert.rejects(f.runner.run('npm', LIST, f.root, f.output)); assert.deepEqual(await fs.readdir(f.temporary), [])
  }
  const f = await fixture('ordinary', async () => ({ stdout: '{"name":"m1-synthetic-empty-project","version":"1.0.0"}' }))
  await fs.writeFile(path.join(f.root, 'package.json'), '{"name":"m1-synthetic-empty-project","version":"1.0.0","dependencies":{"vue":"3.5.42"}}')
  const strict = await createNpmRunner({ projectRoot: f.root, temporaryRoot: f.temporary, configurationRoot: f.configuration, execute: async () => ({ stdout: '{"name":"m1-synthetic-empty-project","version":"1.0.0"}' }) })
  await assert.rejects(strict.run('npm', LIST, f.root, f.output), /Missing production dependency/)
})
test('执行失败或非零退出拒绝，空用户/global配置且不继承凭据', async () => {
  const f = await fixture('ordinary', async (command, args, options) => {
    assert.equal(command, process.execPath); assert.ok(args[0].endsWith('npm-cli.js')); assert.equal(options.windowsHide, true); assert.equal(options.timeout, 20000)
    assert.equal(options.env.npm_config_offline, 'true'); assert.equal(options.env.NPM_TOKEN, undefined); assert.equal(options.env.CSC_LINK, undefined); assert.equal(options.env.HTTPS_PROXY, undefined)
    assert.equal(await fs.readFile(options.env.npm_config_userconfig, 'utf8'), ''); assert.equal(await fs.readFile(options.env.npm_config_globalconfig, 'utf8'), '')
    throw Object.assign(Error('Synthetic npm failure'), { code: 1 })
  })
  await assert.rejects(f.runner.run('npm', LIST, f.root, f.output), /Synthetic npm failure/); assert.deepEqual(await fs.readdir(f.temporary), [])
})
test('真实config list为只读空配置，不加载用户npm认证配置', async () => {
  const f = await fixture(); await f.runner.run('npm', ['config', 'list'], f.root, f.output)
  assert.ok((await fs.stat(f.output)).size > 0); assert.equal(f.runner.metadata.calls[0].kind, 'config')
})
