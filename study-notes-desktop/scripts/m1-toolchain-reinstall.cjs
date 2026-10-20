// Offline clean-install evidence, isolated from working dependencies and user data.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const { cleanEnvironment } = require('../electron/restore-process')
const { PATCH } = require('./m1-toolchain-prepare.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
let directory, report, reportPath
async function run(name, command, args, env) {
  const logPath = path.join(directory, name + '.log'), output = await fs.open(logPath, 'wx')
  let tail = '', writing = Promise.resolve()
  try {
    const child = spawn(command, args, { cwd: directory, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    report.inFlight = { name, pid: child.pid }; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    await new Promise((resolve, reject) => {
      for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => {
        tail = (tail + bytes).slice(-1024 * 1024)
        writing = writing.then(() => output.write(bytes)); writing.catch(reject)
      })
      child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(Error(name + ' exited ' + code + '; inspect retained log')))
    })
    await writing
  } finally { await output.close() }
  report.steps.push({ name, logPath, passed: true }); delete report.inFlight
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ reportPath, completed: name }))
  return tail
}
async function main() {
  assert.equal(process.platform, 'win32', 'This clean-install proof is scoped to Windows')
  await fs.mkdir(artifacts, { recursive: true }); directory = await fs.mkdtemp(path.join(artifacts, 'm1-toolchain-reinstall-'))
  reportPath = path.join(directory, 'report.json')
  report = { protocol: 'm1-toolchain-reinstall/1', testedAt: new Date().toISOString(), node: process.versions.node, scope: 'Offline Windows clean dependency install with reviewed lifecycle scripts; no Electron binary download, windows or packaged acceptance', passed: false, completed: false, sourceHashes: {}, steps: [] }
  const files = ['package.json', 'package-lock.json', 'scripts/m1-toolchain-prepare.cjs', 'scripts/m1-toolchain-prepare.test.cjs', 'scripts/m1-toolchain-identity.test.cjs', 'scripts/m1-toolchain-download.test.cjs', 'scripts/m1-toolchain-download-child.cjs', 'scripts/m1-toolchain-archive.test.cjs', 'electron/restore-process.js']
  for (const file of files) {
    const bytes = await fs.readFile(path.join(root, file)); report.sourceHashes[file] = sha(bytes)
    await fs.mkdir(path.dirname(path.join(directory, file)), { recursive: true }); await fs.writeFile(path.join(directory, file), bytes, { flag: 'wx' })
  }
  report.sourceHashes['scripts/m1-toolchain-reinstall.cjs'] = sha(await fs.readFile(__filename))
  await fs.mkdir(path.join(directory, 'ui-artifacts')); await fs.mkdir(path.join(directory, 'tmp'))
  await fs.writeFile(path.join(directory, 'empty-user.npmrc'), '', { flag: 'wx' }); await fs.writeFile(path.join(directory, 'empty-global.npmrc'), '', { flag: 'wx' })
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  assert.ok((await fs.lstat(npmCli)).isFile()); report.npmCliHash = sha(await fs.readFile(npmCli))
  const localAppData = process.env.LOCALAPPDATA; assert.ok(localAppData && path.isAbsolute(localAppData))
  const cache = path.join(localAppData, 'npm-cache'); assert.ok((await fs.stat(cache)).isDirectory())
  const env = { ...cleanEnvironment(), NODE_ENV: 'test', TEMP: path.join(directory, 'tmp'), TMP: path.join(directory, 'tmp'), npm_config_cache: cache, npm_config_userconfig: path.join(directory, 'empty-user.npmrc'), npm_config_globalconfig: path.join(directory, 'empty-global.npmrc'), npm_config_registry: 'https://registry.npmjs.org', npm_config_update_notifier: 'false', ELECTRON_SKIP_BINARY_DOWNLOAD: '1' }
  const installed = await run('npm-ci', process.execPath, [npmCli, 'ci', '--offline', '--no-audit', '--no-fund', '--foreground-scripts'], env)
  assert.match(installed, /"status":"prepared"/)
  const target = path.join(directory, 'node_modules/builder-util-runtime/out/httpExecutor.js')
  assert.equal(sha(await fs.readFile(target)), PATCH.afterHash)
  const locked = JSON.parse(await fs.readFile(path.join(directory, 'package-lock.json')))
  for (const name of ['vite', '@vitejs/plugin-vue', 'electron-builder', 'concurrently', 'wait-on', 'cross-env', 'electron']) {
    const packageFile = path.join(directory, 'node_modules', name, 'package.json'), value = JSON.parse(await fs.readFile(packageFile))
    assert.equal(value.version, locked.packages['node_modules/' + name].version)
    assert.equal(await fs.realpath(packageFile), packageFile)
  }
  const repeated = await run('postinstall-repeat', process.execPath, [npmCli, 'run', 'postinstall', '--offline'], env)
  assert.match(repeated, /"status":"already-prepared"/)
  await run('vite-version', process.execPath, ['node_modules/vite/bin/vite.js', '--version'], env)
  await run('builder-version', process.execPath, ['node_modules/electron-builder/cli.js', '--version'], env)
  const tests = await run('isolated-regressions', process.execPath, ['--test', '--test-reporter=tap', 'scripts/m1-toolchain-prepare.test.cjs', 'scripts/m1-toolchain-identity.test.cjs', 'scripts/m1-toolchain-download.test.cjs', 'scripts/m1-toolchain-archive.test.cjs'], env)
  for (const expected of ['tests 17', 'pass 17', 'fail 0', 'cancelled 0', 'skipped 0', 'todo 0']) assert.match(tests, new RegExp('^# ' + expected + '\\r?$', 'm'))
  for (const file of files) {
    assert.equal(sha(await fs.readFile(path.join(root, file))), report.sourceHashes[file], 'Working source changed')
    assert.equal(sha(await fs.readFile(path.join(directory, file))), report.sourceHashes[file], 'Copied source/lock changed')
  }
  assert.equal(sha(await fs.readFile(__filename)), report.sourceHashes['scripts/m1-toolchain-reinstall.cjs'])
  report.patch = { firstInstall: 'prepared', repeated: 'already-prepared', publishedHash: PATCH.beforeHash, preparedHash: PATCH.afterHash }
  report.testCount = 17; report.completed = true; report.passed = true
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: true }))
}
main().catch(async error => { console.error(error.message); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } })
