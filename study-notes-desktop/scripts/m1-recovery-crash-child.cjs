const fs = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { createGenerationRepository } = require('../electron/generation-store')
const { createDataCoordinator } = require('../electron/data-coordinator')
const { makeCorpus, digest } = require('./m1-fixtures.cjs')
const args = Object.fromEntries(process.argv.slice(2).map(arg => { const at = arg.indexOf('='); return [arg.slice(2, at), arg.slice(at + 1)] }))
const artifacts = path.resolve(__dirname, '../ui-artifacts'), root = path.resolve(args.root || '')
const relative = path.relative(artifacts, root)
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Project-owned synthetic profile required')
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
async function read() {
  const repo = createGenerationRepository(root), c = await createDataCoordinator(root, { repository: repo, secureStorage: {} })
  let active, error
  try { active = await repo.readActive() } catch (value) { error = value.code }
  const result = { pid: process.pid, phase: c.status().phase, error, epoch: active?.epoch, notes: active?.notes ? digest(active.notes) : null, learning: active?.learning ? digest(active.learning) : null, rawCopiesVerified: 0, rawManifests: [] }
  const snapshots = await fs.readdir(path.join(root, 'backups')).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  for (const name of snapshots) {
    if (!/^restore-before-[0-9a-f-]{36}$/.test(name)) throw Error('Unexpected synthetic raw folder')
    const folder = path.join(root, 'backups', name)
    let manifest
    try { manifest = JSON.parse(await fs.readFile(path.join(folder, 'raw-manifest.json'), 'utf8')) } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) { result.rawManifests.push({ name, complete: false }); continue } throw error }
    if (manifest.complete !== true) throw Error('Invalid generated raw manifest')
    for (const file of manifest.layout.files.filter(file => file.exists)) {
      // Never trust a manifest as an arbitrary read path, even in diagnostics.
      if (!/^(?:(?:generations\/[0-9a-f-]{36}\/)?(?:ready\.json|notes\.json|notes\.previous\.json|learning\/learning\.json(?:\.previous|\.v1-backup)?)|active\.json)$/.test(file.path)) throw Error('Unsafe diagnostic path')
      const bytes = await fs.readFile(path.join(folder, ...file.path.split('/')))
      if (bytes.length !== file.bytes || hash(bytes) !== file.sha256) throw Error('Preserved original copy mismatch')
      result.rawCopiesVerified++
    }
    result.rawManifests.push({ name, complete: true })
  }
  console.log(JSON.stringify(result))
}
async function write() {
  if (!process.send || !['empty', 'small', 'target'].includes(args.scale)) throw Error('Invalid synthetic write mode')
  process.on('message', () => {})
  const [wanted, wantedPath] = args.point.split(':')
  const repo = createGenerationRepository(root, { checkpoint: async (point, data) => {
    if (point === wanted && (!wantedPath || data.path === wantedPath)) {
      process.send({ point: args.point, epoch: data.epoch || null, path: data.path || null, bytes: data.bytes ?? null, pid: process.pid })
      await new Promise(() => {})
    }
  } })
  const c = await createDataCoordinator(root, { repository: repo, secureStorage: {} })
  await c.withMaintenance(c.session(), async ({ repository, assertCurrent }) => {
    const permit = await repository.preserveForRestore({ assertCurrent })
    const stage = await repository.stageRecovery(makeCorpus({ scale: args.scale, seed: 202 }), permit.token)
    return repository.commit(stage.token, { assertCurrent })
  })
  throw Error('Expected checkpoint was not reached')
}
(args.mode === 'read' ? read() : args.mode === 'write' ? write() : Promise.reject(Error('Unknown mode'))).catch(error => { console.error(error.message); process.exitCode = 1; if (process.connected) process.disconnect() })
