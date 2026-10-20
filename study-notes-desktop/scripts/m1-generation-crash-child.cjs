// Project-owned synthetic profiles only. Parent terminates this process at the
// frozen checkpoints; do not use an app/user profile as --root.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createGenerationRepository } = require('../electron/generation-store')
const { validateBackupStates } = require('../electron/restore-input')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const args = Object.fromEntries(process.argv.slice(2).map(arg => { const at = arg.indexOf('='); return [arg.slice(2, at), arg.slice(at + 1)] }))
const artifacts = path.resolve(__dirname, '../ui-artifacts'), root = path.resolve(args.root || '')
const relative = path.relative(artifacts, root)
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Synthetic profile must stay inside project ui-artifacts')
async function main() {
  if (args.mode === 'read') {
    const current = await createGenerationRepository(root).readActive()
    const pair = current.kind === 'legacy' ? validateBackupStates(JSON.parse(await fs.readFile(path.join(root, 'notes.json'))), JSON.parse(await fs.readFile(path.join(root, 'learning/learning.json')))) : current
    const originals = await Promise.all(['notes.json', 'learning/learning.json'].map(async file => digest((await fs.readFile(path.join(root, file))).toString('base64'))))
    console.log(JSON.stringify({ epoch: current.epoch, kind: current.kind, notes: digest(pair.notes), learning: digest(pair.learning), originals }))
    return
  }
  if (args.mode !== 'write' || !['empty', 'small', 'target'].includes(args.scale)) throw Error('Invalid child mode/scale')
  const checkpoints = ['stage-created', 'notes-synced', 'learning-synced', 'ready-synced', 'pointer-synced', 'before-switch', 'switched', 'verified']
  if (!checkpoints.includes(args.point) || !process.send) throw Error('Frozen checkpoint and IPC parent required')
  process.on('message', () => {}) // Keep the process alive until actual termination.
  const repo = createGenerationRepository(root, { checkpoint: async (point, data) => {
    if (point === args.point) {
      process.send({ point, epoch: data.epoch, pid: process.pid })
      await new Promise(() => {})
    }
  } })
  const expected = await repo.readActive(), stage = await repo.stage(makeCorpus({ scale: args.scale, seed: 202 }))
  await repo.commit(stage.token, { expected })
  throw Error('Expected checkpoint was not reached')
}
main().catch(error => { console.error(error.message); process.exitCode = 1; if (process.connected) process.disconnect() })
