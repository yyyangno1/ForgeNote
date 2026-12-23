const test = require('node:test'), assert = require('node:assert/strict')
const path = require('node:path'), { pathToFileURL } = require('node:url')
const load = file => import(pathToFileURL(path.resolve(__dirname, '../src/utils/' + file + '.mjs')).href)
const flush = async () => { await Promise.resolve(); await Promise.resolve() }
async function fixture({ autoRender = true } = {}) {
  const { createActionConfirm } = await load('action-confirm'), boxes = []
  const controller = createActionConfirm({ show(message, title, options) {
    let resolve, reject
    const promise = new Promise((yes, no) => { resolve = yes; reject = no })
    const box = { message, title, options, resolve, reject, closes: 0, render() { return message({ close() { box.closes++; reject('close') } }) } }
    boxes.push(box); if (autoRender) box.render()
    return promise
  }, renderMessage: text => ({ escapedText: text }) })
  return { controller, boxes, request: guard => controller.request('<not html>', 'Delete', { confirmButtonText: 'Delete' }, guard) }
}
test('confirm grants only one consumable permit', async () => {
  const f = await fixture(), pending = f.request(); f.boxes[0].resolve('confirm')
  const permit = await pending
  assert.equal(permit.consume(), true); assert.equal(permit.consume(), false); assert.equal(f.boxes[0].closes, 0)
})
for (const action of ['cancel', 'close', 'escape', 'overlay']) test('native ' + action + ' settles as cancellation', async () => {
  const f = await fixture(), pending = f.request(); f.boxes[0].reject(action)
  assert.equal(await pending, null); assert.equal(f.boxes[0].closes, 0)
})
test('non-confirm native result grants no permit', async () => {
  const f = await fixture(), pending = f.request(); f.boxes[0].resolve('unexpected'); assert.equal(await pending, null)
})
test('cancel closes its own instance once and ends outer wait first', async () => {
  const f = await fixture(), pending = f.request(); f.controller.cancel(); f.controller.cancel()
  assert.equal(f.boxes[0].closes, 0); assert.equal(await pending, null)
  await flush(); assert.equal(f.boxes[0].closes, 1)
})
test('cancel before first render closes late captured instance, not another instance', async () => {
  const f = await fixture({ autoRender: false }), first = f.request(); f.controller.cancel()
  const second = f.request(); f.boxes[1].render(); f.boxes[0].render()
  assert.equal(await first, null); await flush()
  assert.equal(f.boxes[0].closes, 1); assert.equal(f.boxes[1].closes, 0)
  f.boxes[1].resolve('confirm'); assert.equal((await second).consume(), true)
})
test('confirm and cancel in same turn cannot authorize action', async () => {
  const f = await fixture(), pending = f.request(); f.boxes[0].resolve('confirm'); f.controller.cancel()
  assert.equal(await pending, null); await flush()
})
test('cancel after native confirmation invalidates unconsumed permit', async () => {
  const f = await fixture(), pending = f.request(); f.boxes[0].resolve('confirm')
  const permit = await pending; f.controller.cancel(); assert.equal(permit.consume(), false)
})
test('superseding request does not let old permit close new prompt', async () => {
  const f = await fixture(), first = f.request(); f.boxes[0].resolve('confirm')
  const permit = await first, second = f.request()
  assert.equal(permit.consume(), false); assert.equal(f.boxes[1].closes, 0)
  f.boxes[1].resolve('confirm'); assert.equal((await second).consume(), true)
})
for (const late of ['resolve', 'reject']) test('late native ' + late + ' cannot revive cancelled request', async () => {
  const f = await fixture({ autoRender: false }), first = f.request(); f.controller.cancel()
  const second = f.request(); f.boxes[0][late]('confirm'); await flush()
  assert.equal(await first, null); assert.equal(f.boxes[1].closes, 0)
  f.boxes[1].resolve('confirm'); assert.equal((await second).consume(), true)
})
test('target revision changed before native confirmation is rejected', async () => {
  const f = await fixture(); let revision = 1
  const pending = f.request(() => revision === 1); revision = 2; f.boxes[0].resolve('confirm')
  assert.equal(await pending, null)
})
test('target revision changed after native confirmation is rejected at consumption', async () => {
  const f = await fixture(); let revision = 1
  const pending = f.request(() => revision === 1); f.boxes[0].resolve('confirm')
  const permit = await pending; revision = 2; assert.equal(permit.consume(), false)
})
test('A to B to A never revives invalidated ticket', async () => {
  const f = await fixture(); let id = 'A'
  const pending = f.request(() => id === 'A'); id = 'B'; f.controller.cancel(); id = 'A'
  f.boxes[0].resolve('confirm'); assert.equal(await pending, null)
})
test('account epoch protects delayed logout even when token returns to same value', async () => {
  const f = await fixture(); let epoch = 0, token = 'synthetic-A'
  const pending = f.request(() => epoch === 0 && token === 'synthetic-A')
  token = 'synthetic-B'; epoch++; token = 'synthetic-A'; epoch++
  f.boxes[0].resolve('confirm'); assert.equal(await pending, null)
})
test('guard failure is cancellation and never an unhandled rejection', async () => {
  const f = await fixture(); let fail = false
  const pending = f.request(() => { if (fail) throw Error('synthetic'); return true }); fail = true; f.boxes[0].resolve('confirm')
  assert.equal(await pending, null)
})
test('initial invalid guard never opens a native prompt', async () => {
  const f = await fixture(); assert.equal(await f.request(() => false), null); assert.equal(f.boxes.length, 0)
})
test('dispose settles pending request and prohibits future prompts', async () => {
  const f = await fixture(), pending = f.request(); f.controller.dispose(); f.controller.dispose()
  assert.equal(await pending, null); assert.equal(await f.request(), null); await flush(); assert.equal(f.boxes.length, 1); assert.equal(f.boxes[0].closes, 1)
})
test('unsafe options cannot replace lifecycle or text rendering', async () => {
  const f = await fixture(), pending = f.controller.request('<b>literal</b>', 'Delete', { callback() { throw Error('must not run') }, beforeClose() {}, closeOnHashChange: true, message: 'override', dangerouslyUseHTMLString: true })
  assert.deepEqual(f.boxes[0].options, { closeOnHashChange: false, distinguishCancelAndClose: true })
  assert.deepEqual(f.boxes[0].render(), { escapedText: '<b>literal</b>' }); f.controller.cancel(); assert.equal(await pending, null)
})
for (const failure of ['throw', 'reject']) test('show ' + failure + ' is bounded cancellation', async () => {
  const { createActionConfirm } = await load('action-confirm')
  const c = createActionConfirm({ show() { if (failure === 'throw') throw Error('synthetic'); return Promise.reject(Error('synthetic')) }, renderMessage: x => x })
  assert.equal(await c.request('x', 'y'), null); c.dispose()
})
test('navigation entry cancels before a rejecting child guard, preserving other prompts', async () => {
  const { bindActionNavigation, registerActionNavigation } = await load('action-navigation')
  const f = await fixture(), log = [], pending = f.request(), unregister = registerActionNavigation(() => { log.push('cancel'); f.controller.cancel() })
  const router = { push(...args) { log.push('guard'); assert.equal(this, router); return Promise.resolve({ blocked: args[0] }) }, replace() { log.push('replace'); return 'blocked' } }
  bindActionNavigation(router); bindActionNavigation(router)
  assert.deepEqual(await router.push('/synthetic'), { blocked: '/synthetic' }); assert.deepEqual(log, ['cancel', 'guard']); assert.equal(await pending, null)
  assert.equal(router.replace('/other'), 'blocked'); assert.deepEqual(log, ['cancel', 'guard', 'cancel', 'replace'])
  unregister(); unregister(); router.replace('/last'); assert.equal(log.at(-1), 'replace'); assert.equal(log.filter(x => x === 'cancel').length, 2)
})
test('repeated navigation cancellation does not leak registrations', async () => {
  const { bindActionNavigation, registerActionNavigation } = await load('action-navigation')
  const router = bindActionNavigation({ push() {}, replace() {} }); let cancelled = 0
  for (let i = 0; i < 100; i++) { const unregister = registerActionNavigation(() => { cancelled++ }); router.push('/x'); unregister() }
  router.push('/y'); router.replace('/z'); assert.equal(cancelled, 100)
})
