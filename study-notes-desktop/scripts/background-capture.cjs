const fs = require('node:fs/promises')
async function captureTestPage(app, page, filePath) {
  if (process.env.STUDY_NOTES_TEST_VISIBLE === '1') return page.screenshot({ path: filePath, animations: 'disabled' })
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  const encoded = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    if (!window || window.isVisible()) throw Error('Background capture requires a hidden window')
    const image = await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: false })
    if (window.isVisible() || window.isFocused() || image.isEmpty()) throw Error('Hidden capture failed or displayed a window')
    return image.toPNG().toString('base64')
  })
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length < 100 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw Error('Invalid background screenshot')
  await fs.writeFile(filePath, bytes)
}
module.exports = { captureTestPage }
