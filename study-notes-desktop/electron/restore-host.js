// Lightweight utility supervisor. Heavy/private objects live only in its worker
// thread. Thread resourceLimits are effective even when utility execArgv V8 flags
// are ignored; fatal process-wide memory failure still cannot directly abort the
// application's main V8 isolate. OS-wide memory exhaustion is not guaranteed safe.
const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { performance } = require('node:perf_hooks')
const port = process.parentPort
const send = packet => { if (port) port.postMessage(packet); else if (process.connected) process.send(packet) }
const listen = callback => port ? port.on('message', event => callback(event.data)) : process.on('message', callback)
let worker, nonce, stopping = false, lastParent = performance.now()
async function stop() { if (stopping) return; stopping = true; if (worker) await worker.terminate().catch(() => {}); process.exit(0) }
// A blocked parsing thread cannot run a disconnect callback. This independent
// supervisor still expires a lost parent even when Electron's port-close signal
// is unavailable; parent heartbeats never contain user data.
setInterval(() => { if (performance.now() - lastParent > 10000) stop().catch(() => process.exit(1)) }, 1000)
if (port) port.on('close', stop)
else process.on('disconnect', stop)
listen(packet => {
  if (!packet || typeof packet !== 'object') return
  if (!worker) {
    if (packet.type !== 'init' || typeof packet.nonce !== 'string' || !Number.isSafeInteger(packet.heapMiB) || packet.heapMiB < 16 || packet.heapMiB > 384) return
    nonce = packet.nonce
    worker = new Worker(path.join(__dirname, 'restore-worker.js'), { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: packet.heapMiB, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 } })
    worker.on('message', value => { if (value?.nonce === nonce) send(value) })
    worker.on('error', error => send({ nonce, type: 'failed', code: error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'RESOURCE_LIMIT' : 'BACKGROUND_EXIT' }))
    worker.on('exit', () => { stopping = true; setTimeout(() => process.exit(0), 25) })
  }
  if (packet.nonce === nonce && !stopping) { lastParent = performance.now(); worker.postMessage(packet) }
})
