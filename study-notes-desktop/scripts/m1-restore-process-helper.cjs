// Tests only. Production uses Electron utilityProcess, never an injected executable.
const fs = require('node:fs/promises')
const path = require('node:path')
const { fork, execFile } = require('node:child_process')
const { EventEmitter } = require('node:events')
const { cleanEnvironment } = require('../electron/restore-process')
const { makeCorpus } = require('./m1-fixtures.cjs')
const { digest } = require('../electron/learning-policy')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
function nodeSpawner(options = {}) {
  return ({ heapMiB }) => {
    const child = fork(options.file || path.join(__dirname, '../electron/restore-host.js'), [], { execArgv: [], env: cleanEnvironment(), windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    const events = new EventEmitter(); let rss = 0
    child.on('message', packet => {
      if (typeof packet.rss === 'number') rss = packet.rss
      if (!options.filter || options.filter(packet) !== false) events.emit('message', packet)
      options.onPacket?.(packet, child)
    })
    child.on('exit', code => events.emit('exit', code)); child.on('error', () => events.emit('fault'))
    const transport = Object.assign(events, { getPid: () => child.pid, postMessage: packet => { if (!options.send || options.send(packet, child) !== false) child.send(packet) }, kill: () => options.denyKill ? false : child.kill('SIGKILL'), rss: () => options.rss ? options.rss() : rss, forceKill: () => child.kill('SIGKILL') })
    options.onSpawn?.(transport, child)
    return transport
  }
}
async function fixture({ scale = 'small', seed = 202, bad = false, change } = {}) {
  await fs.mkdir(artifacts, { recursive: true })
  const folder = await fs.mkdtemp(path.join(artifacts, 'm1-process-')), root = path.join(folder, 'personal'), backup = path.join(folder, 'selected')
  await fs.mkdir(path.join(root, 'learning'), { recursive: true }); await fs.mkdir(backup)
  const old = makeCorpus({ scale: 'small', seed: 101 }), input = makeCorpus({ scale, seed })
  await fs.writeFile(path.join(root, 'notes.json'), JSON.stringify(old.notes)); await fs.writeFile(path.join(root, 'learning/learning.json'), JSON.stringify(old.learning))
  if (bad) await fs.writeFile(path.join(root, 'active.json'), '{BAD-POINTER')
  if (change) change(input)
  const id = '2026-10-17T00-00-00-000Z-abcd1234', manifestPath = path.join(backup, 'backup-' + id + '.json'), notesPath = path.join(backup, 'notes-' + id + '.json'), learningPath = path.join(backup, 'learning-' + id + '.json')
  await fs.writeFile(notesPath, JSON.stringify(input.notes)); await fs.writeFile(learningPath, JSON.stringify(input.learning))
  await fs.writeFile(manifestPath, JSON.stringify({ version: 1, complete: true, id, files: [{ name: path.basename(notesPath), sha256: digest(input.notes) }, { name: path.basename(learningPath), sha256: digest(input.learning) }] }))
  return { folder, root, backup, manifestPath, notesPath, learningPath, old, input }
}
async function originalBytes(root) { return Promise.all(['notes.json', 'learning/learning.json'].map(async name => digest((await fs.readFile(path.join(root, name))).toString('base64')))) }
const readFresh = root => new Promise((resolve, reject) => execFile(process.execPath, [path.join(__dirname, 'm1-restore-startup-reader.cjs'), root], { windowsHide: true, env: cleanEnvironment(), maxBuffer: 65536, timeout: 5000 }, (error, stdout) => {
  if (error) { reject(error); return }
  try { resolve(JSON.parse(stdout)) } catch (error) { reject(error) }
}))
module.exports = { nodeSpawner, fixture, originalBytes, readFresh }
