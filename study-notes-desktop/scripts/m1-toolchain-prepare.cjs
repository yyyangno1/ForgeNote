// Integrity-bound two-line backport for an unpublished upstream redirect fix.
// This maintains development tooling only; it is excluded from application files.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const project = path.resolve(__dirname, '..')
const PATCH = Object.freeze({
  version: '9.7.0',
  beforeHash: '13050c5e047556326a2a17bc991dcf1e0f58b20409e0476486a6fd0ed6c577f6',
  afterHash: '87392a87b481602155e4501a75f84c7227b193a210fd4863075673b5a17d7b88',
  replacements: [
    ['this.doApiRequest(options, cancellationToken, requestProcessor, redirectCount).then', 'this.doApiRequest(options, cancellationToken, requestProcessor, redirectCount + 1).then'],
    ['this.doApiRequest(HttpExecutor.prepareRedirectUrlOptions(redirectUrl, options), cancellationToken, requestProcessor, redirectCount).then', 'this.doApiRequest(HttpExecutor.prepareRedirectUrlOptions(redirectUrl, options), cancellationToken, requestProcessor, redirectCount + 1).then']
  ]
})
const hash = value => createHash('sha256').update(value).digest('hex')
const within = (root, file) => { const relative = path.relative(root, file); return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) }
const fail = () => { throw Error('Toolchain dependency does not match the reviewed version/file; no automatic patch was applied.') }
// Bootstrap stays self-contained for isolated npm-ci/postinstall; no application
// module dependency. Never reconstruct a rounded Number identity as a BigInt.
const STAT_FIELDS = ['dev', 'ino', 'nlink', 'size', 'mode', 'mtimeNs', 'ctimeNs']
function exactStat(value) { if (STAT_FIELDS.some(key => typeof value[key] !== 'bigint') || ['dev', 'ino', 'nlink', 'size', 'mode'].some(key => value[key] < 0n)) fail(); return value }
async function prepareToolchain(options = {}) {
  const io = options.io || fs, sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const directory = path.resolve(options.runtimeDirectory || path.dirname(require.resolve('builder-util-runtime/package.json')))
  if (!within(path.join(project, 'node_modules'), directory) && !within(path.join(project, 'ui-artifacts'), directory)) fail()
  const canonical = await io.realpath(directory)
  if (!within(await io.realpath(path.join(project, 'node_modules')), canonical) && !within(await io.realpath(path.join(project, 'ui-artifacts')), canonical)) fail()
  const metadata = JSON.parse(await io.readFile(path.join(canonical, 'package.json'), 'utf8'))
  if (metadata.version !== PATCH.version) fail()
  const target = path.join(canonical, 'out/httpExecutor.js'), relativeTarget = 'out' + path.sep + 'httpExecutor.js'
  async function readCurrent() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const stat = exactStat(await io.lstat(target, { bigint: true }))
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size > 128n * 1024n || path.relative(canonical, await io.realpath(target)) !== relativeTarget) fail()
      const bytes = await io.readFile(target), after = exactStat(await io.lstat(target, { bigint: true }))
      if (STAT_FIELDS.some(key => stat[key] !== after[key])) continue
      return { bytes, digest: hash(bytes), mode: stat.mode }
    }
    fail()
  }
  const original = await readCurrent()
  if (original.digest === PATCH.afterHash) return { status: 'already-prepared', version: PATCH.version, publishedFileHash: PATCH.beforeHash, preparedFileHash: PATCH.afterHash }
  if (original.digest !== PATCH.beforeHash) fail()
  let text = original.bytes.toString('utf8')
  for (const [before, after] of PATCH.replacements) { if (text.split(before).length !== 2) fail(); text = text.replace(before, after) }
  text = text.endsWith('\n') ? text : text + '\n'
  const bytes = Buffer.from(text); if (hash(bytes) !== PATCH.afterHash) fail()
  const temporary = path.join(canonical, 'out/.m1-redirect-' + randomUUID() + '.tmp')
  let handle
  try {
    handle = await io.open(temporary, 'wx', Number(original.mode & 0o777n)); await handle.writeFile(bytes); await handle.sync(); await handle.close(); handle = null
    for (let attempt = 0; ; attempt++) {
      const current = await readCurrent()
      if (current.digest === PATCH.afterHash) return { status: 'already-prepared', version: PATCH.version, publishedFileHash: PATCH.beforeHash, preparedFileHash: PATCH.afterHash }
      if (current.digest !== PATCH.beforeHash) fail()
      try { await io.rename(temporary, target); break }
      catch (error) { if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 4) throw error; await sleep([25, 50, 100, 250][attempt]) }
    }
    if ((await readCurrent()).digest !== PATCH.afterHash) fail()
    return { status: 'prepared', version: PATCH.version, publishedFileHash: PATCH.beforeHash, preparedFileHash: PATCH.afterHash }
  } finally { if (handle) await handle.close(); await io.unlink(temporary).catch(() => {}) }
}
if (require.main === module) prepareToolchain().then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { prepareToolchain, PATCH, hash }
