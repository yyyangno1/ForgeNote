// Builds and inspects an isolated directory candidate, never launches its exe.
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { cleanEnvironment } = require('../electron/restore-process')
const { prepareToolchain } = require('./m1-toolchain-prepare.cjs')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const formal = path.join(root, 'dist_guarded/win-unpacked/resources/app.asar')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const within = (parent, child) => { const relative = path.relative(parent, child); return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) }
let report, reportPath
function archiveEntryPath(item) {
  assert.ok(typeof item === 'string' && item.length > 0)
  const logical = item.replace(/^[/\\]+/, '').replaceAll('\\', '/')
  assert.ok(logical && !logical.includes(':') && !logical.split('/').some(part => !part || part === '.' || part === '..'))
  return { logical, native: logical.split('/').join(path.sep) }
}
async function fileState(file) { const stat = await fs.lstat(file); assert.ok(stat.isFile() && !stat.isSymbolicLink()); return { sha256: sha(await fs.readFile(file)), size: stat.size, mtimeMs: stat.mtimeMs } }
async function verifySources(hashes) { for (const [file, expected] of Object.entries(hashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), expected, 'Source changed: ' + file) }
async function noNativeProduction(lock) {
  let inspected = 0
  async function walk(directory) {
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      if (item.name === 'node_modules') continue // Each nested locked production package is checked separately.
      assert.equal(item.isSymbolicLink(), false, 'No unexpected production dependency aliases')
      if (item.isDirectory()) await walk(path.join(directory, item.name))
      else if (item.isFile()) { assert.equal(item.name.endsWith('.node'), false, 'Native production dependency needs explicit rebuild review'); inspected++ }
    }
  }
  const scripts = []
  for (const [relative, value] of Object.entries(lock.packages)) if (relative && !value.dev) {
    const directory = path.join(root, relative)
    try { await fs.access(directory) } catch (error) { if (error.code === 'ENOENT' && value.optional) continue; throw error }
    if (value.hasInstallScript) scripts.push(relative)
    await walk(directory)
  }
  assert.deepEqual(scripts, ['node_modules/vue-demi'])
  const vue = JSON.parse(await fs.readFile(path.join(root, 'node_modules/vue-demi/package.json')))
  assert.equal(vue.version, '0.14.10'); assert.equal(vue.scripts.postinstall, 'node -e "try{require(\'./scripts/postinstall.js\')}catch(e){}"')
  return { inspectedFiles: inspected, nativeBindings: 0, reviewedJavascriptLifecycleOnly: scripts }
}
async function child(output) {
  assert.ok(within(artifacts, output)); assert.equal(await fs.realpath(output), output)
  assert.equal(path.basename(output).startsWith('m1-directory-candidate-'), true)
  assert.deepEqual(await fs.readdir(path.join(output, 'package')), [])
  await prepareToolchain()
  // Builder's own tools must not inherit the ability to pop console windows.
  const subprocess = require('node:child_process'), originalSpawn = subprocess.spawn
  const tools = []
  subprocess.spawn = (command, args, options) => { tools.push(path.basename(command)); return originalSpawn(command, args, { ...options, windowsHide: true }) }
  const { installNpmCollectorAdapter } = require('./m1-build-npm.cjs')
  const npm = await installNpmCollectorAdapter({ projectRoot: root, temporaryRoot: path.join(output, 'tmp'), configurationRoot: path.join(output, 'config') })
  const { build, Platform } = require('electron-builder'), { Arch } = require('builder-util')
  await build({ projectDir: root, targets: Platform.WINDOWS.createTarget('dir', Arch.x64), publish: 'never', config: {
    directories: { output: path.join(output, 'package') }, electronDist: path.join(root, 'node_modules/electron/dist'), electronVersion: '44.8.0', npmRebuild: false,
    win: { signAndEditExecutable: false }, forceCodeSigning: false
  } })
  assert.ok((await fs.lstat(path.join(output, 'package/win-unpacked/resources/app.asar'))).isFile())
  assert.ok(npm.calls.some(call => call.kind === 'production-list'))
  await fs.writeFile(path.join(output, 'build-complete.json'), JSON.stringify({ completed: true, npm, tools }, null, 2), { flag: 'wx' })
}
async function main() {
  assert.equal(process.platform, 'win32'); assert.equal(process.arch, 'x64')
  const arguments_ = process.argv.slice(2)
  let requestedGate
  const gateIndex = arguments_.indexOf('--gate')
  if (gateIndex !== -1) { assert.equal(gateIndex, arguments_.length - 2); requestedGate = path.resolve(arguments_[gateIndex + 1]); arguments_.splice(gateIndex, 2) }
  let construction, constructionPath, constructionHash
  if (arguments_.length) {
    assert.equal(arguments_[0], '--inspect'); assert.equal(arguments_.length, 2)
    constructionPath = path.resolve(arguments_[1]); assert.ok(within(artifacts, constructionPath)); assert.equal(await fs.realpath(constructionPath), constructionPath)
    assert.equal(path.basename(constructionPath), 'report.json'); assert.ok(path.basename(path.dirname(constructionPath)).startsWith('m1-directory-candidate-'))
    const bytes = await fs.readFile(constructionPath); constructionHash = sha(bytes); construction = JSON.parse(bytes)
    assert.equal(construction.directory, path.dirname(constructionPath)); assert.equal(construction.buildReceipt?.completed, true)
  }
  const gatePath = requestedGate || path.join(artifacts, 'm1-toolchain-acceptance-TyVzVI/report.json')
  const gate = requestedGate ? await require('./m1-build-gate.cjs').loadGate(gatePath) : JSON.parse(await fs.readFile(gatePath))
  assert.equal(gate.passed, true); assert.equal(gate.audits.all, 0); assert.equal(gate.audits.production, 0)
  await verifySources(gate.sourceHashes); await prepareToolchain()
  const declared = JSON.parse(await fs.readFile(path.join(root, 'package.json'))), lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json')))
  assert.equal((await fs.readFile(path.join(root, 'node_modules/electron/dist/version'), 'utf8')).trim(), '44.8.0')
  const nativeReview = await noNativeProduction(lock)
  if (construction) assert.deepEqual(construction.sourceHashes, gate.sourceHashes)
  const directory = await fs.mkdtemp(path.join(artifacts, construction ? 'm1-candidate-inspection-' : 'm1-directory-candidate-'))
  const packageDirectory = construction ? construction.directory : directory
  await fs.mkdir(path.join(directory, 'package')); await fs.mkdir(path.join(directory, 'tmp')); await fs.mkdir(path.join(directory, 'cache')); await fs.mkdir(path.join(directory, 'config'))
  reportPath = path.join(directory, 'report.json')
  report = { protocol: 'm1-directory-candidate/1', testedAt: new Date().toISOString(), scope: 'Static Windows x64 directory build and byte provenance only; no exe launch, ASAR execution, native UI or M1 acceptance', passed: false, completed: false, m1Passed: false, directory, gatePath, sourceHashAlgorithm: 'sha256-bytes', sourceHashes: gate.sourceHashes, builderScriptHash: sha(await fs.readFile(__filename)), npmAdapterHash: sha(await fs.readFile(path.join(__dirname, 'm1-build-npm.cjs'))), provenanceScriptHash: sha(await fs.readFile(path.join(__dirname, 'm1-package-provenance.cjs'))), nativeReview, formalBefore: await fileState(formal) }
  report.runtimeVerifierHash = sha(await fs.readFile(path.join(__dirname, 'm1-runtime-provenance.cjs')))
  report.packageDirectory = packageDirectory
  if (construction) {
    assert.deepEqual(report.formalBefore, construction.formalBefore)
    report.construction = { reportPath: constructionPath, reportHash: constructionHash, builderScriptHash: construction.builderScriptHash, originalFailure: construction.error, unchangedCandidateReinspection: true }
  }
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  const env = { ...cleanEnvironment(), TEMP: path.join(directory, 'tmp'), TMP: path.join(directory, 'tmp'), ELECTRON_BUILDER_CACHE: path.join(directory, 'cache'), CSC_IDENTITY_AUTO_DISCOVERY: 'false', CI: 'true' }
  if (!construction) {
    const log = await fs.open(path.join(directory, 'build.log'), 'wx'); let writing = Promise.resolve()
    try {
    const process = spawn(global.process.execPath, [__filename, '--child', directory], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    report.inFlight = { nodeBuilderPid: process.pid }; await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
    await new Promise((resolve, reject) => {
      for (const stream of [process.stdout, process.stderr]) stream.on('data', bytes => { writing = writing.then(() => log.write(bytes)); writing.catch(reject) })
      process.once('error', reject); process.once('close', code => code === 0 ? resolve() : reject(Error('Isolated directory build exited ' + code + '; inspect build.log')))
    }); await writing
    } finally { await log.close() }
  }
  delete report.inFlight
  report.buildReceipt = JSON.parse(await fs.readFile(path.join(packageDirectory, 'build-complete.json')))
  assert.equal(report.buildReceipt.completed, true)
  if (construction) assert.deepEqual(report.buildReceipt, construction.buildReceipt)
  const unpacked = path.join(packageDirectory, 'package/win-unpacked'), asar = path.join(unpacked, 'resources/app.asar')
  const archive = require('@electron/asar'), names = archive.listPackage(asar), manifest = [], seen = new Set()
  const production = await require('./m1-package-provenance.cjs').createProductionVerifier(root, lock)
  for (const item of names) {
    const { logical: file, native } = archiveEntryPath(item)
    const stat = archive.statFile(asar, native, false); assert.equal(stat.link, undefined, 'No archive aliases')
    if (stat.files) continue
    if (!file.startsWith('node_modules/')) assert.ok(file === 'package.json' || file === 'build/icon.png' || file.startsWith('electron/') || file.startsWith('dist/'), 'Unexpected application file: ' + file)
    const bytes = archive.extractFile(asar, native); seen.add(file)
    if (file.startsWith('node_modules/')) await production.verify(archive, asar, file, bytes)
    manifest.push({ file, size: bytes.length, sha256: sha(bytes), unpacked: stat.unpacked === true })
    if (file.startsWith('electron/') || file.startsWith('dist/') || file === 'build/icon.png') assert.equal(sha(bytes), gate.sourceHashes[file], 'Package source mismatch: ' + file)
  }
  const required = Object.keys(gate.sourceHashes).filter(file => file.startsWith('electron/') || file.startsWith('dist/') || file === 'build/icon.png')
  for (const file of required) assert.ok(seen.has(file), 'Package missing: ' + file)
  const packagedMetadata = JSON.parse(archive.extractFile(asar, 'package.json'))
  assert.equal(packagedMetadata.main, 'electron/main.js'); assert.equal(packagedMetadata.version, declared.version)
  const exe = path.join(unpacked, declared.build.productName + '.exe')
  report.runtime = { version: '44.8.0', originalExe: await fileState(path.join(root, 'node_modules/electron/dist/electron.exe')), candidateExe: await fileState(exe) }
  const resourceNames = (await fs.readdir(path.join(unpacked, 'resources'))).filter(file => file.endsWith('.asar')).sort()
  const originalResources = path.join(root, 'node_modules/electron/dist/resources')
  assert.deepEqual(resourceNames, [...(await fs.readdir(originalResources)).filter(file => file.endsWith('.asar')), 'app.asar'].sort())
  const bindings = []
  for (const name of resourceNames) {
    const candidate = path.join(unpacked, 'resources', name)
    if (name !== 'app.asar') assert.equal(sha(await fs.readFile(candidate)), sha(await fs.readFile(path.join(originalResources, name))), 'Runtime auxiliary archive changed')
    bindings.push({ file: path.win32.join('resources', name), alg: 'SHA256', value: sha(archive.getRawHeader(candidate).headerString) })
  }
  report.runtime.reviewedTransformation = require('./m1-runtime-provenance.cjs').verifyRuntime(await fs.readFile(path.join(root, 'node_modules/electron/dist/electron.exe')), await fs.readFile(exe), bindings)
  report.formalAfter = await fileState(formal); assert.deepEqual(report.formalAfter, report.formalBefore)
  await verifySources(report.sourceHashes); assert.equal(sha(await fs.readFile(__filename)), report.builderScriptHash)
  assert.equal(sha(await fs.readFile(path.join(__dirname, 'm1-build-npm.cjs'))), report.npmAdapterHash)
  assert.equal(sha(await fs.readFile(path.join(__dirname, 'm1-package-provenance.cjs'))), report.provenanceScriptHash)
  assert.equal(sha(await fs.readFile(path.join(__dirname, 'm1-runtime-provenance.cjs'))), report.runtimeVerifierHash)
  if (construction) assert.equal(sha(await fs.readFile(constructionPath)), constructionHash, 'Original failed report must remain unchanged')
  await fs.writeFile(path.join(directory, 'asar-manifest.json'), JSON.stringify(manifest, null, 2))
  report.asar = { path: asar, ...await fileState(asar), files: manifest.length, requiredSourceFiles: required.length, unpackedFiles: manifest.filter(value => value.unpacked).length }
  report.productionPackages = production.summary()
  report.passed = true; report.completed = true
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: true, asar, files: manifest.length }))
}
if (require.main === module) {
  const execution = process.argv[2] === '--child' && process.argv.length === 4 ? () => child(path.resolve(process.argv[3])) : main
  execution().catch(async error => { console.error(error.message); process.exitCode = 1; if (report) { report.error = error.message; report.formalAfter = await fileState(formal).catch(() => null); await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } })
}
module.exports = { archiveEntryPath }
