const { app, BrowserWindow, Tray, Menu, nativeImage, dialog, ipcMain, shell, safeStorage } = require('electron')
const path = require('path')
const { pathToFileURL } = require('node:url')
const { createNavigationPolicy, installNavigationGuards } = require('./navigation-policy')
const { backgroundTestMode } = require('./window-mode')
const { LocalDataError } = require('./local-store')
const { createDataCoordinator } = require('./data-coordinator')
const { backupPersonal } = require('./backup')
const { createDocumentSession } = require('./document-session')
const { createRestoreController } = require('./restore-controller')
const { createRestoreFlow } = require('./restore-flow')

let mainWindow = null
let tray = null
let coordinator
let documents, restoreFlow
const backgroundTest = backgroundTestMode({ isPackaged: app.isPackaged, nodeEnv: process.env.NODE_ENV, isolatedTest: globalThis.__studyNotesIsolatedBackgroundTest })
const isDevelopment = !app.isPackaged && process.env.NODE_ENV === 'development'
const navigationPolicy = createNavigationPolicy({
  entryUrl: pathToFileURL(path.join(__dirname, '../dist/index.html')).href,
  developmentUrl: isDevelopment ? 'http://localhost:5173' : null
})
const hasLock = app.requestSingleInstanceLock()
if (!hasLock) app.quit()
app.on('second-instance', () => {
  if (backgroundTest) return
  if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus() }
})

async function registerLocalData() {
  const personalRoot = path.join(app.getPath('userData'), 'personal')
  coordinator = await createDataCoordinator(personalRoot, { secureStorage: safeStorage, onInvalidated: session => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('personal:session-invalidated', session)
  } })
  documents = createDocumentSession(coordinator)
  const handle = (channel, action, { bootstrap = false, allowRecovery = false } = {}) => ipcMain.handle(channel, async (event, packet) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || !navigationPolicy.isTrusted(event.senderFrame?.url)) return { ok: false, error: '无法访问本机数据。' }
    try {
      if (!bootstrap) documents.assert(packet?.session, allowRecovery)
      const data = await action(packet || {})
      if (!bootstrap) documents.assert(packet?.session, allowRecovery)
      return { ok: true, data, epoch: coordinator.status().epoch }
    }
    catch (error) { return { ok: false, error: error instanceof LocalDataError ? error.message : '本机数据读写失败，请检查文件夹权限或可用空间，然后重试。', code: error.code || 'LOCAL_ERROR' } }
  })
  handle('personal:session', () => documents.snapshot(), { bootstrap: true })
  handle('personal:request', packet => coordinator.invoke(packet.session, 'local', 'request', packet.value))
  handle('personal:info', packet => {
    if (coordinator.status().phase === 'recovery') return { dataPath: null, backupPath: null, dataRoot: personalRoot, storageError: coordinator.status().error, lastBackupAt: null }
    return coordinator.invoke(packet.session, 'local', 'info')
  }, { allowRecovery: true })
  handle('personal:backup', packet => coordinator.perform(packet.session, ({ store, learning }) => backupPersonal(store, learning)))
  for (const operation of ['getState', 'savePreferences', 'saveConfig', 'testConnection', 'analyze', 'continueAnalysis', 'replan', 'cancel', 'saveSupplement', 'saveTask', 'toggleTask', 'recordFeedback', 'deleteTask', 'importTask', 'schedule']) {
    handle(`learning:${operation}`, packet => coordinator.invoke(packet.session, 'learning', operation, packet.value))
  }
  handle('personal:open-folder', async () => {
    await require('node:fs/promises').mkdir(personalRoot, { recursive: true })
    const error = await shell.openPath(personalRoot)
    if (error) throw new LocalDataError('未能打开数据文件夹，请复制设置中的路径手动打开。')
    return null
  }, { allowRecovery: true })
  restoreFlow = createRestoreFlow({ root: personalRoot, coordinator, documents, controller: createRestoreController(personalRoot, coordinator), getWindow: () => mainWindow, isTrusted: url => navigationPolicy.isTrusted(url), dialog, ipcMain })
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: !backgroundTest,
    skipTaskbar: backgroundTest,
    minWidth: 900,
    minHeight: 600,
    autoHideMenuBar: true,
    icon: path.join(__dirname, '../build/icon.png'),
    title: '学习记事本',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      backgroundThrottling: !backgroundTest,
      nodeIntegration: false
    }
  })

  installNavigationGuards(mainWindow, navigationPolicy, { dialog, shell })
  mainWindow.webContents.on('did-navigate', () => { restoreFlow.onNavigation(documents.rotate()) })
  mainWindow.webContents.on('render-process-gone', () => { restoreFlow.onNavigation(documents.rotate()) })
  if (isDevelopment) {
    mainWindow.loadURL('http://localhost:5173')
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  // 关闭时最小化到托盘
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question',
      title: '离开这一页？',
      message: '这一页可能有未保存的修改，或正在保存。',
      detail: '继续编辑可保留当前内容。放弃并离开可能丢失尚未保存的修改。',
      buttons: ['继续编辑', '放弃并离开'],
      defaultId: 0,
      cancelId: 0
    })
    if (choice === 1) event.preventDefault()
    else {
      app.isQuiting = false
      if (!backgroundTest) { mainWindow.show(); mainWindow.focus() }
    }
  })
  mainWindow.on('close', (e) => {
    if (!app.isQuiting) {
      e.preventDefault()
      mainWindow.hide()
    }
  })
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, '../build/icon.png'))
  tray = new Tray(icon)
  const contextMenu = Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => mainWindow.show() },
    { label: '退出', click: () => {
      app.isQuiting = true
      app.quit()
    }}
  ])
  tray.setToolTip('学习记事本')
  tray.setContextMenu(contextMenu)
  tray.on('double-click', () => mainWindow.show())
}

app.on('before-quit', () => { app.isQuiting = true })
app.on('will-quit', () => { restoreFlow?.dispose().catch(() => {}) })

app.whenReady().then(async () => {
  if (!hasLock) return
  Menu.setApplicationMenu(null)
  await registerLocalData()
  createWindow()
  if (!backgroundTest) createTray()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
