// Existing ASAR repository checkpoints only; production budgets/guards retained.
const path = require('node:path')
const assert = require('node:assert/strict')
const { context, pause } = require('./m1-asar-crash-context.cjs')
const config = context(); assert.equal(require('node:worker_threads').isMainThread, false)
const repository = require(path.join(config.modules, 'generation-store.js')), create = repository.createGenerationRepository
repository.createGenerationRepository = (root, options = {}) => create(root, {
  ...options,
  checkpoint: async (point, value) => { await options.checkpoint?.(point, value); await pause(config, point, value) }
})
require(path.join(config.modules, 'restore-worker.js'))
