const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const semver = require('semver')
const root = path.resolve(__dirname, '..')
async function config(storageMode, command = 'serve') {
  const previous = process.env.VITE_STORAGE_MODE; process.env.VITE_STORAGE_MODE = storageMode
  try { const factory = (await import(pathToFileURL(path.join(root, 'vite.config.mjs')).href)).default; return factory({ command, mode: 'test' }) }
  finally { if (previous === undefined) delete process.env.VITE_STORAGE_MODE; else process.env.VITE_STORAGE_MODE = previous }
}
test('工具链候选安装版本、精确声明、锁文件和官方完整性一致', async () => {
  const declared = JSON.parse(await fs.readFile(path.join(root, 'package.json'))), lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json')))
  assert.equal(semver.satisfies(process.versions.node, declared.engines.node), true)
  for (const name of ['vite', '@vitejs/plugin-vue', 'electron-builder', 'concurrently', 'wait-on', 'cross-env']) {
    const installed = JSON.parse(await fs.readFile(path.join(root, 'node_modules', name, 'package.json'))), entry = lock.packages['node_modules/' + name]
    assert.equal(installed.version, declared.devDependencies[name]); assert.equal(entry.version, installed.version)
    assert.equal(lock.packages[''].devDependencies[name], installed.version); assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//); assert.match(entry.integrity, /^sha512-/)
    assert.equal(semver.satisfies(process.versions.node, installed.engines.node), true)
  }
  const proxies = Object.entries(lock.packages).filter(([file]) => file.endsWith('/global-agent'))
  assert.ok(proxies.length > 0); assert.ok(proxies.every(([, value]) => value.version === '4.1.3'))
  assert.equal(Object.keys(lock.packages).some(file => file.endsWith('/sprintf-js') || file.endsWith('/roarr')), false)
  assert.deepEqual(declared.overrides['@electron/get@3.1.0'], { 'global-agent': '4.1.3' })
  assert.equal(declared.type, undefined, 'Only the Vite config is ESM; Electron remains CommonJS')
  await assert.rejects(fs.access(path.join(root, 'vite.config.js')), { code: 'ENOENT' })
})
test('开发与预览固定回环/严格端口，不转发浏览器私密错误或宽Host/CORS', async () => {
  const value = await config('local')
  for (const server of [value.server, value.preview]) { assert.equal(server.host, '127.0.0.1'); assert.equal(server.strictPort, true); assert.equal(server.open, false); assert.equal(server.cors, false); assert.deepEqual(server.allowedHosts, ['localhost']) }
  assert.equal(value.server.forwardConsole, false); assert.equal(value.publicDir, false)
  assert.deepEqual(value.optimizeDeps.entries, ['index.html'])
  assert.equal(value.server.fs.strict, true); assert.deepEqual(value.server.fs.allow, [root]); assert.equal(value.root, root)
  for (const pattern of ['**/.env', '**/.env.*', '**/.npmrc', '**/.git/**', '**/ui-artifacts/**', '**/dist_*/**', '**/electron/**', '**/scripts/**', '**/package-lock.json']) assert.ok(value.server.fs.deny.includes(pattern))
})
test('local生产CSP仍启用，dev/cloud不误套个人禁止联网策略', async () => {
  const personal = await config('local', 'build'), cloud = await config('cloud', 'build'), dev = await config('local')
  assert.equal(personal.plugins.some(value => value.name === 'personal-production-csp'), true)
  assert.equal(cloud.plugins.some(value => value.name === 'personal-production-csp'), false)
  assert.equal(dev.plugins.some(value => value.name === 'personal-production-csp'), false)
  assert.equal(personal.base, './'); assert.equal(personal.resolve.alias['@'], path.join(root, 'src'))
})
