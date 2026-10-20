// Runs the actual main/preload code with an isolated profile; packaged builds exclude scripts.
const path = require('node:path')
const { app, dialog, shell } = require('electron')
if (!process.env.STUDY_NOTES_TEST_PROFILE) throw new Error('An isolated test profile is required')
const profile = path.resolve(process.env.STUDY_NOTES_TEST_PROFILE)
const artifacts = path.resolve(__dirname, '../ui-artifacts')
if (!profile.startsWith(artifacts + path.sep)) throw new Error('Test profile must stay within ui-artifacts')
app.setPath('userData', profile)
const background = process.env.STUDY_NOTES_TEST_VISIBLE !== '1'
globalThis.__studyNotesIsolatedBackgroundTest = background
globalThis.__m1BackgroundEvents = []
if (background) {
  // Old packages lack constructor-level hiding. Refuse instead of flashing windows.
  if (process.env.STUDY_NOTES_TEST_PACKAGED) {
    console.error('Background mode cannot launch a legacy package. Use current source; visible package tests require prior user approval.')
    app.exit(2)
  } else {
    const record = kind => globalThis.__m1BackgroundEvents.push(kind)
    app.on('browser-window-created', (_, window) => {
      window.hide(); window.setSkipTaskbar(true)
      for (const method of ['show', 'showInactive', 'focus']) window[method] = () => record('suppressed-window-' + method)
    })
    // Never spawn native prompts, explorer or browser windows in unattended tests.
    // These are cancellation stubs, not evidence of native-dialog interaction.
    dialog.showMessageBoxSync = () => { record('native-message-cancelled'); return 0 }
    dialog.showMessageBox = async () => { record('native-message-cancelled'); return { response: 0, checkboxChecked: false } }
    dialog.showOpenDialog = async () => {
      record('native-open-stubbed')
      const value = globalThis.__m1TestOpenDialog ? await globalThis.__m1TestOpenDialog() : { canceled: true, filePaths: [] }
      if (!value.canceled && (!Array.isArray(value.filePaths) || value.filePaths.some(file => typeof file !== 'string' || !path.resolve(file).startsWith(artifacts + path.sep)))) throw Error('Native selection stub must stay in isolated artifacts')
      return value
    }
    dialog.showOpenDialogSync = () => { record('native-open-cancelled'); return undefined }
    dialog.showSaveDialog = async () => { record('native-save-cancelled'); return { canceled: true, filePath: undefined } }
    dialog.showSaveDialogSync = () => { record('native-save-cancelled'); return undefined }
    dialog.showErrorBox = () => record('native-error-suppressed')
    shell.openPath = async () => { record('external-folder-blocked'); return 'Background tests do not open system windows.' }
    shell.openExternal = async () => { record('external-browser-blocked'); throw Error('Background tests do not open external browsers.') }
  }
}
// Main-process test instrumentation only; this entry is never included in packages.
globalThis.__m1TestIO = require('node:fs/promises')
globalThis.__m1TestPrepareRestoreCandidate = require('../electron/restore-candidate').prepareRestoreCandidate
const restoreModule = require('../electron/restore-controller')
const createRestoreController = restoreModule.createRestoreController
globalThis.__m1TestCreateRestoreController = createRestoreController
globalThis.__m1MainRestoreObservations = []
restoreModule.createRestoreController = (...args) => {
  const controller = createRestoreController(...args)
  globalThis.__m1TestMainRestoreController = controller
  for (const operation of ['preview', 'confirm', 'cancel']) {
    const method = controller[operation]
    controller[operation] = (...values) => { globalThis.__m1MainRestoreObservations.push(operation); return method(...values) }
  }
  return controller
}
// Retain the actual main-process coordinator only in this excluded test entry.
// No renderer bridge exposes it, session stamps, paths, or arbitrary maintenance.
const coordinatorModule = require('../electron/data-coordinator')
const documentModule = require('../electron/document-session')
const createDocumentSession = documentModule.createDocumentSession
documentModule.createDocumentSession = (...args) => { const value = createDocumentSession(...args); globalThis.__m1TestDocuments = value; return value }
const createCoordinator = coordinatorModule.createDataCoordinator
coordinatorModule.createDataCoordinator = async (...args) => {
  const coordinator = await createCoordinator(...args)
  globalThis.__m1TestCoordinator = coordinator
  return coordinator
}
if (!background || !process.env.STUDY_NOTES_TEST_PACKAGED) require(process.env.STUDY_NOTES_TEST_PACKAGED === 'guarded' ? '../dist_guarded/win-unpacked/resources/app.asar/electron/main.js' : process.env.STUDY_NOTES_TEST_PACKAGED === 'reliable' ? '../dist_reliable/win-unpacked/resources/app.asar/electron/main.js' : process.env.STUDY_NOTES_TEST_PACKAGED === '1' ? '../dist_planner/win-unpacked/resources/app.asar/electron/main.js' : '../electron/main.js')
