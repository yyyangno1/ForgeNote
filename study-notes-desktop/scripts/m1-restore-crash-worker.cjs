const { control, pause } = require('./m1-restore-crash-hook.cjs')
const config = control(), repository = require('../electron/generation-store')
const createRepository = repository.createGenerationRepository
repository.createGenerationRepository = (root, options = {}) => createRepository(root, {
  ...options,
  checkpoint: async (point, value) => { await options.checkpoint?.(point, value); await pause(config, point, value) }
})
require('../electron/restore-worker')
