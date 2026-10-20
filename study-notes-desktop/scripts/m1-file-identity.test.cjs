const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises'), path = require('node:path'), { randomUUID } = require('node:crypto')
const { readBounded } = require('../electron/restore-input')
const { preserveRawLayout } = require('../electron/raw-preservation')
const { readRestoreHistory } = require('../electron/restore-history')
const { writeRestoreAudit } = require('../electron/restore-audit')
const { RULE_VERSION } = require('../electron/learning-guards')
const exactIdentity = require('../electron/file-identity')
const { verifyRawPreservation } = require('../electron/raw-preservation')
const artifacts = path.resolve(__dirname, '../ui-artifacts'), low = 2n ** 53n, high = low + 1n
const ino = (value, options) => options?.bigint ? value : Number(value)
async function fixture() { await fs.mkdir(artifacts, { recursive: true }); return fs.mkdtemp(path.join(artifacts, 'm1-exact-identity-')) }
function synthetic(value, options) {
  const n = value => options?.bigint ? value : Number(value)
  return { dev: n(1n), ino: n(value), size: n(4n), nlink: n(1n), mtimeNs: options?.bigint ? 1000001n : undefined, ctimeNs: options?.bigint ? 2000001n : undefined, mtimeMs: n(1n), ctimeMs: n(2n), isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false }
}
test('备份精确身份：合成相邻64位编号映成同一Number也必须在读取前拒绝', async () => {
  assert.equal(Number(low), Number(high)); const root = path.resolve(artifacts, 'synthetic-read-only'), file = path.join(root, 'input.json')
  let reads = 0, closed = 0
  const io = { lstat: async (_, options) => synthetic(low, options), realpath: async () => file, open: async () => ({ stat: async options => synthetic(high, options), read: async buffer => { reads++; if (reads > 1) return { bytesRead: 0 }; buffer.write('test'); return { bytesRead: 4 } }, close: async () => { closed++ } }) }
  await assert.rejects(readBounded(io, root, 'input.json', 32), /被替换/)
  assert.equal(reads, 0); assert.equal(closed, 1)
})
test('原件保留精确身份：相邻编号模拟变化必须拒绝且原件不变', async () => {
  const root = await fixture(), file = path.join(root, 'notes.json'); await fs.mkdir(path.join(root, 'learning')); await fs.writeFile(file, 'SYNTHETIC-RAW')
  let reads = 0, closed = 0
  const io = { ...fs, lstat: async (name, options) => { const stat = await fs.lstat(name, options); if (name === file) stat.ino = ino(low, options); return stat }, open: async (name, flags, ...args) => {
    const handle = await fs.open(name, flags, ...args); if (name !== file || flags !== 'r') return handle
    return { stat: async options => { const stat = await handle.stat(options); stat.ino = ino(high, options); return stat }, read: async (...args) => { reads++; return handle.read(...args) }, close: async () => { closed++; await handle.close() } }
  } }
  await assert.rejects(preserveRawLayout(root, { io }), error => error.code === 'RAW_CHANGED')
  assert.equal(reads, 0); assert.equal(closed, 1); assert.equal(await fs.readFile(file, 'utf8'), 'SYNTHETIC-RAW')
})
test('辅助审计精确身份：目录相邻编号模拟变化不采纳成功记录', async () => {
  const root = await fixture(), id = randomUUID(), directory = path.join(root, 'restore-history')
  await writeRestoreAudit(root, id, 'request', { sourceFingerprint: 'a'.repeat(64), identityFingerprint: 'b'.repeat(64), summary: { diaries: 0, todos: 0, checkins: 0, tasks: 0, conversionVersion: 'restore-candidate/1', ruleVersion: RULE_VERSION, backupCreatedAt: null } })
  await writeRestoreAudit(root, id, 'result', { committed: true, status: 'committed', reloadRequired: true })
  assert.equal((await readRestoreHistory(root)).committed, true)
  let calls = 0
  const io = { ...fs, lstat: async (name, options) => { const stat = await fs.lstat(name, options); if (name === directory) stat.ino = ino(++calls === 1 ? low : high, options); return stat } }
  const value = await readRestoreHistory(root, { io }); assert.equal(value.committed, 'unknown'); assert.equal(value.status, 'history-unconfirmed'); assert.equal(calls, 2)
})

for (const value of [0n, 1n, low - 1n, low, high, 2n ** 64n - 1n]) test('精确身份相同正例/逐字段变化/无损JSON：' + value, () => {
  const a = synthetic(value, { bigint: true }), b = synthetic(value, { bigint: true })
  assert.equal(exactIdentity.same(a, b), true)
  for (const key of ['dev', 'ino', 'size', 'nlink', 'mtimeNs', 'ctimeNs']) {
    const changed = { ...b, [key]: b[key] + 1n }; assert.equal(exactIdentity.same(a, changed), false, key)
  }
  const snapshot = JSON.parse(JSON.stringify(exactIdentity.snapshot(a)))
  assert.equal(snapshot.identityVersion, 'exact-stat/1'); assert.equal(BigInt(snapshot.ino), value)
  assert.deepEqual(exactIdentity.identity(a), { dev: '1', ino: value.toString() })
  for (const field of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']) assert.equal(typeof snapshot[field], 'string')
})
test('精确身份不接受Number回退、丢字段/方法或非法负大小', () => {
  const base = synthetic(high, { bigint: true })
  for (const key of ['dev', 'ino', 'size', 'nlink', 'mtimeNs', 'ctimeNs']) {
    for (const value of [undefined, Number(base[key]), base[key].toString()]) assert.throws(() => exactIdentity.exact({ ...base, [key]: value }), error => error.code === 'EXACT_IDENTITY_UNAVAILABLE')
  }
  for (const key of ['isFile', 'isDirectory', 'isSymbolicLink']) assert.throws(() => exactIdentity.exact({ ...base, [key]: null }), /无法精确/)
  assert.throws(() => exactIdentity.exact({ ...base, size: -1n }), /无法精确/)
  assert.equal(exactIdentity.same({ ...base, mtimeNs: -1n }, { ...base, mtimeNs: -1n }), true, 'Valid pre-epoch times must not be rounded or clipped')
})
test('精确大小预算不把超大BigInt转换成Buffer容量', () => {
  const a = synthetic(low, { bigint: true })
  assert.equal(exactIdentity.exceeds(a, 4), false); assert.equal(exactIdentity.exceeds(a, 3), true)
  assert.equal(exactIdentity.exceeds({ ...a, size: BigInt(Number.MAX_SAFE_INTEGER) + 1n }, Number.MAX_SAFE_INTEGER), true)
  for (const value of [-1, NaN, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, 4n]) assert.throws(() => exactIdentity.exceeds(a, value), /预算/)
})
test('真实fs/fstat精确选项、读取正例和身份观察均无损', async () => {
  const root = await fixture(), file = path.join(root, 'real.json'); await fs.writeFile(file, 'test')
  const before = await fs.stat(file, { bigint: true }), seen = [], optionsSeen = []
  const io = { ...fs, lstat: async (...args) => { optionsSeen.push(args[1]); return fs.lstat(...args) }, open: async (...args) => {
    const handle = await fs.open(...args)
    return { stat: async (...args) => { optionsSeen.push(args[0]); return handle.stat(...args) }, read: (...args) => handle.read(...args), close: () => handle.close() }
  } }
  assert.equal((await readBounded(io, root, 'real.json', 4, value => seen.push(value))).toString(), 'test')
  assert.ok(optionsSeen.length >= 4); assert.ok(optionsSeen.every(value => value?.bigint === true))
  assert.equal(seen.length, 1); assert.equal(seen[0].ino, before.ino.toString()); assert.equal(seen[0].mtimeNs, before.mtimeNs.toString())
  assert.doesNotThrow(() => JSON.stringify(seen))
})
for (const field of ['mtimeNs', 'ctimeNs']) test('同毫秒但' + field + '差一单位也在读取前拒绝', async () => {
  const root = path.resolve(artifacts, 'synthetic-read-only'), file = path.join(root, 'input.json'); let reads = 0, closed = 0
  const io = { lstat: async (_, options) => synthetic(low, options), realpath: async () => file, open: async () => ({ stat: async options => { const value = synthetic(low, options); value[field] += 1n; return value }, read: async () => { reads++; return { bytesRead: 0 } }, close: async () => { closed++ } }) }
  await assert.rejects(readBounded(io, root, 'input.json', 32), /被替换/); assert.equal(reads, 0); assert.equal(closed, 1)
})
test('备份输入不支持精确stat时在open前拒绝，不退回Number', async () => {
  let opens = 0
  const io = { lstat: async () => synthetic(high), open: async () => { opens++; throw Error('Must not open') } }
  await assert.rejects(readBounded(io, artifacts, 'synthetic.json', 32), /无法精确/); assert.equal(opens, 0)
})
test('raw v2精确字符串与稳定指纹，旧raw v1原件不重写也不授予许可', async () => {
  const root = await fixture(), previous = path.join(root, 'backups', 'restore-before-' + randomUUID()), file = path.join(previous, 'raw-manifest.json')
  await fs.mkdir(path.join(root, 'learning')); await fs.writeFile(path.join(root, 'notes.json'), 'SYNTHETIC-RAW')
  await fs.mkdir(previous, { recursive: true }); const original = Buffer.from(JSON.stringify({ version: 1, complete: true, layout: { rootIdentity: { dev: 1, ino: Number(high) } } })); await fs.writeFile(file, original)
  const first = await preserveRawLayout(root), second = await preserveRawLayout(root); assert.equal(first.fingerprint, second.fingerprint)
  await verifyRawPreservation(first); await verifyRawPreservation(second)
  const manifest = JSON.parse(await fs.readFile(path.join(first.folder, 'raw-manifest.json'), 'utf8')), actual = await fs.stat(root, { bigint: true })
  assert.equal(manifest.version, 2); assert.equal(manifest.identityVersion, 'exact-stat/1'); assert.equal(manifest.layout.identityVersion, 'exact-stat/1')
  assert.deepEqual(manifest.layout.rootIdentity, { dev: actual.dev.toString(), ino: actual.ino.toString() })
  assert.deepEqual(await fs.readFile(file), original)
  await assert.rejects(verifyRawPreservation(JSON.parse(original)), error => error.code === 'INVALID_RECEIPT')
})
test('原件保留不支持精确根身份时无复制/无complete/原件不变', async () => {
  const root = await fixture(), file = path.join(root, 'notes.json'); await fs.mkdir(path.join(root, 'learning')); await fs.writeFile(file, 'SYNTHETIC-RAW')
  const before = await fs.readdir(root), io = { ...fs, stat: name => fs.stat(name) }
  await assert.rejects(preserveRawLayout(root, { io }), error => error.code === 'EXACT_IDENTITY_UNAVAILABLE')
  assert.deepEqual(await fs.readdir(root), before); assert.equal(await fs.readFile(file, 'utf8'), 'SYNTHETIC-RAW')
})
