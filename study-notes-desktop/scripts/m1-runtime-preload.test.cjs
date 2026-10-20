const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), { pathToFileURL } = require('node:url')
const { matchPreload, PREFIX, SUFFIX } = require('./m1-runtime-preload.cjs')
const expectedPath = path.resolve(__dirname, '../electron/preload.js'), expectedBytes = Buffer.from('const x = 1;\r\n'), source = expectedBytes.toString()
const match = changes => matchPreload({ source, url: pathToFileURL(expectedPath).href, version: '44.8.0', expectedPath, expectedBytes, ...changes })
test('preload证据：精确文件URL/路径与完整源码摘要一致才匹配', () => {
  assert.equal(match().wrapper, 'none'); assert.equal(match({ url: expectedPath }).wrapper, 'none')
  assert.equal(match().sourceHash, match().executedHash)
})
test('preload证据：旧30仅接受已观察的完整匿名沙箱包装', () => {
  const result = match({ source: PREFIX + source + SUFFIX, url: '', version: '30.5.1' })
  assert.equal(result.wrapper, 'electron30-observed-sandbox/1'); assert.notEqual(result.sourceHash, result.executedHash)
})
test('preload证据：未知包装/一字节变化/错误路径与运行时均不匹配', () => {
  for (const changes of [{ source: source + ' ' }, { url: '' }, { url: pathToFileURL(expectedPath + '.other').href }, { source: PREFIX + source + SUFFIX, url: '' }, { source: '(function(){' + source + '})', url: '', version: '30.5.1' }, { source: PREFIX + source.replace('1', '2') + SUFFIX, url: '', version: '30.5.1' }]) assert.equal(match(changes), null)
})
test('preload证据：拒绝未知运行时/非法输入，过大脚本和坏URL不能匹配', () => {
  assert.throws(() => match({ version: 'unknown' })); assert.throws(() => match({ expectedBytes: 'text' }))
  assert.equal(match({ source: 'x'.repeat(1024 * 1024 + 257) }), null); assert.equal(match({ url: 'file://[' }), null)
})
