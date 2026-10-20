// Fixed-purpose, isolated restore process. Never imports Electron renderer APIs.
const { performance } = require('node:perf_hooks')
const v8 = require('node:v8')
const { parentPort: threadPort } = require('node:worker_threads')
const fs = require('node:fs/promises')
const path = require('node:path')
const { loadBackupInput, readBounded } = require('./restore-input')
const { digest } = require('./learning-policy')
const { prepareRestoreCandidate } = require('./restore-candidate')
const { createGenerationRepository } = require('./generation-store')
const { LocalDataError } = require('./local-store')
const port = threadPort || process.parentPort
const send = packet => { if (port) port.postMessage(packet); else if (process.connected) process.send(packet) }
const listen = callback => threadPort ? threadPort.on('message', callback) : port ? port.on('message', event => callback(event.data)) : process.on('message', callback)
let nonce, state = 'boot', candidate, selected, fingerprint, identity, root, rootPointer, closed = false, requestId = 0, lastParent = performance.now()
const permits = new Map()
const fail = code => { const error = new LocalDataError(code); error.code = code; throw error }
function check() { if (closed) fail('CANCELLED') }
function memory() {
  const usage = process.memoryUsage()
  return { rss: usage.rss, maxRss: process.resourceUsage().maxRSS * 1024, heapUsed: usage.heapUsed, heapLimit: v8.getHeapStatistics().heap_size_limit }
}
const post = (type, value = {}) => { if (nonce) send({ nonce, type, ...value }) }
const telemetry = setInterval(() => {
  if (['ready', 'verified', 'done', 'failed'].includes(state) && performance.now() - lastParent > 10000) exit()
  post('memory', memory())
}, 100)
function exit() { closed = true; clearInterval(telemetry); process.exit(0) }
if (port) port.on('close', exit)
else process.on('disconnect', exit)
async function guard() {
  check()
  const id = ++requestId
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { permits.delete(id); reject(Object.assign(Error('GUARD_TIMEOUT'), { code: 'GUARD_TIMEOUT' })) }, 5000)
    permits.set(id, { resolve: () => { clearTimeout(timer); resolve() }, reject: () => { clearTimeout(timer); reject(Object.assign(Error('MAINTENANCE_EXPIRED'), { code: 'MAINTENANCE_EXPIRED' })) } })
    post('guard', { id })
  })
  check()
}
async function verify() {
  check()
  const input = await loadBackupInput(selected)
  if (input.fingerprint !== fingerprint || input.identityFingerprint !== identity || input.manifestPath !== selected) fail('INPUT_CHANGED')
  check()
}
async function pointerStamp() {
  try {
    const metadata = []
    const bytes = await readBounded(fs, root, 'active.json', 16 * 1024, value => metadata.push(value))
    return { absent: false, digest: digest([bytes.toString('base64'), metadata]) }
  } catch (error) {
    try { await fs.lstat(path.join(root, 'active.json')) } catch (probe) { if (probe.code === 'ENOENT') return { absent: true } }
    throw error
  }
}
async function verifyRoot() { if (JSON.stringify(await pointerStamp()) !== JSON.stringify(rootPointer)) fail('ROOT_CHANGED') }
const chunkFiles = new Set()
async function checkpoint(point, value) {
  check()
  if (point !== 'raw-chunk-copied' || !chunkFiles.has(value.path)) {
    if (point === 'raw-chunk-copied') chunkFiles.add(value.path)
    // No file paths, text, credentials or receipts leave this process.
    post('checkpoint', { point, ...(value.epoch ? { epoch: value.epoch } : {}) })
  }
}
async function init(packet) {
  nonce = packet.nonce; root = packet.root; selected = packet.manifestPath; state = 'previewing'
  post('boot', { pid: process.pid, ...memory() })
  const started = performance.now(), input = await loadBackupInput(selected)
  rootPointer = await pointerStamp()
  selected = input.manifestPath; fingerprint = input.fingerprint; identity = input.identityFingerprint
  candidate = prepareRestoreCandidate(input, { assertCurrent: check })
  const raw = input.batchId.match(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/)
  const stamp = raw ? `${raw[1]}T${raw[2]}:${raw[3]}:${raw[4]}.${raw[5]}Z` : null
  const createdAt = stamp && Number.isFinite(Date.parse(stamp)) && new Date(stamp).toISOString() === stamp ? stamp : null
  state = 'ready'; lastParent = performance.now()
  post('ready', { summary: { ...candidate.summary, backupCreatedAt: createdAt }, sourceFingerprint: fingerprint, identityFingerprint: identity, pointerWasAbsent: rootPointer.absent, durationMs: performance.now() - started, ...memory() })
}
async function command(packet) {
  if (packet.type === 'verify' && state === 'ready') {
    state = 'verifying'; await verify(); await verifyRoot(); state = 'verified'; lastParent = performance.now(); post('verified'); return
  }
  if (packet.type === 'execute' && state === 'verified') {
    state = 'executing'
    await guard()
    await verifyRoot()
    const repo = createGenerationRepository(root, { checkpoint })
    // Only a proven empty-pointer legacy layout can be registered. Bad or
    // orphaned layouts never take this branch; no business file is initialized.
    let before
    try { before = await repo.readActive() } catch {}
    if (before?.kind === 'legacy' && before.pointerFingerprint === null) {
      await guard(); await repo.initializeLegacy(); await checkpoint('legacy-registered', {})
    }
    const permit = await repo.preserveForRestore({ assertCurrent: guard })
    const staged = await repo.stageRecovery(candidate, permit.token)
    const result = await repo.commit(staged.token, { assertCurrent: guard, beforeSwitch: verify })
    state = 'done'
    post('result', { result: { committed: result.committed, status: result.status, epoch: result.epoch }, ...memory() })
    setTimeout(exit, 25)
    return
  }
  fail('INVALID_PHASE')
}
listen(packet => {
  if (!packet || typeof packet !== 'object') return
  if (state === 'boot') {
    if (packet.type !== 'init' || typeof packet.nonce !== 'string' || typeof packet.root !== 'string' || typeof packet.manifestPath !== 'string') return
    init(packet).catch(error => { state = 'failed'; post('failed', { code: error.code || 'INPUT_INVALID' }); setTimeout(exit, 25) })
    return
  }
  if (packet.nonce !== nonce) return
  lastParent = performance.now()
  if (packet.type === 'ping') return
  if (packet.type === 'guard-result') {
    const permit = permits.get(packet.id); if (!permit) return
    permits.delete(packet.id); if (packet.allowed === true) permit.resolve(); else permit.reject()
    return
  }
  if (packet.type === 'close') { exit(); return }
  command(packet).catch(error => { state = 'failed'; post('failed', { code: error.code || (error.name === 'LocalDataError' ? 'INPUT_INVALID' : 'BACKGROUND_ERROR') }); setTimeout(exit, 25) })
})
