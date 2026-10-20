// Isolated rehearsal only, never a renderer-controlled production copy API.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { readBounded } = require('../electron/restore-input'), identity = require('../electron/file-identity')
const { sha, sourceName, artifacts } = require('./m1-build-gate.cjs')
const LIMITS = Object.freeze({ fileBytes: 128 * 1024 * 1024, totalBytes: 512 * 1024 * 1024, entries: 4096, depth: 32 })
function fail(code) { throw Object.assign(Error('Isolated profile copy refused: ' + code), { code }) }
function within(parent, child) { const relative = path.relative(parent, child); return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) }
function scoped(value) { if (typeof value !== 'string' || !path.isAbsolute(value) || !within(artifacts, value) || path.resolve(value) !== value) fail('UNSAFE_PROFILE'); return value }
function budgets(changes = {}) {
  const limits = { ...LIMITS }
  for (const [key, value] of Object.entries(changes)) { if (!Object.hasOwn(limits, key) || !Number.isSafeInteger(value) || value < 1 || value > limits[key]) fail('COPY_TOO_LARGE'); limits[key] = value }
  return limits
}
async function scan(profile, options = {}) {
  scoped(profile); const limits = budgets(options.limits), guard = options.assertCurrent || (() => {}), records = []; let total = 0
  await guard(); assert.equal(await fs.realpath(profile), profile)
  async function walk(directory, relative, depth) {
    await guard(); if (depth > limits.depth) fail('COPY_TOO_LARGE')
    const stat = await identity.lstat(fs, directory)
    if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(directory) !== directory) fail('UNSAFE_PROFILE')
    records.push({ path: relative, type: 'directory', identity: { ...identity.snapshot(stat), nlink: stat.nlink.toString() } })
    const entries = (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    for (const entry of entries) {
      await guard(); if (records.length >= limits.entries) fail('COPY_TOO_LARGE')
      const name = relative ? relative + '/' + entry.name : entry.name; sourceName(name)
      const file = path.join(directory, entry.name), stat = await identity.lstat(fs, file)
      if (stat.isSymbolicLink()) fail('UNSAFE_PROFILE')
      if (stat.isDirectory()) await walk(file, name, depth + 1)
      else {
        if (!stat.isFile() || stat.nlink !== 1n) fail('UNSAFE_PROFILE')
        if (identity.exceeds(stat, Math.min(limits.fileBytes, limits.totalBytes - total))) fail('COPY_TOO_LARGE')
        const bytes = await readBounded(fs, directory, entry.name, Math.min(limits.fileBytes, limits.totalBytes - total)); total += bytes.length
        records.push({ path: name, type: 'file', bytes: bytes.length, sha256: sha(bytes), identity: identity.snapshot(stat) })
      }
    }
  }
  await walk(profile, '', 0); await guard()
  return { records, totalBytes: total, sourceFingerprint: sha(JSON.stringify(records)), contentFingerprint: sha(JSON.stringify(content(records))) }
}
function content(records) { return records.map(({ path, type, bytes, sha256 }) => type === 'file' ? { path, type, bytes, sha256 } : { path, type }) }
async function copyProfile(source, target, options = {}) {
  scoped(source); scoped(target)
  if (source === target || within(source, target) || within(target, source)) fail('UNSAFE_PROFILE')
  assert.equal(await fs.realpath(path.dirname(target)), path.dirname(target))
  try { await fs.lstat(target); fail('TARGET_EXISTS') } catch (error) { if (error.code !== 'ENOENT') throw error }
  const limits = budgets(options.limits), guard = options.assertCurrent || (() => {}), checkpoint = options.checkpoint || (async () => {})
  const before = await scan(source, { limits, assertCurrent: guard }); await guard(); await fs.mkdir(target)
  for (const record of before.records) {
    if (!record.path) continue
    await guard(); const destination = path.join(target, ...record.path.split('/')), parent = path.dirname(destination)
    if (await fs.realpath(target) !== target || await fs.realpath(parent) !== parent) fail('UNSAFE_PROFILE')
    if (record.type === 'directory') await fs.mkdir(destination)
    else {
      const file = path.join(source, ...record.path.split('/'))
      const bytes = await readBounded(fs, path.dirname(file), path.basename(file), Math.min(limits.fileBytes, record.bytes))
      if (bytes.length !== record.bytes || sha(bytes) !== record.sha256) fail('PROFILE_CHANGED')
      let handle
      try { handle = await fs.open(destination, 'wx', 0o600); await handle.writeFile(bytes); await handle.sync() } finally { if (handle) await handle.close() }
      await checkpoint('copied-file', { path: record.path })
    }
  }
  await guard(); const after = await scan(source, { limits, assertCurrent: guard })
  if (after.sourceFingerprint !== before.sourceFingerprint) fail('PROFILE_CHANGED')
  const copied = await scan(target, { limits, assertCurrent: guard })
  if (copied.contentFingerprint !== before.contentFingerprint) fail('COPY_CHANGED')
  await guard()
  return { version: 1, complete: true, source, target, files: before.records.filter(row => row.type === 'file').length, totalBytes: before.totalBytes, sourceFingerprint: before.sourceFingerprint, contentFingerprint: before.contentFingerprint }
}
module.exports = { LIMITS, copyProfile, scan, scoped }
