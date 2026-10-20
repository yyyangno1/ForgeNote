// Independent byte provenance for production packages relocated by the packager.
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function packagedMetadata(source) {
  const result = JSON.parse(JSON.stringify(source))
  const removed = new Set(['dist', 'gitHead', 'build', 'jspm', 'ava', 'xo', 'nyc', 'eslintConfig', 'contributors', 'bundleDependencies', 'tags', 'scripts', 'keywords', 'bugs'])
  const removeBabel = result.dependencies && typeof result.dependencies === 'object' && !Object.getOwnPropertyNames(result.dependencies).some(name => name.startsWith('babel'))
  for (const name of Object.keys(result)) if (name.startsWith('_') || removed.has(name) || (removeBabel && name === 'babel')) delete result[name]
  return result
}
async function createProductionVerifier(project, lock) {
  const origins = new Map(), packages = new Map()
  for (const [relative, value] of Object.entries(lock.packages)) if (relative && !value.dev) {
    let source
    try { source = JSON.parse(await fs.readFile(path.join(project, relative, 'package.json'))) } catch (error) { if (error.code === 'ENOENT' && value.optional) continue; throw error }
    assert.equal(source.version, value.version, 'Installed production version differs from lock')
    const identity = source.name + '@' + source.version, list = origins.get(identity) || []
    list.push({ relative, directory: path.join(project, relative), metadata: source }); origins.set(identity, list)
  }
  async function verify(archive, asar, file, bytes) {
    const packedRoot = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)(?:\/|$)/)?.[1]
    assert.ok(packedRoot, 'Expected a package file')
    let entry = packages.get(packedRoot)
    if (!entry) {
      const metadata = JSON.parse(archive.extractFile(asar, path.join(...packedRoot.split('/'), 'package.json')))
      const identity = metadata.name + '@' + metadata.version, possible = origins.get(identity)
      assert.ok(possible?.length, 'Unexpected/development package identity: ' + identity)
      entry = { packedRoot, identity, origins: possible, checkedFiles: 0 }; packages.set(packedRoot, entry)
    }
    const suffix = file.slice(packedRoot.length + 1)
    assert.ok(suffix && !suffix.split('/').some(value => !value || value === '.' || value === '..'))
    let match = false
    for (const source of entry.origins) {
      if (suffix === 'package.json') {
        try { assert.deepEqual(JSON.parse(bytes), packagedMetadata(source.metadata)); match = true } catch { /* Try other locked copies of this exact production identity. */ }
      } else {
        const target = path.join(source.directory, ...suffix.split('/'))
        try {
          const stat = await fs.lstat(target); assert.ok(stat.isFile() && !stat.isSymbolicLink())
          const relative = path.relative(await fs.realpath(source.directory), await fs.realpath(target))
          assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
          match = sha(await fs.readFile(target)) === sha(bytes)
        } catch (error) { if (error.code !== 'ENOENT') throw error }
      }
      if (match) break
    }
    assert.equal(match, true, 'Production file differs from every locked production origin: ' + file)
    entry.checkedFiles++
  }
  return { verify, summary: () => [...packages.values()].map(entry => ({ packedRoot: entry.packedRoot, identity: entry.identity, lockedOrigins: entry.origins.map(value => value.relative), relocated: !entry.origins.some(value => value.relative === entry.packedRoot), checkedFiles: entry.checkedFiles })) }
}
module.exports = { packagedMetadata, createProductionVerifier }
