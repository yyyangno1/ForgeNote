// Exact executed-script matching; only the observed Electron30 sandbox wrapper.
const path = require('node:path'), { fileURLToPath } = require('node:url'), assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const PREFIX = '(function(require, process, Buffer, global, setImmediate, clearImmediate, exports, module) {\n  '
const SUFFIX = '\n  })'
const sha = value => createHash('sha256').update(value).digest('hex')
function matchPreload({ source, url, version, expectedPath, expectedBytes }) {
  assert.ok(['30.5.1', '44.8.0'].includes(version)); assert.ok(Buffer.isBuffer(expectedBytes) && expectedBytes.length > 0 && expectedBytes.length <= 1024 * 1024)
  if (typeof source !== 'string' || Buffer.byteLength(source) > 1024 * 1024 + 256 || typeof url !== 'string') return null
  let file
  try { file = url.startsWith('file:') ? fileURLToPath(url) : path.isAbsolute(url) ? path.normalize(url) : null } catch { return null }
  const sourceHash = sha(expectedBytes), executedHash = sha(source)
  if (file === expectedPath && executedHash === sourceHash) return { path: expectedPath, sourceHash, executedHash, wrapper: 'none' }
  if (version === '30.5.1' && url === '' && executedHash === sha(Buffer.concat([Buffer.from(PREFIX), expectedBytes, Buffer.from(SUFFIX)]))) return { path: expectedPath, sourceHash, executedHash, wrapper: 'electron30-observed-sandbox/1' }
  return null
}
module.exports = { matchPreload, PREFIX, SUFFIX }
