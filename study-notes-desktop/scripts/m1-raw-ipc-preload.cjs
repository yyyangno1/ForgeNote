// Security-test preload only, never shipped. It deliberately bypasses the
// production cached-session wrapper so every final IPC origin guard is exercised.
const { contextBridge, ipcRenderer } = require('electron')
const channels = ['personal:session', 'personal:request', 'personal:info', 'personal:backup', 'personal:open-folder', ...['getState', 'savePreferences', 'saveConfig', 'testConnection', 'analyze', 'continueAnalysis', 'replan', 'cancel', 'saveSupplement', 'saveTask', 'toggleTask', 'deleteTask', 'importTask', 'schedule'].map(operation => 'learning:' + operation), ...['choose', 'confirm', 'cancel', 'status', 'reload'].map(operation => 'personal:restore-' + operation)]
if (process.isMainFrame) contextBridge.exposeInMainWorld('__m1RawIpcProbe', {
  channels,
  invoke: (channel, packet) => {
    if (!channels.includes(channel)) throw Error('Unknown synthetic probe channel')
    return ipcRenderer.invoke(channel, packet)
  }
})
