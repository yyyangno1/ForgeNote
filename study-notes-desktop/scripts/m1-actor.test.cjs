const { test } = require('node:test')
const assert = require('node:assert/strict')
const { validateExtraction } = require('../electron/learning')
const P = require('../electron/learning-policy')
const G = require('../electron/learning-guards')
function task(content) {
  const source = { kind: 'diary', id: 1, date: '2026-10-15', content, title: '主体语法合成样例', revision: 'actor-fixture' }
  const raw = { facts: [], observations: [], tasks: [{ title: '学习Python', priority: 2, minutes: 30, deadline: null, sources: [{ kind: 'diary', id: 1, quote: content }] }] }
  return validateExtraction(raw, { sources: [source], from: '2026-10-09', to: '2026-10-15' }, 'Python').tasks[0]
}
for (const prefix of ['我计划', '本人计划', '我决定', '我安排', '本人准备', '我打算', '我会', '我将', '我要', '我需要', '我必须', '我务必', '我继续', '我接下来计划', '我决定准备', '本人目前计划', '我计划：', '我 计划 ', '我决定接下来计划准备打算']) test('本人意向语法不因修饰词变化丢失归属：' + prefix, () => {
  const result = task(prefix + '明天学习Python。')
  assert.equal(result.actionVerified, true); assert.equal(result.owner, 'self')
  assert.equal(result.deadline, null, '意向仍不能提升为硬截止')
})
for (const content of ['我弟弟计划明天学习Python。', '我的妹妹准备明天学习Python。', '我同事计划明天学习Python。', '我的朋友明天学习Python。', '张伟计划明天学习Python。', '室友准备明天学习Python。', '我希望明天学习Python。', '我想要明天学习Python。', '我考虑明天学习Python。', '如果我计划明天学习Python。', '> 我计划明天学习Python。', '例如我计划明天学习Python。', '我们计划明天学习Python。', '我不计划明天学习Python。', '小王说：我计划明天学习Python。']) test('本人语法不能绕过他人/愿望/条件/引用/否定：' + content, () => {
  assert.notEqual(task(content)?.actionVerified, true)
})
test('主体规则仍区分本人实际时长与拥有关系，而非 startsWith(我)', () => {
  for (const content of ['我弟弟学习30分钟。', '我的妹妹今天学习30分钟。']) {
    const source = { kind: 'diary', id: 1, date: '2026-10-15', content, revision: 'duration-fixture' }
    assert.equal(P.stats(P.actualFacts({ sources: [source], from: '2026-10-09', to: '2026-10-15' })).minutes, null)
  }
  assert.equal(G.actorIntent({ text: '本人计划明天学习Python。' }).eligible, true)
  assert.equal(G.actorIntent({ text: '我的弟弟计划明天学习Python。' }).eligible, false)
})
test('语句主体跨逗号继承；技术对象置前不是他人姓名', () => {
  assert.equal(task('张伟学习30分钟，明天学习Python。').actionVerified, false)
  const objectFirst = task('Python必须明天完成。')
  assert.equal(objectFirst.actionVerified, true); assert.equal(objectFirst.deadline, '2026-10-16')
})
