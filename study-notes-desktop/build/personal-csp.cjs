// Personal production renderer communicates through the narrow preload bridge.
// AI transport stays in the main process; no renderer HTTP permission is needed.
const PERSONAL_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'self'; base-uri 'none'; form-action 'none'"
function personalCspPlugin({ command, storageMode }) {
  if (command !== 'build' || storageMode === 'cloud') return null
  return {
    name: 'personal-production-csp',
    transformIndexHtml: {
      order: 'pre',
      handler: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: PERSONAL_CSP }, injectTo: 'head-prepend' }]
    }
  }
}
module.exports = { PERSONAL_CSP, personalCspPlugin }
