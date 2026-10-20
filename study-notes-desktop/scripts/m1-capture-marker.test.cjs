const { test } = require('node:test'), assert = require('node:assert/strict')
const { markerColor, validateCurrentFrame } = require('./capture-marker.cjs')
test('采集标记有界且每帧不同，不使用灰色或透明标记', () => {
  const values = new Set()
  for (let i = 1; i <= 65535; i++) {
    const color = markerColor(i)
    values.add(color.join(','))
    assert.equal(color.every(channel => channel === color[0]), false, 'Sequence ' + i + ' must not be a uniform gray')
  }
  assert.equal(values.size, 65535)
  for (const bad of [0, -1, 1.5, 65536, '1', NaN]) assert.throws(() => markerColor(bad))
})
test('灰帧、透明帧及上一帧的合法PNG尺寸不能通过新帧校验', () => {
  const dom = { width: 900, height: 700, devicePixelRatio: 1 }, frame = { width: 900, height: 700 }
  for (const rgba of [[193, 193, 193, 255], [...markerColor(1), 255], [...markerColor(2), 0]]) assert.throws(() => validateCurrentFrame({ ...frame, rgba }, markerColor(2), dom))
})
test('标记匹配但旧窗口尺寸、非法DPR及坏通道同样拒绝', () => {
  const dom = { width: 900, height: 700, devicePixelRatio: 1 }, frame = { width: 900, height: 700, rgba: [...markerColor(2), 255] }
  assert.throws(() => validateCurrentFrame({ ...frame, width: 1184 }, markerColor(2), dom))
  for (const bad of [0, NaN, -1, Infinity]) assert.throws(() => validateCurrentFrame(frame, markerColor(2), { ...dom, devicePixelRatio: bad }))
  assert.throws(() => validateCurrentFrame(frame, [256, 0, 239], dom))
})
test('当前帧与整数或小数DPR视口匹配时通过', () => {
  for (const devicePixelRatio of [1, 1.25, 1.5, 2]) {
    const dom = { width: 901, height: 701, devicePixelRatio }
    assert.equal(validateCurrentFrame({ width: Math.ceil(dom.width * devicePixelRatio), height: Math.ceil(dom.height * devicePixelRatio), rgba: [...markerColor(3), 255] }, markerColor(3), dom), true)
  }
})
