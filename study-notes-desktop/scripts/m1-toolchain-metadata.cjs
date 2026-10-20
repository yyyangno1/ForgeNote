// Read-only, credential-free official npm metadata lookup. No npmrc, install or
// package lifecycle execution. Network and output bytes are bounded per lookup.
const https = require('node:https')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const requested = process.argv.slice(2)
if (requested.length > 12 || requested.some(value => !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/.test(value))) throw Error('Invalid metadata package names')
const packages = requested.length ? requested : ['vite', '@vitejs/plugin-vue', 'electron-builder', 'concurrently', 'wait-on', 'cross-env']
function lookup(name) {
  const source = 'https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest'
  return new Promise((resolve, reject) => {
    const request = https.get(source, { headers: { Accept: 'application/json' }, timeout: 15000 }, response => {
      if (response.statusCode !== 200) { response.resume(); reject(Error(name + ': metadata HTTP ' + response.statusCode)); return }
      const chunks = []; let total = 0
      response.on('data', chunk => { total += chunk.length; if (total > 2 * 1024 * 1024) response.destroy(Error('Metadata exceeds budget')); else chunks.push(chunk) })
      response.on('error', reject)
      response.on('end', () => {
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          resolve({ source, name, version: value.version, engines: value.engines, peerDependencies: value.peerDependencies, dependencies: value.dependencies, optionalDependencies: value.optionalDependencies, repository: value.repository, dist: { tarball: value.dist.tarball, integrity: value.dist.integrity, shasum: value.dist.shasum } })
        } catch (error) { reject(error) }
      })
    })
    request.on('timeout', () => request.destroy(Error(name + ': metadata timeout'))); request.on('error', reject)
  })
}
async function main() {
  const suffix = requested.length ? '-extra-' + createHash('sha256').update(JSON.stringify(packages)).digest('hex').slice(0, 8) : ''
  const results = await Promise.all(packages.map(lookup)), file = path.resolve(__dirname, '../ui-artifacts/m1-toolchain-registry' + suffix + '-2026-10-17.json')
  await fs.writeFile(file, JSON.stringify({ testedAt: new Date().toISOString(), scope: 'Official registry metadata; not installed-version or vulnerability acceptance', results }, null, 2))
  for (const { name, version, engines, peerDependencies, repository } of results) console.log(JSON.stringify({ name, version, engines, peerDependencies, repository }))
  console.log(JSON.stringify({ reportPath: file }))
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
