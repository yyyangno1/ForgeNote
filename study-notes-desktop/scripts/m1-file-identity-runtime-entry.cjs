// Windowless Electron main-process verification, not packaged-app acceptance.
const path = require('node:path'), physical = require('original-fs'), fs = require('node:fs/promises'), assert = require('node:assert/strict')
const { app, BrowserWindow } = require('electron')
const { createHash, randomUUID } = require('node:crypto')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const profile = process.env.STUDY_NOTES_TEST_PROFILE, relative = path.relative(artifacts, profile || '')
assert.equal(process.env.NODE_ENV, 'test'); assert.ok(profile && path.isAbsolute(profile) && relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
assert.equal(physical.realpathSync(profile), profile); assert.equal(app.isPackaged, false)
app.setPath('userData', profile); app.setPath('sessionData', profile)
app.on('browser-window-created', () => { throw Error('No windows permitted') })
async function main() {
  await app.whenReady()
  const identity = require('../electron/file-identity'), { readBounded } = require('../electron/restore-input')
  const { preserveRawLayout, verifyRawPreservation } = require('../electron/raw-preservation')
  const { writeRestoreAudit } = require('../electron/restore-audit'), { readRestoreHistory } = require('../electron/restore-history'), { RULE_VERSION } = require('../electron/learning-guards')
  const file = path.join(profile, 'synthetic.json'); await fs.writeFile(file, 'test')
  const original = await fs.stat(file, { bigint: true }), observed = []
  assert.equal((await readBounded(fs, profile, 'synthetic.json', 4, value => observed.push(value))).toString(), 'test')
  assert.equal(observed[0].ino, original.ino.toString()); assert.equal(observed[0].mtimeNs, original.mtimeNs.toString()); assert.doesNotThrow(() => JSON.stringify(observed))
  let reads = 0, closed = 0
  const io = { ...fs, open: async (...args) => {
    const handle = await fs.open(...args)
    return { stat: async options => { assert.equal(options.bigint, true); const stat = await handle.stat(options); stat.ino += 1n; return stat }, read: async (...args) => { reads++; return handle.read(...args) }, close: async () => { closed++; await handle.close() } }
  } }
  await assert.rejects(readBounded(io, profile, 'synthetic.json', 4), /被替换/); assert.equal(reads, 0); assert.equal(closed, 1)
  const personal = path.join(profile, 'personal'); await fs.mkdir(path.join(personal, 'learning'), { recursive: true }); await fs.writeFile(path.join(personal, 'notes.json'), 'SYNTHETIC-RAW')
  const receipt = await preserveRawLayout(personal); await verifyRawPreservation(receipt)
  const manifest = JSON.parse(await fs.readFile(path.join(receipt.folder, 'raw-manifest.json'))); assert.equal(manifest.version, 2); assert.equal(manifest.identityVersion, identity.IDENTITY_VERSION)
  const id = randomUUID()
  await writeRestoreAudit(personal, id, 'request', { sourceFingerprint: 'a'.repeat(64), identityFingerprint: 'b'.repeat(64), summary: { diaries: 0, todos: 0, checkins: 0, tasks: 0, conversionVersion: 'restore-candidate/1', ruleVersion: RULE_VERSION, backupCreatedAt: null } })
  await writeRestoreAudit(personal, id, 'result', { committed: true, status: 'committed', reloadRequired: true })
  assert.equal((await readRestoreHistory(personal)).committed, true)
  assert.equal(BrowserWindow.getAllWindows().length, 0); assert.equal(app.getPath('userData'), profile); assert.equal(app.getPath('sessionData'), profile)
  const result = { passed: true, pid: process.pid, nonce: process.env.M1_IDENTITY_NONCE, electron: process.versions.electron, node: process.versions.node, isPackaged: app.isPackaged, windows: 0, userData: app.getPath('userData'), sessionData: app.getPath('sessionData'), exactRead: true, changedIdentityRejectedBeforeRead: true, handleClosed: true, rawV2Roundtrip: true, auditRead: true, snapshot: observed[0], syntheticBytesHash: createHash('sha256').update(await fs.readFile(file)).digest('hex') }
  await fs.writeFile(path.join(profile, 'identity-result.json'), JSON.stringify(result, null, 2), { flag: 'wx' }); app.exit(0)
}
main().catch(error => { physical.writeFileSync(path.join(profile, 'identity-error.json'), JSON.stringify({ error: error.message })); app.exit(1) })
