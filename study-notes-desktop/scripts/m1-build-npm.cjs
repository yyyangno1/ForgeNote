// Reviewed Windows build adapter: real npm CLI, argument arrays, no shell.
// Excluded from the application. Does not modify third-party installed files.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const assert = require('node:assert/strict')
const { cleanEnvironment } = require('../electron/restore-process')
const LIST = Object.freeze(['list', '-a', '--include', 'prod', '--include', 'optional', '--omit', 'dev', '--json', '--long', '--silent', '--loglevel=error'])
const COLLECTOR_HASH = '490b05e03bb2276dea3e965213cb15d088fea796db733c995b1e4a8d67b814c3'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const inside = (parent, file) => { const relative = path.relative(parent, file); return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) }
async function createNpmRunner({ projectRoot, temporaryRoot, configurationRoot, execute = promisify(execFile) }) {
  const artifacts = path.resolve(__dirname, '../ui-artifacts')
  const root = path.resolve(projectRoot), temporary = path.resolve(temporaryRoot), configuration = path.resolve(configurationRoot)
  assert.ok(root === path.dirname(artifacts) || inside(artifacts, root))
  for (const directory of [temporary, configuration]) { assert.ok(inside(artifacts, directory)); assert.equal(await fs.realpath(directory), directory) }
  assert.equal(await fs.realpath(root), root)
  try { await fs.access(path.join(root, '.npmrc')); throw Error('Project npm configuration needs separate review') } catch (error) { if (error.code !== 'ENOENT') throw error }
  const cli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  assert.ok((await fs.lstat(cli)).isFile())
  const packageJSON = JSON.parse(await fs.readFile(path.join(root, 'package.json')))
  for (const kind of ['user', 'global']) {
    const file = path.join(configuration, kind + '.npmrc')
    try { await fs.writeFile(file, '', { flag: 'wx' }) } catch (error) { if (error.code !== 'EEXIST') throw error }
    const stat = await fs.lstat(file); assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size === 0)
  }
  const env = { ...cleanEnvironment(), TEMP: temporary, TMP: temporary, npm_config_userconfig: path.join(configuration, 'user.npmrc'), npm_config_globalconfig: path.join(configuration, 'global.npmrc'), npm_config_cache: path.join(configuration, 'npm-cache'), npm_config_registry: 'https://registry.npmjs.org', npm_config_offline: 'true', npm_config_update_notifier: 'false' }
  const metadata = { npmCliHash: sha(await fs.readFile(cli)), calls: [] }
  async function run(command, args, cwd, output) {
    assert.ok(typeof command === 'string' && /^npm(?:\.cmd|\.exe)?$/i.test(path.basename(command)), 'Only the npm collector command is accepted')
    const listing = Array.isArray(args) && JSON.stringify(args) === JSON.stringify(LIST)
    assert.ok(listing || JSON.stringify(args) === JSON.stringify(['config', 'list']), 'Unreviewed npm arguments refused')
    assert.equal(path.resolve(cwd), root, 'Unexpected collector working directory')
    const destination = path.resolve(output); assert.ok(inside(temporary, destination), 'Output must stay inside this build temp root')
    const parent = await fs.realpath(path.dirname(destination)); assert.ok(parent === temporary || inside(temporary, parent))
    try { const stat = await fs.lstat(destination); assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1) } catch (error) { if (error.code !== 'ENOENT') throw error }
    const value = await execute(process.execPath, [cli, ...args], { cwd: root, env, windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 16 * 1024 * 1024 })
    assert.ok(value && typeof value.stdout === 'string' && Buffer.byteLength(value.stdout) <= 16 * 1024 * 1024)
    if (listing) {
      const tree = JSON.parse(value.stdout)
      assert.ok(tree && typeof tree === 'object' && !Array.isArray(tree)); assert.equal(tree.name, packageJSON.name); assert.equal(tree.version, packageJSON.version)
      for (const name of Object.keys(packageJSON.dependencies || {})) assert.ok(tree.dependencies?.[name]?.version, 'Missing production dependency: ' + name)
    }
    await fs.writeFile(destination, value.stdout)
    metadata.calls.push({ kind: listing ? 'production-list' : 'config', stdoutBytes: Buffer.byteLength(value.stdout), stderrBytes: Buffer.byteLength(value.stderr || ''), exitCode: 0 })
  }
  return { run, metadata }
}
async function installNpmCollectorAdapter(options) {
  assert.equal(require('app-builder-lib/package.json').version, '26.15.3')
  const implementation = require.resolve('app-builder-lib/out/node-module-collector/nodeModulesCollector')
  assert.equal(sha(await fs.readFile(implementation)), COLLECTOR_HASH, 'Collector changed; adapter needs review')
  const runner = await createNpmRunner(options)
  const { NpmNodeModulesCollector } = require('app-builder-lib/out/node-module-collector/npmNodeModulesCollector')
  assert.equal(Object.hasOwn(NpmNodeModulesCollector.prototype, 'streamCollectorCommandToFile'), false)
  NpmNodeModulesCollector.prototype.streamCollectorCommandToFile = runner.run
  return { ...runner.metadata, collectorHash: COLLECTOR_HASH }
}
module.exports = { createNpmRunner, installNpmCollectorAdapter, LIST, COLLECTOR_HASH }
