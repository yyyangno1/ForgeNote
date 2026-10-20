// Clean subprocess only. Never inherits the user's proxy, debug or credentials.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { createRequire } = require('node:module')
async function main() {
  const [folder, origin, mode, artifactName, fileName] = process.argv.slice(2)
  const artifacts = await fs.realpath(path.resolve(__dirname, '../ui-artifacts')), canonical = await fs.realpath(folder)
  if (!canonical.startsWith(artifacts + path.sep) || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !['direct', 'proxy', 'no-proxy', 'bad-checksum'].includes(mode) || !/^m1-synthetic-[a-f0-9-]+$/.test(artifactName) || fileName !== artifactName + '-v44.8.0-win32-x64.zip') throw Error('Invalid isolated download test')
  const parentRequire = createRequire(path.resolve(__dirname, '../node_modules/app-builder-lib/package.json'))
  const { downloadElectronArtifactZip } = parentRequire('./out/util/electronGet.js')
  const proxyPresent = Boolean(global.GLOBAL_AGENT)
  try {
    const file = await downloadElectronArtifactZip({ cacheDir: path.join(canonical, 'cache'), platformName: 'win32', arch: 'x64', version: '44.8.0', artifactName, electronDownload: { mirrorOptions: { resolveAssetURL: async details => origin + '/download/' + (details.artifactName === 'SHASUMS256.txt' ? 'SHASUMS256.txt' : fileName) }, downloadOptions: { retry: { limit: 0 }, timeout: { request: 3000 } } } })
    if (!path.resolve(file).startsWith(canonical + path.sep)) throw Error('Download escaped test root')
    const bytes = await fs.readFile(file)
    process.send({ ok: true, proxyPresent, hash: createHash('sha256').update(bytes).digest('hex'), insideRoot: true })
  } catch (error) { process.send({ ok: false, proxyPresent, checksumRejected: /checksum/i.test(error.message) }) }
}
main().catch(() => { if (process.send) process.send({ harnessError: true }); process.exitCode = 1 })
