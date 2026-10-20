// Excluded test entry: actual safeStorage and current main, loopback-only fetch.
const fs = require('node:fs'), path = require('node:path'), { app, session } = require('electron')
const artifacts = path.resolve(__dirname, '../ui-artifacts'), profile = process.env.STUDY_NOTES_TEST_PROFILE
if (!profile || !path.isAbsolute(profile) || path.resolve(profile) !== profile || !profile.startsWith(artifacts + path.sep) || fs.realpathSync(profile) !== profile) throw Error('Isolated canonical profile required')
if (process.env.NODE_ENV !== 'test' || process.env.STUDY_NOTES_TEST_VISIBLE || process.env.STUDY_NOTES_TEST_PACKAGED) throw Error('Hidden source test required')
const origin = process.env.M1_RUNTIME_LOOPBACK
if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin || '') || new URL(origin).port > 65535) throw Error('Bounded loopback endpoint required')
app.setPath('userData', profile); app.setPath('sessionData', profile)
globalThis.__m1CurrentRuntimeNetwork = { accepted: 0, denied: 0, rendererBlocked: 0 }
const actualFetch = globalThis.fetch
globalThis.fetch = (url, options) => {
  const target = new URL(url)
  if (target.origin !== origin || target.pathname !== '/v1/chat/completions' || target.search || target.hash || target.username || target.password || options?.method !== 'POST' || options?.redirect !== 'error') {
    globalThis.__m1CurrentRuntimeNetwork.denied++; throw Error('Runtime test refused a non-fixture request')
  }
  globalThis.__m1CurrentRuntimeNetwork.accepted++; return actualFetch(url, options)
}
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => {
    globalThis.__m1CurrentRuntimeNetwork.rendererBlocked++; done({ cancel: true })
  })
})
require('./electron-test-entry.cjs')
globalThis.__m1CurrentRuntimeModules = Object.keys(require.cache).filter(file => /[\\/]electron[\\/][^\\/]+\.js$/.test(file))
