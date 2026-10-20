// Current-source upgrade proof, not old packaged application or foreground test.
const fs = require('node:fs/promises'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict')
const { matchPreload } = require('./m1-runtime-preload.cjs')
const { _electron } = require(process.env.UI_PLAYWRIGHT_PATH || 'playwright')
const { root, artifacts, sha, artifact, sourceName } = require('./m1-build-gate.cjs')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const { normalizeLearningState } = require('../electron/learning')
const { createDataCoordinator } = require('../electron/data-coordinator')
const { cleanEnvironment } = require('../electron/restore-process')
let app, server, report, reportPath, page, directory, expectedKey, expectedOrigin, activeStage
const requests = []
const persist = () => fs.writeFile(reportPath, JSON.stringify(report, null, 2))
async function dataFiles(profile) {
  let active
  try { active = JSON.parse(await fs.readFile(path.join(profile, 'personal/active.json'))) } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (active) { assert.equal(active.version, 1); assert.match(active.generation, /^[a-f0-9-]{36}$/); assert.equal(active.generation, active.epoch) }
  const base = active ? path.join(profile, 'personal/generations', active.generation) : path.join(profile, 'personal')
  assert.equal(await fs.realpath(base), base)
  return { notes: path.join(base, 'notes.json'), learning: path.join(base, 'learning/learning.json') }
}
async function call(area, operation, value) {
  const reply = await page.evaluate(async args => window.electronAPI[args.area][args.operation](args.value), { area, operation, value })
  assert.equal(reply.ok, true, area + ':' + operation + ' must succeed'); return reply.data
}
async function launch(exe, version, profile, temporary) {
  assert.equal(app, undefined, 'Previous runtime must have exited')
  const env = { ...cleanEnvironment(), NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: profile, M1_RUNTIME_LOOPBACK: expectedOrigin, TEMP: temporary, TMP: temporary }
  app = await _electron.launch({ executablePath: exe, args: [path.join(__dirname, 'm1-current-runtime-entry.cjs'), '--user-data-dir=' + profile], env, timeout: 30000 })
  page = await app.firstWindow(); page.setDefaultTimeout(15000)
  const rendererErrors = []; page.on('pageerror', () => rendererErrors.push('renderer-error'))
  await page.getByRole('heading', { name: '今天，也有新的收获。' }).waitFor()
  const runtime = await app.evaluate(({ app, BrowserWindow, safeStorage }) => ({ pid: process.pid, electron: process.versions.electron, node: process.versions.node, isPackaged: app.isPackaged, userData: app.getPath('userData'), sessionData: app.getPath('sessionData'), encryptionAvailable: safeStorage.isEncryptionAvailable(), windows: BrowserWindow.getAllWindows().map(w => ({ visible: w.isVisible(), focused: w.isFocused() })), modules: globalThis.__m1CurrentRuntimeModules }))
  assert.equal(runtime.electron, version); assert.equal(runtime.isPackaged, false); assert.equal(runtime.encryptionAvailable, true)
  assert.equal(runtime.userData, profile); assert.equal(runtime.sessionData, profile); assert.equal(runtime.windows.length, 1)
  assert.deepEqual(runtime.windows, [{ visible: false, focused: false }]); assert.ok(runtime.modules.includes(path.join(root, 'electron/main.js')))
  activeStage = { ...runtime, rendererErrors, exited: false, preloadScripts: [] }
  const cdp = await app.context().newCDPSession(page), scripts = [], expectedPreload = path.join(root, 'electron/preload.js')
  cdp.on('Debugger.scriptParsed', script => { assert.ok(scripts.length < 2000); scripts.push(script) })
  try {
    await cdp.send('Debugger.enable')
    for (const script of scripts) {
      if (script.url && !/preload\.js$/.test(script.url)) continue
      const source = await cdp.send('Debugger.getScriptSource', { scriptId: script.scriptId })
      const evidence = matchPreload({ source: source.scriptSource, url: script.url, version, expectedPath: expectedPreload, expectedBytes: await fs.readFile(expectedPreload) })
      if (evidence) { assert.equal(evidence.sourceHash, report.sourceHashes['electron/preload.js']); activeStage.preloadScripts.push(evidence) }
    }
    if (!activeStage.preloadScripts.length) {
      report.preloadDiagnostics = { runtime: version, scripts: scripts.map(s => ({ url: s.url, context: s.executionContextId })) }
      await persist()
    }
    assert.ok(activeStage.preloadScripts.length > 0, 'Actual preload execution must be observed')
  } finally { await cdp.detach() }
  return activeStage
}
async function close() {
  if (!app) return
  const current = app, child = current.process(), stage = activeStage
  const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve({ code: child.exitCode, signal: child.signalCode }) : new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
  await current.evaluate(({ app, BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); app.quit() })
  let timer
  const exit = await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Owned runtime exit not confirmed')), 15000) })]).finally(() => clearTimeout(timer))
  await current.close(); app = undefined; activeStage = undefined
  assert.equal(exit.code, 0); assert.equal(exit.signal, null)
  if (stage) { stage.exit = exit; stage.exited = true; assert.deepEqual(stage.rendererErrors, []) }
}
async function stageNetwork(stage, accepted) {
  stage.network = await app.evaluate(() => globalThis.__m1CurrentRuntimeNetwork)
  stage.backgroundEvents = await app.evaluate(() => globalThis.__m1BackgroundEvents)
  assert.equal(stage.network.accepted, accepted); assert.equal(stage.network.denied, 0); assert.equal(stage.network.rendererBlocked, 0)
  assert.deepEqual(stage.backgroundEvents, [])
}
async function main() {
  const quick = process.argv.length === 3 && process.argv[2] === '--quick'; assert.ok(process.argv.length === 2 || quick)
  const selected = await loadCandidate(['--candidate', path.join(artifacts, 'm1-directory-candidate-wVT47P/report.json')])
  const baseline = await artifact(path.join(artifacts, 'm1-runtime-baseline-jbN9yf/snapshot.json')), old = JSON.parse(baseline.bytes)
  assert.equal(old.version, '30.5.1'); assert.equal(old.completed, true)
  assert.equal(old.runtime, path.join(path.dirname(baseline.path), 'electron/dist/electron.exe')); assert.equal(await fs.realpath(old.runtime), old.runtime)
  const oldHash = 'bc1afa588af303fce744a2965036765136b26bc5e9dacab6a35188973463ea7f'
  assert.equal(old.hashes['electron/dist/electron.exe'], oldHash); assert.equal(sha(await fs.readFile(old.runtime)), oldHash)
  const newRuntime = path.join(root, 'node_modules/electron/dist/electron.exe'), newHash = selected.candidate.runtime.originalExe.sha256
  assert.equal(sha(await fs.readFile(newRuntime)), newHash)
  directory = await fs.mkdtemp(path.join(artifacts, 'm1-current-runtime-')); reportPath = path.join(directory, 'report.json')
  report = { protocol: 'm1-current-runtime/1', testedAt: new Date().toISOString(), scope: 'Hidden current source in Electron30/44, synthetic actual safeStorage keys and loopback auth, not formal old/new EXE, native/tray, cross-machine credentials or real provider', passed: false, completed: false, m1Passed: false, m1_1Passed: false, visibleStarts: 0, quick, provenance: selected.provenance, candidatePath: selected.staticPath, candidateHash: sha(selected.staticBytes), oldRuntime: old.runtime, oldRuntimeHash: oldHash, baselineHash: baseline.sha256, newRuntime, newRuntimeHash: newHash, sourceHashAlgorithm: 'sha256-bytes', sourceHashes: { ...selected.currentSourceHashes }, cases: [] }
  for (const file of ['scripts/m1-current-runtime-entry.cjs', 'scripts/m1-current-runtime-check.cjs', 'scripts/m1-runtime-preload.cjs', 'scripts/m1-runtime-preload.test.cjs']) report.sourceHashes[file] = sha(await fs.readFile(path.join(root, file)))
  await persist()
  server = http.createServer(async (req, res) => {
    let accepted = false, total = 0, parts = []
    try {
      for await (const part of req) { total += part.length; if (total > 16384) throw Error('Bounded fixture body exceeded'); parts.push(part) }
      const body = JSON.parse(Buffer.concat(parts)), input = JSON.parse(body.messages[1].content)
      accepted = req.method === 'POST' && req.url === '/v1/chat/completions' && req.headers.authorization === 'Bearer ' + expectedKey && body.model === 'synthetic-local' && input.action === 'connection_test'
    } catch { /* Record rejection without retaining private request text. */ }
    requests.push({ accepted, method: req.method, pathMatches: req.url === '/v1/chat/completions' })
    res.setHeader('Content-Type', 'application/json'); res.statusCode = accepted ? 200 : 401
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }], usage: { total_tokens: 1 } }))
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) }); expectedOrigin = 'http://127.0.0.1:' + server.address().port
  const config = { baseUrl: expectedOrigin + '/v1', model: 'synthetic-local', maxTokens: 1024, temperature: 0.2, timeoutMs: 15000 }
  const groups = quick ? [['ordinary', 101, 2, false]] : [['ordinary', 101, 2, false], ['中文 空格', 202, 1, false], ["特殊 & 单引号 ' 目录", 303, 2, true]]
  for (const [name, seed, version, generation] of groups) {
    const profile = path.join(directory, name), temporary = path.join(directory, 'tmp-' + seed), pair = makeCorpus({ scale: 'small', seed })
    await fs.mkdir(path.join(profile, 'personal/learning'), { recursive: true }); await fs.mkdir(temporary)
    if (version === 1) { pair.learning.version = 1; delete pair.learning.revision; for (const task of pair.learning.tasks) { delete task.fields; delete task.userFields; delete task.actionVerified } }
    await fs.writeFile(path.join(profile, 'personal/notes.json'), JSON.stringify(pair.notes)); await fs.writeFile(path.join(profile, 'personal/learning/learning.json'), JSON.stringify(pair.learning))
    if (generation) {
      const coordinator = await createDataCoordinator(path.join(profile, 'personal'))
      await coordinator.withMaintenance(coordinator.session(), async ({ repository, assertCurrent }) => {
        const expected = await repository.initializeLegacy(), staged = await repository.stage(pair, { kind: 'migration' })
        assert.equal((await repository.commit(staged.token, { expected, assertCurrent })).committed, true)
      })
    }
    const files = await dataFiles(profile), notesHash = sha(await fs.readFile(files.notes)), rawInitialLearning = sha(await fs.readFile(files.learning)), expectedTasks = digest(normalizeLearningState(pair.learning).tasks.map(task => ({ ...task, stale: false, imported: false })))
    const c = { name, seed, initialLearningVersion: version, activeGeneration: generation, profile, files, notesHash, expectedTasks, stages: [], initialReadOnly: false }; report.inFlight = { profile, stage: 0 }; await persist()
    expectedKey = 'SYNTHETIC_LOCAL_RUNTIME_KEY_A_' + seed
    let stage = await launch(old.runtime, '30.5.1', profile, temporary); c.stages.push(stage)
    assert.equal(digest((await call('learning', 'getState')).tasks), expectedTasks, 'Initial public task fields, including stale/imported decorations')
    assert.equal(sha(await fs.readFile(files.learning)), rawInitialLearning); assert.equal(sha(await fs.readFile(files.notes)), notesHash); c.initialReadOnly = true
    await call('learning', 'saveConfig', { ...config, apiKey: expectedKey }); await call('learning', 'testConnection')
    let raw = await fs.readFile(files.learning, 'utf8'); assert.ok(JSON.parse(raw).config.encryptedKey); assert.equal(raw.includes(expectedKey), false)
    await stageNetwork(stage, 1); await close()
    report.inFlight.stage = 1; await persist(); const beforeNew = sha(await fs.readFile(files.learning))
    stage = await launch(newRuntime, '44.8.0', profile, temporary); c.stages.push(stage)
    assert.equal(digest((await call('learning', 'getState')).tasks), expectedTasks); assert.equal(sha(await fs.readFile(files.learning)), beforeNew)
    assert.equal(sha(await fs.readFile(files.notes)), notesHash); await call('learning', 'testConnection')
    expectedKey = 'SYNTHETIC_LOCAL_RUNTIME_KEY_B_' + seed; await call('learning', 'saveConfig', { ...config, apiKey: expectedKey })
    raw = await fs.readFile(files.learning, 'utf8'); assert.ok(JSON.parse(raw).config.encryptedKey); assert.equal(raw.includes(expectedKey), false)
    await stageNetwork(stage, 1); await close()
    report.inFlight.stage = 2; await persist()
    stage = await launch(old.runtime, '30.5.1', profile, temporary); c.stages.push(stage)
    assert.equal(digest((await call('learning', 'getState')).tasks), expectedTasks); await call('learning', 'testConnection'); await stageNetwork(stage, 1); await close()
    const fixture = JSON.parse(await fs.readFile(files.learning)); fixture.config.encryptedKey = Buffer.from('not-a-valid-dpapi-blob').toString('base64')
    await fs.writeFile(files.learning, JSON.stringify(fixture)); c.invalidFileHash = sha(await fs.readFile(files.learning)); c.invalidCipherHash = sha(fixture.config.encryptedKey)
    report.inFlight.stage = 3; await persist()
    stage = await launch(newRuntime, '44.8.0', profile, temporary); c.stages.push(stage)
    const beforeCalls = requests.length, invalid = await page.evaluate(() => window.electronAPI.learning.testConnection())
    assert.equal(invalid.ok, false); assert.match(invalid.error, /无法解密/); assert.equal(requests.length, beforeCalls)
    assert.equal(JSON.parse(await fs.readFile(files.learning)).config.encryptedKey, fixture.config.encryptedKey)
    assert.equal(sha(await fs.readFile(files.notes)), notesHash); assert.equal(digest((await call('learning', 'getState')).tasks), expectedTasks)
    await stageNetwork(stage, 0); await close()
    c.finalLearningHash = sha(await fs.readFile(files.learning)); c.invalidKeyPreserved = true; c.notesUnchanged = true; c.taskFieldsPreserved = true
    assert.equal(new Set(c.stages.map(s => s.pid)).size, 4)
    for (const s of c.stages) for (const file of s.modules) { const relative = path.relative(root, file).split(path.sep).join('/'); sourceName(relative); assert.equal(sha(await fs.readFile(file)), report.sourceHashes[relative], 'Unregistered loaded module') }
    report.cases.push(c); delete report.inFlight; await persist(); console.log(JSON.stringify({ reportPath, cases: report.cases.length, expected: groups.length, visibleStarts: 0 }))
  }
  assert.equal(requests.length, groups.length * 3); assert.ok(requests.every(r => r.accepted && r.pathMatches && r.method === 'POST'))
  for (const [file, hash] of Object.entries(report.sourceHashes)) assert.equal(sha(await fs.readFile(path.join(root, file))), hash)
  await loadCandidate(['--candidate', selected.staticPath]); assert.equal(sha(await fs.readFile(old.runtime)), oldHash); assert.equal(sha(await fs.readFile(newRuntime)), newHash)
  report.requests = requests; report.formalAndRuntimeUnchanged = true; report.completed = true; report.passed = report.cases.length === groups.length; await persist()
  console.log(JSON.stringify({ reportPath, passed: report.passed, cases: report.cases.length, requests: requests.length, visibleStarts: 0 }))
}
main().catch(async error => {
  process.exitCode = 1; console.error('Current runtime acceptance failed: ' + error.message)
  if (report) { report.error = error.message; await persist(); console.log(JSON.stringify({ reportPath, passed: false })) }
}).finally(async () => {
  if (app) { try { await close() } catch { const owned = app?.process(); if (owned && owned.exitCode === null && owned.signalCode === null) owned.kill('SIGKILL') } }
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
})
