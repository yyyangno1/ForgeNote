// No copied business implementation: the unchanged supervisor runs from ASAR.
const path = require('node:path')
const assert = require('node:assert/strict')
const fs = require('original-fs')
const { context, evidence } = require('./m1-asar-crash-context.cjs')
const config = context(), threads = require('node:worker_threads'), ActualWorker = threads.Worker
assert.equal(threads.isMainThread, true)
threads.Worker = class extends ActualWorker {
  constructor(file, options) {
    assert.equal(file, path.join(config.modules, 'restore-worker.js')); assert.deepEqual(options.execArgv, [])
    assert.deepEqual(Object.keys(options).sort(), ['execArgv', 'resourceLimits'])
    assert.equal(options.resourceLimits.maxYoungGenerationSizeMb, 16); assert.equal(options.resourceLimits.stackSizeMb, 4)
    assert.ok(options.resourceLimits.maxOldGenerationSizeMb >= 16 && options.resourceLimits.maxOldGenerationSizeMb <= 384)
    const snapshot = evidence(config)
    assert.ok(snapshot.loadedBusiness.includes(path.join(config.modules, 'restore-host.js')))
    const bootstrap = path.join(__dirname, 'm1-asar-crash-worker.cjs')
    fs.writeFileSync(path.join(config.profile, 'crash-utility-proof.json'), JSON.stringify({ ...snapshot, requestedWorker: file, bootstrap, workerOptions: options }), { flag: 'wx', mode: 0o600 })
    super(bootstrap, options)
  }
}
require(path.join(config.modules, 'restore-host.js'))
