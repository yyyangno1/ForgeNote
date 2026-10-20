// Exact filesystem identity. Never reconstruct lost bits from a Number stat.
const IDENTITY_VERSION = 'exact-stat/1'
const OPTIONS = Object.freeze({ bigint: true })
const FIELDS = ['dev', 'ino', 'size', 'nlink', 'mtimeNs', 'ctimeNs']
function exact(stat) {
  if (!stat || FIELDS.some(key => typeof stat[key] !== 'bigint') || ['dev', 'ino', 'size', 'nlink'].some(key => stat[key] < 0n) || ['isFile', 'isDirectory', 'isSymbolicLink'].some(key => typeof stat[key] !== 'function')) {
    throw Object.assign(Error('无法精确核对文件身份，已停止读取。'), { code: 'EXACT_IDENTITY_UNAVAILABLE' })
  }
  return stat
}
const lstat = async (io, file) => exact(await io.lstat(file, OPTIONS))
const stat = async (io, file) => exact(await io.stat(file, OPTIONS))
const fstat = async handle => exact(await handle.stat(OPTIONS))
function same(a, b) { exact(a); exact(b); return ['dev', 'ino', 'size', 'nlink', 'mtimeNs', 'ctimeNs'].every(key => a[key] === b[key]) }
function sameIdentity(a, b) { exact(a); exact(b); return a.dev === b.dev && a.ino === b.ino }
function identity(value) { exact(value); return { dev: value.dev.toString(), ino: value.ino.toString() } }
function snapshot(value) { exact(value); return { identityVersion: IDENTITY_VERSION, ...identity(value), size: value.size.toString(), mtimeNs: value.mtimeNs.toString(), ctimeNs: value.ctimeNs.toString() } }
function exceeds(value, limit) {
  exact(value)
  if (!Number.isSafeInteger(limit) || limit < 0) throw Error('文件字节预算无效。')
  return value.size > BigInt(limit)
}
module.exports = { IDENTITY_VERSION, exact, lstat, stat, fstat, same, sameIdentity, identity, snapshot, exceeds }
