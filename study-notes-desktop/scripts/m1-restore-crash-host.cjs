// Keep the actual supervisor and its resourceLimits/parent watchdog. Redirect
// only the fixed business worker entry through the excluded checkpoint wrapper.
const path = require('node:path')
const { control } = require('./m1-restore-crash-hook.cjs')
control()
const threads = require('node:worker_threads'), ActualWorker = threads.Worker
threads.Worker = class extends ActualWorker {
  constructor(file, options) {
    if (path.resolve(file) !== path.resolve(__dirname, '../electron/restore-worker.js')) throw Error('Unexpected restore worker')
    super(path.join(__dirname, 'm1-restore-crash-worker.cjs'), options)
  }
}
require('../electron/restore-host')
