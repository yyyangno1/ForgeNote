const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createProductionVerifier, packagedMetadata } = require('./m1-package-provenance.cjs')
const { archiveEntryPath } = require('./m1-candidate-build.cjs')
for (const kind of ['production-hoisted', 'development-version', 'tampered-code', 'tampered-dependencies']) test('ASAR生产来源：' + kind, async () => {
  const archive = require('@electron/asar'), artifacts = path.resolve(__dirname, '../ui-artifacts')
  await fs.mkdir(artifacts, { recursive: true }); const base = await fs.mkdtemp(path.join(artifacts, 'm1-production-origin-'))
  const source = path.join(base, 'installed'), packed = path.join(base, 'packed'), asar = path.join(base, 'fixture.asar')
  const metadata = { name: 'synthetic-package', version: '2.0.0', main: 'index.js', dependencies: { 'runtime-dependency': '^1.0.0' }, scripts: { test: 'not-run' }, bugs: 'synthetic-only', keywords: ['synthetic'], gitHead: 'old' }
  const production = path.join(source, 'node_modules/parent/node_modules/synthetic-package'), development = path.join(source, 'node_modules/synthetic-package')
  for (const directory of [production, development, path.join(packed, 'node_modules/synthetic-package')]) await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(path.join(production, 'package.json'), JSON.stringify(metadata)); await fs.writeFile(path.join(production, 'index.js'), 'SYNTHETIC-PRODUCTION')
  await fs.writeFile(path.join(development, 'package.json'), JSON.stringify({ ...metadata, version: '5.0.0' })); await fs.writeFile(path.join(development, 'index.js'), 'SYNTHETIC-DEV')
  const built = packagedMetadata(metadata)
  if (kind === 'development-version') built.version = '5.0.0'
  if (kind === 'tampered-dependencies') built.dependencies['runtime-dependency'] = '^9.0.0'
  await fs.writeFile(path.join(packed, 'node_modules/synthetic-package/package.json'), JSON.stringify(built))
  await fs.writeFile(path.join(packed, 'node_modules/synthetic-package/index.js'), kind === 'tampered-code' ? 'TAMPERED' : 'SYNTHETIC-PRODUCTION')
  await archive.createPackage(packed, asar)
  const lock = { packages: { 'node_modules/synthetic-package': { version: '5.0.0', dev: true }, 'node_modules/parent/node_modules/synthetic-package': { version: '2.0.0' } } }
  const verifier = await createProductionVerifier(source, lock)
  const check = async () => {
    for (const name of archive.listPackage(asar)) {
      const { logical, native } = archiveEntryPath(name), stat = archive.statFile(asar, native, false)
      if (!stat.files) await verifier.verify(archive, asar, logical, archive.extractFile(asar, native))
    }
  }
  if (kind === 'production-hoisted') { await check(); assert.equal(verifier.summary()[0].relocated, true); assert.equal(verifier.summary()[0].checkedFiles, 2) }
  else await assert.rejects(check())
  assert.equal(await fs.readFile(path.join(production, 'index.js'), 'utf8'), 'SYNTHETIC-PRODUCTION')
})
