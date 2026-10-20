// Loopback only, no browser. Negative probes are synthetic owned sentinels;
// never read a user's .env, credentials or external system files.
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { randomUUID, createHash } = require('node:crypto')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
let server, collision, outsideFolder, envProbe, report, reportPath
function get(port, resource, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path: resource, headers: { Host: 'localhost:' + port, ...headers }, timeout: 5000 }, response => {
      const chunks = []; let total = 0
      response.on('data', chunk => { total += chunk.length; if (total > 2 * 1024 * 1024) response.destroy(Error('Probe response exceeds budget')); else chunks.push(chunk) })
      response.on('error', reject); response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    request.on('timeout', () => request.destroy(Error('Loopback probe timeout'))); request.on('error', reject)
  })
}
async function main() {
  await fs.mkdir(artifacts, { recursive: true }); const directory = await fs.mkdtemp(path.join(artifacts, 'm1-vite-boundary-')); reportPath = path.join(directory, 'report.json')
  report = { protocol: 'm1-vite-boundary/1', testedAt: new Date().toISOString(), scope: 'Actual upgraded Vite API/HTTP on isolated loopback port; owned synthetic sentinels only, no browser or user credentials', completed: false, passed: false, cases: [], sourceHashes: {} }
  for (const file of ['vite.config.mjs', 'package.json', 'package-lock.json', 'build/personal-csp.cjs', 'build/dev-boundary.mjs', 'scripts/m1-vite-boundary.cjs']) report.sourceHashes[file] = createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex')
  const { createServer } = await import('vite')
  server = await createServer({ configFile: path.join(root, 'vite.config.mjs'), mode: 'test', optimizeDeps: { force: true }, server: { port: 0 }, customLogger: { info() {}, warn() {}, warnOnce() {}, error() {}, clearScreen() {}, hasErrorLogged: () => false, hasWarned: false } })
  assert.deepEqual(server.config.optimizeDeps.entries, ['index.html']); report.scanEntries = server.config.optimizeDeps.entries
  await server.listen(); const address = server.httpServer.address(), port = address.port
  assert.equal(address.address, '127.0.0.1'); report.boundAddress = address.address
  for (const resource of ['/', '/src/main.js', '/src/views/LocalSettings.vue', '/@vite/client', '/@id/__x00__plugin-vue:export-helper']) { const response = await get(port, resource); assert.equal(response.status, 200, resource); report.cases.push({ name: 'positive', resource, status: response.status }) }
  const foreign = await get(port, '/', { Host: 'foreign.invalid' }); assert.equal(foreign.status, 403); report.cases.push({ name: 'foreign-host', status: foreign.status })
  const crossOrigin = await get(port, '/', { Origin: 'https://foreign.invalid' }); assert.equal(crossOrigin.headers['access-control-allow-origin'], undefined); report.cases.push({ name: 'foreign-origin-no-cors-grant', status: crossOrigin.status, crossOriginGranted: false })
  outsideFolder = await fs.mkdtemp(path.join(path.resolve(root, '..'), '.m1-vite-outside-'))
  const outside = path.join(outsideFolder, 'sentinel.txt'), inside = path.join(directory, 'sentinel.txt'), certificate = path.join(root, '.m1-synthetic-' + randomUUID() + '.pem')
  envProbe = path.join(root, '.env.m1-synthetic-' + randomUUID())
  const token = 'SYNTHETIC-BOUNDARY-' + randomUUID()
  const owned = [outside, inside, envProbe, certificate]; for (const file of owned) await fs.writeFile(file, token, { flag: 'wx' })
  // Place the alias outside deny-glob directories, so its refusal actually
  // exercises canonical-root validation instead of ui-artifacts' own deny.
  const alias = path.join(root, '.m1-vite-alias-' + randomUUID()); await fs.symlink(outsideFolder, alias, process.platform === 'win32' ? 'junction' : 'dir')
  report.cleanupLinks = [alias]
  report.cleanupFiles = [certificate] // fixed synthetic path only; cleanup never follows response paths.
  const escaped = file => encodeURI(file.replace(/\\/g, '/'))
  const targets = [
    { name: 'outside-allow-root', url: '/@fs/' + escaped(outside) },
    { name: 'outside-encoded-colon', url: '/@fs/' + escaped(outside).replace(':', '%3A') },
    { name: 'inside-protected-artifacts', url: '/' + escaped(path.relative(root, inside)) },
    { name: 'sensitive-env', url: '/' + path.basename(envProbe) },
    { name: 'sensitive-certificate', url: '/' + path.basename(certificate) },
    { name: 'internal-main-source', url: '/electron/main.js' },
    { name: 'internal-main-uppercase', url: '/ELECTRON/main.js' },
    { name: 'internal-main-encoded', url: '/%65lectron/main.js' },
    { name: 'internal-main-double-encoded', url: '/%2565lectron/main.js' },
    { name: 'outside-junction', url: '/' + escaped(path.relative(root, path.join(alias, 'sentinel.txt'))) },
    { name: 'lock-file', url: '/package-lock.json' }
  ]
  for (const target of targets) for (const query of ['', '?raw', '?url', '?import']) {
    const response = await get(port, target.url + query)
    report.failedProbe = { name: target.name, query, status: response.status, contentType: response.headers['content-type'], htmlFallback: /^<!doctype html>/i.test(response.text.trim()), assetModule: /^export default\b/.test(response.text.trim()) }
    assert.equal(response.text.includes(token), false, target.name + query)
    assert.ok([400, 403, 404].includes(response.status), target.name + query + ' must explicitly refuse, got ' + response.status)
    report.cases.push({ name: target.name, query, status: response.status, sentinelLeaked: false })
    delete report.failedProbe
  }
  for (const resource of ['/__open-in-editor?file=synthetic-not-opened', '/@fs/../synthetic', '/@id/C:/synthetic/sentinel.txt', '/@id/file:///C:/synthetic/sentinel.txt', '/%E0%A4%A']) {
    const response = await get(port, resource); assert.ok([400, 403].includes(response.status)); report.cases.push({ name: 'ambiguous-or-editor-endpoint-refused', status: response.status })
  }
  collision = await createServer({ configFile: path.join(root, 'vite.config.mjs'), mode: 'test', server: { port }, customLogger: { info() {}, warn() {}, warnOnce() {}, error() {}, clearScreen() {}, hasErrorLogged: () => false, hasWarned: false } })
  await assert.rejects(collision.listen(), /already in use|EADDRINUSE/i); report.cases.push({ name: 'occupied-port-refused', strictPort: true })
  await fs.rmdir(alias); report.cleanupLinks = []; assert.equal(await fs.readFile(outside, 'utf8'), token)
  await fs.unlink(certificate); report.cleanupFiles = []
  report.completed = true; report.passed = true; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: true, cases: report.cases.length }))
}
main().catch(async error => { console.error(error); process.exitCode = 1; if (report) { report.error = error.message; await fs.writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ reportPath, passed: false })) } }).finally(async () => {
  if (collision) await collision.close().catch(() => {}); if (server) await server.close().catch(() => {})
  if (envProbe) await fs.unlink(envProbe).catch(() => {})
  for (const alias of report?.cleanupLinks || []) if (path.dirname(alias) === root && /^\.m1-vite-alias-[a-f0-9-]{36}$/.test(path.basename(alias))) await fs.rmdir(alias).catch(() => {})
  for (const file of report?.cleanupFiles || []) if (path.dirname(file) === root && /^\.m1-synthetic-[a-f0-9-]{36}\.pem$/.test(path.basename(file))) await fs.unlink(file).catch(() => {})
  if (outsideFolder && path.dirname(outsideFolder) === path.resolve(root, '..') && path.basename(outsideFolder).startsWith('.m1-vite-outside-')) { await fs.unlink(path.join(outsideFolder, 'sentinel.txt')).catch(() => {}); await fs.rmdir(outsideFolder).catch(() => {}) }
})
