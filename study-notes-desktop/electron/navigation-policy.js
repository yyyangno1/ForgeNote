// Navigation interception is defense in depth. Every IPC must separately authorize
// the current frame URL: programmatic loadURL does not emit will-navigate.
function createNavigationPolicy({ entryUrl, developmentUrl = null }) {
  const entry = new URL(entryUrl)
  const dev = developmentUrl ? new URL(developmentUrl) : null
  if (entry.protocol !== 'file:' || entry.search || entry.username || entry.password) throw new Error('Invalid application entry')
  function isTrusted(value) {
    try {
      const url = new URL(value)
      if (url.search || url.username || url.password) return false
      if (url.protocol === entry.protocol && url.hostname === entry.hostname && url.pathname === entry.pathname) return true
      return !!dev && url.origin === dev.origin && (url.pathname === '/' || url.pathname === '/index.html')
    } catch { return false }
  }
  function externalUrl(value) {
    if (typeof value !== 'string' || value.length > 4096) return null
    try {
      const url = new URL(value)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
      return url.href
    } catch { return null }
  }
  return { isTrusted, externalUrl }
}

function installNavigationGuards(window, policy, { dialog, shell }) {
  const contents = window.webContents
  let confirming = false
  const trustedNow = () => !contents.isDestroyed() && policy.isTrusted(contents.getURL())
  async function requestExternal(value) {
    const url = policy.externalUrl(value)
    if (!url || confirming || !trustedNow()) return
    confirming = true
    try {
      const result = await dialog.showMessageBox(window, {
        type: 'question', title: '在浏览器中打开链接？',
        message: '这个链接将交给系统浏览器打开。',
        detail: url, buttons: ['取消', '打开链接'], defaultId: 0, cancelId: 0,
        noLink: true
      })
      if (result.response === 1 && trustedNow()) await shell.openExternal(url)
    } catch { /* A failed or dismissed external link must never grant app access. */ }
    finally { confirming = false }
  }
  contents.on('will-navigate', (event, url) => {
    if (policy.isTrusted(url)) return
    event.preventDefault()
    void requestExternal(url)
  })
  // Redirects are never turned into external launches, including automatic HTTP redirects.
  contents.on('will-redirect', (event, url) => { if (!policy.isTrusted(url)) event.preventDefault() })
  contents.setWindowOpenHandler(({ url }) => {
    void requestExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-attach-webview', event => event.preventDefault())
}

module.exports = { createNavigationPolicy, installNavigationGuards }
