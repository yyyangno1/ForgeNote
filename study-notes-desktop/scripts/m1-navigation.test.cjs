const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createNavigationPolicy, installNavigationGuards } = require('../electron/navigation-policy')
const entryUrl = 'file:///C:/app%20space/%E8%AE%B0%E5%BD%95/dist/index.html'
const policy = createNavigationPolicy({ entryUrl })
for (const url of [entryUrl, entryUrl + '#/diary/2026-10-17', entryUrl + '#/settings']) {
  test('trusted exact entry / SPA hash: ' + url, () => assert.equal(policy.isTrusted(url), true))
}
for (const url of [
  entryUrl + '?remote=true', entryUrl + '.evil', entryUrl.replace('index.html', 'other.html'),
  entryUrl.replace('/dist/', '/other/dist/'), entryUrl.replace('file:///', 'file://evil/'),
  entryUrl.replace('index.html', '%69ndex.html'), 'file:///C:/Users/public/index.html',
  'https://example.org/', 'http://localhost:5173/', 'data:text/html,hello',
  'javascript:alert(1)', 'about:blank', '', null, undefined
]) test('untrusted entry: ' + url, () => assert.equal(policy.isTrusted(url), false))
test('dev server trust is opt in, exact origin/path and no credentials or query', () => {
  const dev = createNavigationPolicy({ entryUrl, developmentUrl: 'http://localhost:5173' })
  for (const url of ['http://localhost:5173/', 'http://localhost:5173/index.html#/today']) assert.equal(dev.isTrusted(url), true)
  for (const url of ['http://localhost:51730/', 'http://localhost:5173.evil/', 'http://localhost:5173/evil', 'http://localhost:5173/?x=1', 'http://a:b@localhost:5173/', 'http://127.0.0.1:5173/', 'https://localhost:5173/']) assert.equal(dev.isTrusted(url), false)
})
test('external targets only HTTP(S), without embedded credentials', () => {
  assert.equal(policy.externalUrl('https://example.org/docs'), 'https://example.org/docs')
  for (const url of ['file:///C:/app.exe', 'javascript:alert(1)', 'data:text/html,hi', 'mailto:a@b.com', 'custom:run', 'https://u:p@example.org/', 'x'.repeat(4097), null]) assert.equal(policy.externalUrl(url), null)
})
function fixture(answer = async () => ({ response: 0 })) {
  const contents = new EventEmitter(); contents.current = entryUrl
  contents.getURL = () => contents.current; contents.isDestroyed = () => false
  contents.setWindowOpenHandler = handler => { contents.openHandler = handler }
  const prompts = [], opened = []
  installNavigationGuards({ webContents: contents }, policy, {
    dialog: { showMessageBox: async (_, options) => { prompts.push(options); return answer() } },
    shell: { openExternal: async url => { opened.push(url) } }
  })
  return { contents, prompts, opened }
}
const flush = () => new Promise(resolve => setImmediate(resolve))
const emit = (contents, event, url) => { let blocked = false; contents.emit(event, { preventDefault() { blocked = true } }, url); return blocked }
test('trusted navigation works; external cancellation blocks navigation and launch', async () => {
  const f = fixture()
  assert.equal(emit(f.contents, 'will-navigate', entryUrl + '#/calendar'), false)
  assert.equal(emit(f.contents, 'will-navigate', 'https://example.org/'), true)
  await flush(); assert.equal(f.prompts.length, 1); assert.deepEqual(f.opened, [])
  assert.equal(f.prompts[0].defaultId, 0); assert.equal(f.prompts[0].cancelId, 0)
})
test('confirmed HTTP(S) opens in external browser, never privileged window', async () => {
  const f = fixture(async () => ({ response: 1 }))
  assert.deepEqual(f.contents.openHandler({ url: 'https://example.org/docs' }), { action: 'deny' })
  await flush(); assert.deepEqual(f.opened, ['https://example.org/docs'])
})
test('dangerous protocols / untrusted current page / redirects never prompt or launch', async () => {
  const f = fixture(async () => ({ response: 1 }))
  for (const url of ['file:///C:/app.exe', 'javascript:alert(1)', 'data:text/html,hi', 'custom:run', 'https://u:p@example.org/']) {
    assert.equal(emit(f.contents, 'will-navigate', url), true)
    assert.deepEqual(f.contents.openHandler({ url }), { action: 'deny' })
  }
  assert.equal(emit(f.contents, 'will-redirect', 'https://example.org/'), true)
  f.contents.current = 'https://evil.example/'
  f.contents.openHandler({ url: 'https://example.org/' })
  await flush(); assert.equal(f.prompts.length, 0); assert.deepEqual(f.opened, [])
})
test('prompt spam bounded and origin change while confirming prevents launch', async () => {
  let resolve
  const f = fixture(() => new Promise(r => { resolve = r }))
  f.contents.openHandler({ url: 'https://example.org/one' })
  f.contents.openHandler({ url: 'https://example.org/two' })
  assert.equal(f.prompts.length, 1)
  f.contents.current = 'http://127.0.0.1:9999/'
  resolve({ response: 1 }); await flush(); assert.deepEqual(f.opened, [])
})
test('dialog failure releases latch and webview is always blocked', async () => {
  const f = fixture(async () => { throw new Error('dismissed') })
  f.contents.openHandler({ url: 'https://example.org/' }); await flush()
  f.contents.openHandler({ url: 'https://example.org/' }); await flush()
  assert.equal(f.prompts.length, 2)
  assert.equal(emit(f.contents, 'will-attach-webview'), true)
})
