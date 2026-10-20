// Excluded test-only checkpoint gate. Never imported by application code.
const fs = require('node:fs')
const path = require('node:path')
const POINTS = ['audit-request-synced', 'raw-created', 'raw-complete', 'stage-created', 'before-switch', 'switched', 'verified', 'audit-result-synced']
function control() {
  if (process.env.NODE_ENV !== 'test' || !process.env.STUDY_NOTES_TEST_PROFILE) throw Error('Isolated crash profile required')
  const profile = fs.realpathSync(process.env.STUDY_NOTES_TEST_PROFILE), artifacts = fs.realpathSync(path.resolve(__dirname, '../ui-artifacts'))
  const relative = path.relative(artifacts, profile)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Crash profile outside test artifacts')
  const file = path.join(profile, 'crash-control.json'), stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096) throw Error('Invalid test crash control')
  const value = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (Object.keys(value).sort().join() !== 'point,version' || value.version !== 1 || !POINTS.includes(value.point)) throw Error('Invalid test checkpoint')
  return { profile, point: value.point }
}
async function pause(config, point, value = {}) {
  if (config.point !== point) return
  const io = require('node:fs/promises'), file = path.join(config.profile, 'crash-gate.json')
  const handle = await io.open(file, 'wx', 0o600)
  try { await handle.writeFile(JSON.stringify({ version: 1, point, processPid: process.pid, epoch: value.epoch || null })); await handle.sync() }
  finally { await handle.close() }
  // No release message: only termination ends this test checkpoint. The worker
  // cannot run past the point while the controller receives its notification.
  await new Promise(() => {})
}
module.exports = { POINTS, control, pause }
