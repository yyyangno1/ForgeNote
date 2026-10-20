const { test } = require('node:test')
const assert = require('node:assert/strict')
const { makeCorpus, content, day, editPayload } = require('./m1-fixtures.cjs')
const { digest } = require('./m1-fixtures.cjs')
const lock = require('./m1-corpus-lock.json')
const { corpus, VERSION } = require('./m1-quality-corpus.cjs')
test('冻结语料同种子同指纹，独立种子改变内容和长文分布', () => {
  const first = makeCorpus({ seed: 101, scale: 'small' }), same = makeCorpus({ seed: 101, scale: 'small' }), other = makeCorpus({ seed: 202, scale: 'small' })
  assert.equal(first.fingerprint, same.fingerprint); assert.notEqual(first.fingerprint, other.fingerprint)
})
test('万篇混合语料满足数量、UTF8字节、唯一日期和ID要求', () => {
  const data = makeCorpus()
  assert.equal(data.notes.diaries.length, 10100); assert.equal(data.learning.tasks.length, 1000); assert.equal(data.notes.todos.length, 1000)
  assert.equal(new Set(data.notes.diaries.map(row => row.diaryDate)).size, 10100)
  assert.equal(new Set(data.notes.diaries.map(row => row.id)).size, 10100)
  assert.equal(data.notes.diaries.filter(row => Buffer.byteLength(row.content) === 102400).length, 100)
  assert.equal(data.notes.diaries.filter(row => Buffer.byteLength(row.content) === 2048).length, 10000)
  assert.equal(data.spec.feedbackEvents, 0, '不能假装尚未实现的反馈事件已有验收')
  assert.equal(data.notes.diaries.at(-1).diaryDate, '2026-10-17')
})
test('空、小、极长单篇与跨年日期样例明确分开', () => {
  assert.equal(makeCorpus({ scale: 'empty' }).notes.diaries.length, 0)
  assert.equal(makeCorpus({ scale: 'small' }).notes.diaries.length, 31)
  assert.equal(Buffer.byteLength(makeCorpus({ scale: 'long' }).notes.diaries[0].content), 900000)
  assert.equal(day('2024-03-01', -1), '2024-02-29')
  assert.equal(day('2026-01-01', -1), '2025-12-31')
  assert.equal(Buffer.byteLength(content(2048, 303, 1)), 2048)
})
test('生成器拒绝未定义规模和种子，不读取外部路径', () => {
  for (const options of [{ scale: '../../personal' }, { seed: 0 }, { seed: 1.2 }]) assert.throws(() => makeCorpus(options))
})
test('冻结指纹拦截语料/标签漂移；留出集20条不参与开发运行', () => {
  assert.equal(VERSION, lock.qualityVersion); assert.equal(digest(corpus), lock.qualityFingerprint)
  assert.equal(corpus.length, 60); assert.equal(corpus.filter(row => row.split === 'holdout').length, 20)
  assert.equal(new Set(corpus.map(row => row.id)).size, 60)
  for (const profile of lock.profiles) assert.equal(makeCorpus(profile).fingerprint, profile.fingerprint)
})
test('连续保存负载每次保留原始长文，不能首轮后变为短句', () => {
  const data = makeCorpus({ scale: 'long' }), original = data.notes.diaries[0].content
  for (let i = 0; i < 100; i++) {
    const payload = editPayload(data, i)
    assert.ok(payload.content.startsWith(original)); assert.ok(Buffer.byteLength(payload.content) >= 900000)
    assert.equal(payload.title, '合成保存 ' + i)
  }
  assert.equal(editPayload(makeCorpus({ scale: 'empty' }), 0).diaryDate, '2026-10-17')
})
