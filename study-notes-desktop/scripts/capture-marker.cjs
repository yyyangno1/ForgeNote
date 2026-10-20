const assert = require('node:assert/strict')
function markerColor(sequence) {
  assert.ok(Number.isInteger(sequence) && sequence > 0 && sequence <= 65535)
  const red = sequence & 255, green = sequence >>> 8
  return [red, green, red === green ? (red + 1) & 255 : 239]
}
function validateCurrentFrame(frame, color, dom) {
  assert.ok(Array.isArray(color) && color.length === 3 && color.every(v => Number.isInteger(v) && v >= 0 && v <= 255))
  assert.equal(color.every(channel => channel === color[0]), false, 'Capture marker must not be a uniform gray')
  assert.ok(Number.isFinite(dom.devicePixelRatio) && dom.devicePixelRatio > 0)
  for (const name of ['width', 'height']) {
    assert.ok(Number.isInteger(frame[name]) && frame[name] > 0)
    assert.ok(Number.isFinite(dom[name]) && dom[name] > 0)
    assert.ok(Math.abs(frame[name] - dom[name] * dom.devicePixelRatio) <= 1, 'Frame size does not match the current viewport')
  }
  assert.deepEqual(frame.rgba, [...color, 255], 'Captured frame is blank/stale or missing the current capture marker')
  return true
}
module.exports = { markerColor, validateCurrentFrame }
