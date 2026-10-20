// Test-only ASAR loader; excluded from the package and never starts its exe.
const path = require('node:path')
const fs = require('original-fs')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { app, dialog, shell, utilityProcess } = require('electron')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function inside(parent, value) { const relative = path.relative(parent, value); return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) }
function physical(value) { assert.ok(typeof value === 'string' && path.isAbsolute(value)); const result = path.resolve(value); assert.ok(inside(artifacts, result)); assert.equal(fs.realpathSync(result), result); return result }
assert.equal(app.isPackaged, false); assert.equal(process.env.NODE_ENV, 'test')
assert.equal(process.env.STUDY_NOTES_TEST_VISIBLE, undefined); assert.equal(process.env.STUDY_NOTES_TEST_PACKAGED, undefined)
const reportPath = physical(process.env.STUDY_NOTES_ASAR_REPORT)
const reportBytes = fs.readFileSync(reportPath), report = JSON.parse(reportBytes)
assert.equal(report.passed, true); assert.equal(report.completed, true)
const asar = physical(report.asar.path), asarStat = fs.lstatSync(asar)
assert.ok(asarStat.isFile() && !asarStat.isSymbolicLink()); assert.equal(asarStat.size, report.asar.size); assert.equal(sha(fs.readFileSync(asar)), report.asar.sha256)
const profile = physical(process.env.STUDY_NOTES_TEST_PROFILE)
assert.ok(fs.lstatSync(profile).isDirectory()); app.setPath('userData', profile)
const modules = path.join(asar, 'electron')
globalThis.__studyNotesIsolatedBackgroundTest = true
assert.equal(require(path.join(modules, 'window-mode.js')).backgroundTestMode({ isPackaged: app.isPackaged, nodeEnv: process.env.NODE_ENV, isolatedTest: true }), true)
globalThis.__m1ASAR = { asar, reportHash: sha(reportBytes), asarHash: report.asar.sha256, pid: process.pid, isPackaged: app.isPackaged, profile, runtime: { electron: process.versions.electron, node: process.versions.node }, events: [], utility: [], fetchCalls: 0 }
globalThis.__m1ASARLoadedModules = () => Object.keys(require.cache).filter(file => file.includes('electron' + path.sep))
const record = event => __m1ASAR.events.push(event)
app.on('browser-window-created', (_, window) => {
  assert.equal(window.isVisible(), false, 'Candidate must be hidden at construction')
  window.hide(); window.setSkipTaskbar(true)
  for (const method of ['show', 'showInactive', 'focus']) window[method] = () => record('suppressed-' + method)
})
dialog.showMessageBoxSync = () => { record('message-cancelled'); return 0 }
dialog.showMessageBox = async () => { record('message-cancelled'); return { response: 0, checkboxChecked: false } }
dialog.showOpenDialog = async () => {
  record('open-selection-stub')
  const value = globalThis.__m1TestOpenDialog ? await globalThis.__m1TestOpenDialog() : { canceled: true, filePaths: [] }
  if (!value.canceled) {
    assert.ok(Array.isArray(value.filePaths) && value.filePaths.length === 1)
    const file = physical(value.filePaths[0]); assert.ok(inside(path.join(profile, 'selected'), file)); assert.ok(fs.lstatSync(file).isFile())
  }
  return value
}
dialog.showOpenDialogSync = () => { record('open-cancelled'); return undefined }
dialog.showSaveDialog = async () => { record('save-cancelled'); return { canceled: true, filePath: undefined } }
dialog.showSaveDialogSync = () => { record('save-cancelled'); return undefined }
dialog.showErrorBox = () => record('error-box-suppressed')
shell.openPath = async () => { record('external-path-blocked'); return 'No external apps in background tests.' }
shell.openExternal = async () => { record('external-browser-blocked'); throw Error('No external apps in background tests.') }
globalThis.fetch = async () => { __m1ASAR.fetchCalls++; throw Error('ASAR restore tests do not make network calls.') }
const fork = utilityProcess.fork.bind(utilityProcess)
utilityProcess.fork = (file, args, options) => {
  assert.equal(file, path.join(modules, 'restore-host.js'), 'Utility must come from the candidate ASAR')
  const item = { file, workerFile: path.join(modules, 'restore-worker.js'), exited: false }, child = fork(file, args, options)
  __m1ASAR.utility.push(item); child.on('spawn', () => { item.pid = child.pid }); child.on('exit', code => { item.exited = true; item.exitCode = code })
  return child
}
const coordinatorModule = require(path.join(modules, 'data-coordinator.js')), createCoordinator = coordinatorModule.createDataCoordinator
coordinatorModule.createDataCoordinator = async (...args) => { const value = await createCoordinator(...args); globalThis.__m1ASARCoordinator = value; return value }
const documentModule = require(path.join(modules, 'document-session.js')), createDocuments = documentModule.createDocumentSession
documentModule.createDocumentSession = (...args) => { const value = createDocuments(...args); globalThis.__m1ASARDocuments = value; return value }
const controllerModule = require(path.join(modules, 'restore-controller.js')), createController = controllerModule.createRestoreController
controllerModule.createRestoreController = (...args) => { const value = createController(...args); globalThis.__m1ASARController = value; return value }
require(path.join(modules, 'main.js'))
