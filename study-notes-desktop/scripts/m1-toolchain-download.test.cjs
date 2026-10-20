const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs/promises')
const path = require('node:path')
const { fork } = require('node:child_process')
const { randomUUID, createHash } = require('node:crypto')
const { cleanEnvironment } = require('../electron/restore-process')
const { NodeHttpExecutor } = require('builder-util/out/nodeHttpExecutor')
const { configureRequestOptionsFromUrl } = require('builder-util-runtime')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
async function listen(handler) { const server = http.createServer(handler); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); return server }
async function close(server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
function child(folder, origin, mode, artifact, filename, proxy) {
  return new Promise((resolve, reject) => {
    const env = { ...cleanEnvironment(), TEMP: path.join(folder, 'tmp'), TMP: path.join(folder, 'tmp'), ELECTRON_BUILDER_CACHE: path.join(folder, 'cache') }
    if (mode === 'proxy' || mode === 'no-proxy') Object.assign(env, { ELECTRON_GET_USE_PROXY: '1', GLOBAL_AGENT_HTTP_PROXY: proxy, GLOBAL_AGENT_SOCKET_CONNECTION_TIMEOUT: '3000', ...(mode === 'no-proxy' ? { GLOBAL_AGENT_NO_PROXY: '127.0.0.1' } : {}) })
    const process = fork(path.join(__dirname, 'm1-toolchain-download-child.cjs'), [folder, origin, mode, artifact, filename], { windowsHide: true, env, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    let value, timedOut = false
    process.on('message', message => { value = message })
    const timer = setTimeout(() => { timedOut = true; process.kill('SIGKILL') }, 15000)
    process.once('error', error => { clearTimeout(timer); reject(error) })
    process.once('exit', code => { clearTimeout(timer); if (timedOut || code !== 0 || !value || value.harnessError) reject(Error('Isolated artifact download harness failed')); else resolve(value) })
  })
}
for (const mode of ['direct', 'proxy', 'no-proxy', 'bad-checksum']) test('限定代理override的真实父下载器：' + mode, async () => {
  await fs.mkdir(artifacts, { recursive: true }); const folder = await fs.mkdtemp(path.join(artifacts, 'm1-build-download-')); await fs.mkdir(path.join(folder, 'tmp'))
  const artifact = 'm1-synthetic-' + randomUUID(), filename = artifact + '-v44.8.0-win32-x64.zip', bytes = Buffer.from('PK-SYNTHETIC-ARTIFACT-NOT-EXECUTABLE'), hash = createHash('sha256').update(bytes).digest('hex')
  let downloads = 0, checksums = 0, proxied = 0
  const provider = await listen((request, response) => {
    if (request.url === '/download/' + filename) { downloads++; response.writeHead(200, { 'Content-Length': bytes.length }); response.end(bytes) }
    else if (request.url === '/download/SHASUMS256.txt') { checksums++; response.end((mode === 'bad-checksum' ? '0'.repeat(64) : hash) + ' *' + filename + '\n') }
    else { response.statusCode = 404; response.end() }
  })
  const origin = 'http://127.0.0.1:' + provider.address().port
  const proxy = await listen((request, response) => {
    proxied++
    let target; try { target = new URL(request.url) } catch { response.writeHead(400); response.end(); return }
    if (target.origin !== origin) { response.writeHead(403); response.end(); return }
    const upstream = http.request(target, { method: request.method, headers: { ...request.headers, host: target.host }, timeout: 3000 }, returned => { response.writeHead(returned.statusCode, returned.headers); returned.pipe(response) })
    upstream.on('timeout', () => upstream.destroy()); upstream.on('error', () => { response.writeHead(502); response.end() }); request.pipe(upstream)
  })
  try {
    const result = await child(folder, origin, mode, artifact, filename, 'http://127.0.0.1:' + proxy.address().port)
    assert.equal(result.ok, mode !== 'bad-checksum'); assert.ok(downloads >= 1 && checksums >= 1)
    if (mode === 'bad-checksum') assert.equal(result.checksumRejected, true)
    else { assert.equal(result.hash, hash); assert.equal(result.insideRoot, true) }
    assert.equal(result.proxyPresent, mode === 'proxy' || mode === 'no-proxy')
    assert.equal(proxied > 0, mode === 'proxy', 'NO_PROXY must actually bypass the configured proxy')
  } finally { await close(proxy); await close(provider) }
})

test('打包HTTP鉴权：同源保留、跨源去除合成凭据，循环重定向有界', async () => {
  // Run in this isolated Node test process, never with the user's proxy config.
  for (const key of Object.keys(process.env)) if (/^(?:https?|all|no)_proxy$/i.test(key)) delete process.env[key]
  const observed = []; let origin, foreign, loops = 0
  const second = await listen((request, response) => { observed.push({ where: 'foreign', auth: request.headers.authorization, api: request.headers['x-api-key'], cookie: request.headers.cookie, ordinary: request.headers['x-ordinary'] }); response.end('ok') })
  foreign = 'http://127.0.0.1:' + second.address().port
  const first = await listen((request, response) => {
    if (request.url === '/loop') { loops++; response.writeHead(302, { Location: origin + '/loop' }); response.end() }
    else if (request.url === '/cross') { response.writeHead(302, { Location: foreign + '/final' }); response.end() }
    else if (request.url === '/same') { response.writeHead(302, { Location: origin + '/final' }); response.end() }
    else { observed.push({ where: 'same', auth: request.headers.authorization, api: request.headers['x-api-key'], cookie: request.headers.cookie, ordinary: request.headers['x-ordinary'] }); response.end('ok') }
  })
  origin = 'http://127.0.0.1:' + first.address().port
  const executor = new NodeHttpExecutor(), headers = { Authorization: 'Bearer SYNTHETIC-ONLY', 'X-API-Key': 'SYNTHETIC-ONLY', Cookie: 'synthetic=only', 'X-Ordinary': 'keep' }
  try {
    for (const route of ['/same', '/cross']) assert.equal(await executor.request(configureRequestOptionsFromUrl(origin + route, { headers: { ...headers }, timeout: 3000 })), 'ok')
    const same = observed.find(row => row.where === 'same'), cross = observed.find(row => row.where === 'foreign')
    assert.equal(same.auth, headers.Authorization); assert.equal(same.api, headers['X-API-Key']); assert.equal(same.cookie, headers.Cookie)
    assert.equal(cross.auth, undefined); assert.equal(cross.api, undefined); assert.equal(cross.cookie, undefined); assert.equal(cross.ordinary, 'keep')
    await assert.rejects(executor.request(configureRequestOptionsFromUrl(origin + '/loop', { timeout: 3000 })), /redirect/i)
    assert.ok(loops > 1 && loops <= 12)
  } finally { await close(first); await close(second) }
})
