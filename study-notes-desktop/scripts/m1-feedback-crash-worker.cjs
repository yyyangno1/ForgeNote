// Isolated Node service crash probe, not an Electron launcher or production hook.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createLocalStore } = require('../electron/local-store')
const { createLearningService } = require('../electron/learning')
async function main() {
  const [rootArgument, mode, command] = process.argv.slice(2)
  const root = path.resolve(rootArgument), artifacts = path.resolve(__dirname, '../ui-artifacts')
  const relative = path.relative(artifacts, root)
  if (!/^m1-feedback-storage-[A-Za-z0-9]+$/.test(relative) || !['before', 'after'].includes(mode)) throw Error('Not an isolated feedback crash target')
  const request = JSON.parse(command), now = () => new Date('2026-10-19T04:00:00.000Z')
  const store = createLocalStore(root, { now })
  const service = createLearningService(path.join(root, 'learning'), {
    store, now, secureStorage: {}, fetchImpl: () => { throw Error('Network forbidden') },
    atomicIO: { rename: async (from, to) => {
      if (mode === 'after') await fs.rename(from, to)
      await fs.writeFile(path.join(root, 'crash-checkpoint.json'), JSON.stringify({ mode, pid: process.pid, checkpoint: 'synced-and-closed-temp-at-replacement', renamed: mode === 'after' }), { flag: 'wx' })
      // Immediate service-process exit: no Promise unwinding, cleanup or reply.
      process.exit(87)
    } }
  })
  await service.recordFeedback(request)
  throw Error('Crash point was not reached')
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
