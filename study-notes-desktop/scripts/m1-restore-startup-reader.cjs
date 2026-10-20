// Independent fresh-process startup probe; reads only an isolated test root.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createDataCoordinator } = require('../electron/data-coordinator')
async function main() {
  const artifacts = await fs.realpath(path.resolve(__dirname, '../ui-artifacts')), root = await fs.realpath(process.argv[2])
  if (!root.startsWith(artifacts + path.sep)) throw Error('Only isolated test roots are allowed')
  const c = await createDataCoordinator(root)
  console.log(JSON.stringify({ pid: process.pid, phase: c.status().phase, epoch: c.status().epoch }))
}
main().catch(() => { console.error('Isolated startup probe failed'); process.exitCode = 1 })
