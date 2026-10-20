// Synthetic tar headers only. All escape/hop targets are owned sentinels inside
// this test's directory; no system paths, real programs or user files involved.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const tar = require('tar')
const artifacts = path.resolve(__dirname, '../ui-artifacts')
function entry(name, body = '', type = '0', link = '') {
  const bytes = Buffer.from(body), header = Buffer.alloc(512)
  if (Buffer.byteLength(name) > 100 || Buffer.byteLength(link) > 100) throw Error('Synthetic header exceeds simple ustar field')
  header.write(name, 0); header.write('0000644\0', 100); header.write('0000000\0', 108); header.write('0000000\0', 116)
  header.write(bytes.length.toString(8).padStart(11, '0') + '\0', 124); header.write('00000000000\0', 136)
  header.fill(32, 148, 156); header.write(type, 156); header.write(link, 157); header.write('ustar\0', 257); header.write('00', 263)
  const checksum = header.reduce((sum, value) => sum + value, 0); header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
  return Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)])
}
const archive = entries => Buffer.concat([...entries, Buffer.alloc(1024)])
async function checkContainedLinks(root, current = root, budget = { entries: 0 }) {
  for (const item of await fs.readdir(current, { withFileTypes: true })) {
    if (++budget.entries > 128) throw Error('Synthetic output unexpectedly exceeds fixture budget')
    const file = path.join(current, item.name), stat = await fs.lstat(file)
    if (stat.isSymbolicLink()) {
      const canonical = await fs.realpath(file), relative = path.relative(root, canonical)
      assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative), 'Extracted link must not escape target')
    } else if (stat.isDirectory()) await checkContainedLinks(root, file, budget)
    else assert.equal(stat.nlink, 1, 'No outside hardlink may survive extraction')
  }
}
for (const kind of ['parent-traversal', 'symlink-hop', 'hardlink-hop', 'absolute-name']) test('升级tar与父工具strip=1边界：' + kind, async () => {
  await fs.mkdir(artifacts, { recursive: true }); const folder = await fs.mkdtemp(path.join(artifacts, 'm1-tar-')), target = path.join(folder, 'extract'), outside = path.join(folder, 'outside')
  await fs.mkdir(target); await fs.mkdir(outside); const sentinel = path.join(outside, 'sentinel.txt'); await fs.writeFile(sentinel, 'SYNTHETIC-ORIGINAL')
  const valid = path.join(folder, 'valid.tar'); await fs.writeFile(valid, archive([entry('package/valid.txt', 'SYNTHETIC-VALID')]))
  await tar.extract({ file: valid, cwd: target, strip: 1 }); assert.equal(await fs.readFile(path.join(target, 'valid.txt'), 'utf8'), 'SYNTHETIC-VALID')
  let entries, sanitizedAbsolute
  if (kind === 'parent-traversal') entries = [entry('package/../outside/sentinel.txt', 'SYNTHETIC-NOT-WRITTEN')]
  else if (kind === 'symlink-hop') entries = [entry('package/hop', '', '2', '../outside'), entry('package/hop/sentinel.txt', 'SYNTHETIC-NOT-WRITTEN')]
  else if (kind === 'hardlink-hop') entries = [entry('package/hop', '', '1', 'package/../outside/sentinel.txt'), entry('package/hop', 'SYNTHETIC-NOT-WRITTEN')]
  else {
    // Keep the actual absolute target within the owned tree while fitting this
    // simple ustar header, using a shorter sibling name when paths are long.
    const absolute = sentinel.replace(/\\/g, '/')
    sanitizedAbsolute = path.join(target, ...absolute.split('/').slice(1))
    if (Buffer.byteLength('package/' + absolute) > 100) {
      // PAX path override exercises long absolute names without truncated bytes.
      const value = 'path=' + absolute + '\n'; let length = Buffer.byteLength(value) + 3
      while (Buffer.byteLength(String(length) + ' ' + value) !== length) length = Buffer.byteLength(String(length) + ' ' + value)
      entries = [entry('package/PaxHeader', String(length) + ' ' + value, 'x'), entry('package/short', 'SYNTHETIC-NOT-WRITTEN')]
    } else entries = [entry('package/' + absolute, 'SYNTHETIC-NOT-WRITTEN')]
  }
  const file = path.join(folder, 'boundary.tar'); await fs.writeFile(file, archive(entries)); const warnings = []; let refused = false
  try { await tar.extract({ file, cwd: target, strip: 1, onwarn: code => warnings.push(code) }) } catch { refused = true }
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'SYNTHETIC-ORIGINAL'); assert.deepEqual(await fs.readdir(outside), ['sentinel.txt'])
  assert.equal(await fs.readFile(path.join(target, 'valid.txt'), 'utf8'), 'SYNTHETIC-VALID')
  await checkContainedLinks(target)
  if (kind === 'absolute-name') {
    assert.equal(refused, false)
    const relative = path.relative(target, await fs.realpath(sanitizedAbsolute))
    assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
    assert.equal(await fs.readFile(sanitizedAbsolute, 'utf8'), 'SYNTHETIC-NOT-WRITTEN')
    assert.equal((await fs.lstat(sanitizedAbsolute)).nlink, 1)
  } else assert.ok(refused || warnings.length > 0, 'Unsafe path/link must explicitly refuse or warn')
})
