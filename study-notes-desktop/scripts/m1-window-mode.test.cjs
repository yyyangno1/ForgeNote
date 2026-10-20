const test = require('node:test')
const assert = require('node:assert/strict')
const { backgroundTestMode } = require('../electron/window-mode')
for (const isPackaged of [true, false]) for (const nodeEnv of ['production', 'development', 'test', undefined]) {
  test(`background only for isolated source test: packaged=${isPackaged}, env=${nodeEnv}`, () => {
    assert.equal(backgroundTestMode({ isPackaged, nodeEnv, isolatedTest: true }), !isPackaged && nodeEnv === 'test')
    for (const isolatedTest of [false, undefined, 'true', 1]) assert.equal(backgroundTestMode({ isPackaged, nodeEnv, isolatedTest }), false)
  })
}
