// No redirect and no production hooks. Only journal mkdtemp ownership in controlled Node tests.
const fs = require('node:fs'), path = require('node:path'), { randomUUID } = require('node:crypto')
const { stable, atomicJSON } = require('./test-artifact-policy.cjs')
const directory = process.env.STUDY_NOTES_TEST_RETENTION
if (directory) {
  const root = path.resolve(__dirname, '../ui-artifacts')
  if (path.resolve(directory) !== directory || path.dirname(path.dirname(directory)) !== root || path.basename(directory) !== 'retention') throw Error('Invalid retention control path')
  stable(directory, true); stable(path.join(directory, 'owner.json'))
  const owners = path.join(directory, 'owners'), ownerIdentity = stable(owners, true)
  const config = JSON.parse(fs.readFileSync(path.join(directory, 'owner.json')))
  if (config.version !== 1 || config.artifactRoot !== root || config.runRoot !== path.dirname(directory)) throw Error('Invalid retention owner')
  if (!/^(?:m1-execution-implementation|retention-selftest)-[A-Za-z0-9]{6}$/.test(path.basename(config.runRoot))) throw Error('Unregistered retention run')
  if (!/^[a-f0-9-]{36}$/.test(config.token)) throw Error('Invalid run token')
  stable(root, true); if (JSON.stringify(stable(config.runRoot, true)) !== JSON.stringify(config.runIdentity)) throw Error('Retention root replaced')
  function record(value) {
    const returned = Buffer.isBuffer(value) ? value.toString() : value
    if (typeof returned !== 'string') return
    const file = path.resolve(returned)
    if (path.dirname(file) !== root) return
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*-[A-Za-z0-9]{6}$/.test(path.basename(file))) throw Error('Unregistered temporary directory')
    if (JSON.stringify(stable(owners, true)) !== JSON.stringify(ownerIdentity)) throw Error('Ownership directory replaced')
    atomicJSON(path.join(owners, process.pid + '-' + randomUUID() + '.json'), { version: 1, token: config.token, pid: process.pid, path: file, identity: stable(file, true) })
  }
  const promises = require('node:fs/promises'), asyncTemp = promises.mkdtemp, callbackTemp = fs.mkdtemp, syncTemp = fs.mkdtempSync
  promises.mkdtemp = async function (...args) { const result = await asyncTemp.apply(this, args); record(result); return result }
  fs.mkdtempSync = function (...args) { const result = syncTemp.apply(this, args); record(result); return result }
  fs.mkdtemp = function (...args) { if (typeof args.at(-1) !== 'function') return callbackTemp.apply(this, args); const callback = args.pop(); return callbackTemp.call(this, ...args, (error, value) => { if (error) return callback(error); try { record(value) } catch (failure) { return callback(failure) } callback(null, value) }) }
}
