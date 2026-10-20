// This is the sole main of an isolated test ASAR, never a production entry.
const { app, BrowserWindow } = require('electron')
const fs = require('original-fs')
const path = require('node:path')
let result, output
try {
  const expected = path.resolve(process.env.M1_EXPECTED_DATA)
  output = path.resolve(process.env.M1_PROBE_RESULT)
  const base = path.resolve(process.env.M1_PROBE_BASE)
  const within = file => { const relative = path.relative(base, file); return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) }
  if (!within(expected) || !within(output) || fs.realpathSync(base) !== base || fs.realpathSync(expected) !== expected) throw Error('Invalid isolated probe paths')
  const userData = app.getPath('userData'), sessionData = app.getPath('sessionData')
  result = { nonce: process.env.M1_PROBE_NONCE, pid: process.pid, isPackaged: app.isPackaged, electron: process.versions.electron, name: app.getName(), userDataMatches: userData === expected, sessionDataMatches: sessionData === expected, switchMatches: app.commandLine.getSwitchValue('user-data-dir') === expected, appPath: app.getAppPath(), windows: BrowserWindow.getAllWindows().length }
  result.passed = result.isPackaged === true && result.electron === '44.8.0' && result.userDataMatches && result.sessionDataMatches && result.switchMatches && result.windows === 0
  fs.writeFileSync(output, JSON.stringify(result, null, 2), { flag: 'wx' })
  app.exit(result.passed ? 0 : 2)
} catch (error) {
  if (output) try { fs.writeFileSync(output, JSON.stringify({ passed: false, error: 'Isolated path probe failed before any business code/window' }), { flag: 'wx' }) } catch {}
  app.exit(2)
}
