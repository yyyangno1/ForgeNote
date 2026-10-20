// Sole main of an isolated synthetic ASAR; no business, windows or Session.
const { app, BrowserWindow } = require('electron'), fs = require('original-fs'), path = require('node:path')
try {
  const base = process.env.M1_PROBE_BASE, expected = process.env.M1_EXPECTED_DATA, output = process.env.M1_PROBE_RESULT
  const inside = value => typeof value === 'string' && path.isAbsolute(value) && value.startsWith(base + path.sep) && path.resolve(value) === value
  if (!inside(expected) || !inside(output) || fs.realpathSync(base) !== base || fs.realpathSync(expected) !== expected) throw Error('Invalid probe scope')
  const result = { nonce: process.env.M1_PROBE_NONCE, pid: process.pid, electron: process.versions.electron, isPackaged: app.isPackaged, appPath: app.getAppPath(), name: app.getName(), userDataMatches: app.getPath('userData') === expected, sessionDataMatches: app.getPath('sessionData') === expected, switchMatches: app.commandLine.getSwitchValue('user-data-dir') === expected, windows: BrowserWindow.getAllWindows().length }
  result.passed = result.electron === '30.5.1' && result.isPackaged === true && result.userDataMatches && result.sessionDataMatches && result.switchMatches && result.windows === 0
  fs.writeFileSync(output, JSON.stringify(result, null, 2), { flag: 'wx' }); app.exit(result.passed ? 0 : 2)
} catch { app.exit(2) }
