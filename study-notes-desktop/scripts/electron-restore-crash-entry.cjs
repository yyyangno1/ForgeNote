// Test-only main entry. No production flag or renderer-accessible test API.
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { control, pause } = require('./m1-restore-crash-hook.cjs')
const config = control(), audit = require('../electron/restore-audit')
const writeAudit = audit.writeRestoreAudit
audit.writeRestoreAudit = async (...args) => {
  await writeAudit(...args)
  await pause(config, 'audit-' + args[2] + '-synced')
}
const transport = require('../electron/restore-process')
transport.spawnRestoreUtility = () => {
  const { utilityProcess, app } = require('electron')
  const child = utilityProcess.fork(path.join(__dirname, 'm1-restore-crash-host.cjs'), [], {
    env: { ...transport.cleanEnvironment(), NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: config.profile },
    execArgv: [], stdio: 'ignore', serviceName: 'Study Notes Restore Isolated Crash Test'
  })
  let retainedPid = child.pid
  child.on('spawn', () => { retainedPid = child.pid })
  globalThis.__m1CrashUtilityPid = () => retainedPid
  const events = new EventEmitter()
  child.on('message', value => events.emit('message', value)); child.on('exit', code => events.emit('exit', code)); child.on('error', () => events.emit('fault'))
  return Object.assign(events, { postMessage: packet => child.postMessage(packet), kill: () => child.kill(), getPid: () => child.pid, rss: () => (app.getAppMetrics().find(row => row.pid === child.pid)?.memory?.workingSetSize || 0) * 1024 })
}
require('./electron-test-entry.cjs')
