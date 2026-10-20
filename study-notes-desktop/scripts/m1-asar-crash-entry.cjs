// Adds audit gates and an explicitly recorded bootstrap around real ASAR modules.
const path = require('node:path')
const assert = require('node:assert/strict')
const { context, pause } = require('./m1-asar-crash-context.cjs')
const config = context(), audit = require(path.join(config.modules, 'restore-audit.js'))
const write = audit.writeRestoreAudit
audit.writeRestoreAudit = async (...args) => { await write(...args); await pause(config, 'audit-' + args[2] + '-synced') }
const { utilityProcess } = require('electron'), fork = utilityProcess.fork.bind(utilityProcess)
globalThis.__m1ASARCrash = { bootstrap: path.join(__dirname, 'm1-asar-crash-host.cjs'), requested: [] }
utilityProcess.fork = (file, args, options) => {
  assert.equal(file, path.join(config.modules, 'restore-host.js')); assert.deepEqual(args, []); assert.deepEqual(options.execArgv, [])
  __m1ASARCrash.requested.push({ file, execArgv: options.execArgv, stdio: options.stdio })
  return fork(__m1ASARCrash.bootstrap, args, { ...options, env: { ...options.env, NODE_ENV: 'test', STUDY_NOTES_TEST_PROFILE: config.profile, STUDY_NOTES_ASAR_REPORT: process.env.STUDY_NOTES_ASAR_REPORT } })
}
require('./m1-asar-test-entry.cjs')
