// Excluded test instrumentation. Physical validation before any ASAR imports.
const fs = require('original-fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { POINTS } = require('./m1-restore-crash-hook.cjs')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
const sha = value => createHash('sha256').update(value).digest('hex')
function physical(value) {
  assert.ok(typeof value === 'string' && path.isAbsolute(value))
  const absolute = path.resolve(value), relative = path.relative(artifacts, absolute)
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  assert.equal(fs.realpathSync(absolute), absolute)
  const stat = fs.lstatSync(absolute); assert.equal(stat.isSymbolicLink(), false)
  return absolute
}
function context() {
  assert.equal(process.env.NODE_ENV, 'test')
  const profile = physical(process.env.STUDY_NOTES_TEST_PROFILE)
  assert.ok(fs.lstatSync(profile).isDirectory())
  const reportPath = physical(process.env.STUDY_NOTES_ASAR_REPORT)
  const reportBytes = fs.readFileSync(reportPath), report = JSON.parse(reportBytes)
  assert.equal(report.passed, true); assert.equal(report.completed, true)
  const asar = physical(report.asar.path), stat = fs.lstatSync(asar)
  assert.ok(stat.isFile()); assert.equal(stat.size, report.asar.size); assert.equal(sha(fs.readFileSync(asar)), report.asar.sha256)
  const controlPath = physical(path.join(profile, 'crash-control.json')), controlStat = fs.lstatSync(controlPath)
  assert.ok(controlStat.isFile()); assert.equal(controlStat.nlink, 1); assert.ok(controlStat.size <= 4096)
  const control = JSON.parse(fs.readFileSync(controlPath, 'utf8'))
  assert.equal(Object.keys(control).sort().join(), 'point,version'); assert.equal(control.version, 1); assert.ok(POINTS.includes(control.point))
  return { profile, asar, modules: path.join(asar, 'electron'), point: control.point, reportHash: sha(reportBytes), asarHash: report.asar.sha256 }
}
function evidence(config) {
  const loaded = Object.keys(require.cache).filter(file => file.includes('electron' + path.sep))
  assert.equal(loaded.some(file => file.startsWith(path.resolve(__dirname, '../electron') + path.sep)), false)
  return { asar: config.asar, asarHash: config.asarHash, reportHash: config.reportHash, loadedBusiness: loaded, processPid: process.pid, threadId: require('node:worker_threads').threadId }
}
async function pause(config, point, value = {}) {
  if (config.point !== point) return
  const io = require('node:fs/promises'), handle = await io.open(path.join(config.profile, 'crash-gate.json'), 'wx', 0o600)
  try { await handle.writeFile(JSON.stringify({ version: 1, point, epoch: value.epoch || null, ...evidence(config) })); await handle.sync() }
  finally { await handle.close() }
  await new Promise(() => {}) // The real checkpoint never resumes before termination.
}
module.exports = { context, evidence, pause, POINTS }
