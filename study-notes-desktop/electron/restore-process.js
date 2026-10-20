// The production worker has its own process/heap. Never use renderer-supplied
// module paths or inherited Node debug/report flags. Node forks are test adapters.
const path = require('node:path')
const { EventEmitter } = require('node:events')
function cleanEnvironment() {
  const allowed = new Set(['path', 'systemroot', 'windir', 'temp', 'tmp', 'lang', 'lc_all'])
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.has(name.toLowerCase())))
}
function spawnRestoreUtility({ heapMiB }) {
  const { utilityProcess, app } = require('electron')
  const child = utilityProcess.fork(path.join(__dirname, 'restore-host.js'), [], { env: cleanEnvironment(), execArgv: [], stdio: 'ignore', serviceName: 'Study Notes Restore' })
  const events = new EventEmitter()
  child.on('message', packet => events.emit('message', packet))
  child.on('exit', code => events.emit('exit', code))
  child.on('error', () => events.emit('fault')) // Do not retain the V8 diagnostic report.
  return Object.assign(events, {
    postMessage: packet => child.postMessage(packet), kill: () => child.kill(),
    getPid: () => child.pid,
    rss: () => (app.getAppMetrics().find(row => row.pid === child.pid)?.memory?.workingSetSize || 0) * 1024
  })
}
module.exports = { cleanEnvironment, spawnRestoreUtility }
