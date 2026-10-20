// Preserve only build metadata and the public old runtime, never any user profile.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const root = path.resolve(__dirname, '..'), artifacts = path.join(root, 'ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
async function main() {
  await fs.mkdir(artifacts, { recursive: true })
  const folder = await fs.mkdtemp(path.join(artifacts, 'm1-runtime-baseline-'))
  const hashes = {}
  for (const file of ['package.json', 'package-lock.json']) {
    await fs.copyFile(path.join(root, file), path.join(folder, file), require('node:fs').constants.COPYFILE_EXCL)
    hashes[file] = sha(await fs.readFile(path.join(folder, file)))
  }
  await fs.cp(path.join(root, 'node_modules/electron'), path.join(folder, 'electron'), { recursive: true, force: false, errorOnExist: true })
  const runtime = path.join(folder, 'electron/dist/electron.exe')
  hashes['electron/dist/electron.exe'] = sha(await fs.readFile(runtime))
  const version = JSON.parse(await fs.readFile(path.join(folder, 'electron/package.json'), 'utf8')).version
  const binaryVersion = (await fs.readFile(path.join(folder, 'electron/dist/version'), 'utf8')).trim()
  if (binaryVersion.replace(/^v/, '') !== version) throw Error('Old runtime metadata/binary version mismatch')
  const report = { createdAt: new Date().toISOString(), scope: 'Public runtime and build metadata only; no user profile or credentials', folder, runtime, version, binaryVersion, hashes, completed: true }
  await fs.writeFile(path.join(folder, 'snapshot.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
