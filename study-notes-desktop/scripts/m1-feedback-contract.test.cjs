const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const {
  LIMITS, FeedbackError, createFeedbackLedger, validateFeedbackLedger,
  appendFeedback, summarizeFeedback
} = require('../electron/execution-feedback')

const time = '2026-10-18T09:00:00.000Z'
const later = '2026-10-18T10:00:00.000Z'
const clone = value => JSON.parse(JSON.stringify(value))
function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
  return value
}
const digest = value => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')
function start(overrides = {}, origin = 'legacy') {
  return createFeedbackLedger({ id: 'task-1', taskRevision: 7, completed: false, minutes: 30, createdAt: time, ...overrides }, { origin })
}
function command(kind = 'complete', overrides = {}) {
  return { taskId: 'task-1', operationId: 'op-1', expectedTaskRevision: 7, kind, happenedAt: time, ...overrides }
}
function apply(ledger, value, taskRevision = 7, recordedAt = later) {
  return appendFeedback(ledger, value, { taskRevision, recordedAt })
}
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) }
  return value
}
function rejects(ledger, value, context = { taskRevision: 7, recordedAt: later }) {
  const before = clone(ledger)
  assert.throws(() => appendFeedback(ledger, value, context), FeedbackError)
  assert.deepEqual(ledger, before, '拒绝不得改变输入账本')
}
function corrected(ledger, target, replacement, overrides = {}, revision = 8) {
  return apply(ledger, command('correct', { operationId: 'fix-1', expectedTaskRevision: revision, targetEventId: target, replacement, ...overrides }), revision)
}

test('旧完成/取消的时间与实际用时未知，不拿估时或创建时间补齐', () => {
  for (const [task, status] of [[{ completed: true }, 'completed'], [{ completed: true, closedReason: 'cancelled' }, 'cancelled'], [{}, 'pending']]) {
    const ledger = start(task)
    assert.equal(ledger.version, 1)
    assert.equal(ledger.origin, 'legacy')
    const projection = validateFeedbackLedger(ledger)
    assert.equal(projection.status, status)
    assert.equal(projection.statusAt, null)
    assert.equal(projection.actualMinutes, null)
    assert.equal(projection.feedbackRevision, 0)
    assert.deepEqual(ledger.events, [])
  }
})
test('新任务基线必须待进行，create 不改变传入任务', () => {
  const task = freeze({ id: '中文任务', taskRevision: 0, completed: false })
  assert.equal(createFeedbackLedger(task, { origin: 'new' }).origin, 'new')
  assert.throws(() => start({ completed: true }, 'new'), FeedbackError)
  assert.throws(() => start({}, 'model'), FeedbackError)
  assert.equal(task.completed, false)
})
test('建立旧任务基线也拒绝访问器、非普通对象和未知关闭语义', () => {
  const accessor = { id: 'task-1', taskRevision: 7, completed: false }
  Object.defineProperty(accessor, 'completed', { enumerable: true, get() { throw new Error('不能执行 getter') } })
  assert.throws(() => createFeedbackLedger(accessor, { origin: 'legacy' }), FeedbackError)
  const inherited = Object.assign(Object.create({ minutes: 99 }), { id: 'task-1', taskRevision: 7, completed: false })
  assert.throws(() => createFeedbackLedger(inherited, { origin: 'legacy' }), FeedbackError)
  assert.throws(() => start({ completed: true, closedReason: 'success' }), FeedbackError)
})
test('完成、补记、重开、改期、取消及再次重开的完整正例', () => {
  let ledger = start()
  const cases = [
    ['complete', { actualMinutes: 0 }, 'completed', 0],
    ['report', { actualMinutes: 45 }, 'completed', 45],
    ['reopen', {}, 'pending', 45],
    ['postpone', { plannedDate: '2026-10-22' }, 'pending', 45],
    ['cancel', {}, 'cancelled', 45],
    ['reopen', { actualMinutes: null }, 'pending', null]
  ]
  cases.forEach(([kind, extra, status, actualMinutes], index) => {
    const result = apply(ledger, command(kind, { operationId: `op-${index}`, expectedTaskRevision: 7 + index, ...extra }), 7 + index)
    assert.equal(result.duplicate, false)
    assert.equal(result.nextTaskRevision, 8 + index)
    assert.equal(result.projection.status, status)
    assert.equal(result.projection.actualMinutes, actualMinutes)
    assert.equal(result.projection.feedbackRevision, index + 1)
    ledger = result.ledger
  })
  assert.deepEqual(validateFeedbackLedger(ledger).schedule, { eventId: 'op-3', date: '2026-10-22' })
})
test('未给实际值保持，null 清空，0 保留为明确零', () => {
  let result = apply(start(), command('report', { actualMinutes: 20 }))
  result = apply(result.ledger, command('complete', { operationId: 'complete', expectedTaskRevision: 8 }), 8)
  assert.equal(result.projection.actualMinutes, 20)
  result = apply(result.ledger, command('report', { operationId: 'clear', expectedTaskRevision: 9, actualMinutes: null }), 9)
  assert.equal(result.projection.actualMinutes, null)
  result = apply(result.ledger, command('report', { operationId: 'zero', expectedTaskRevision: 10, actualMinutes: 0 }), 10)
  assert.equal(result.projection.actualMinutes, 0)
})
test('历史终态补记用时不捏造状态发生时间', () => {
  const result = apply(start({ completed: true }), command('report', { actualMinutes: 15 }))
  assert.equal(result.projection.statusAt, null)
  assert.equal(result.projection.status, 'completed')
  assert.equal(result.projection.actualMinutes, 15)
})
for (const [status, invalid] of [['pending', ['reopen']], ['completed', ['complete', 'cancel', 'postpone']], ['cancelled', ['complete', 'cancel', 'postpone']]]) {
  for (const kind of invalid) test(`非法转换 ${status} → ${kind} 拒绝`, () => {
    const ledger = start({ completed: status !== 'pending', ...(status === 'cancelled' ? { closedReason: 'cancelled' } : {}) })
    rejects(ledger, command(kind, kind === 'postpone' ? { plannedDate: '2026-10-21' } : {}))
  })
}
test('同操作重发、不同键顺序及更高整体版本重试均不增加事件', () => {
  const input = freeze(command('complete', { actualMinutes: 30, reason: '今天完成' }))
  const first = apply(freeze(start()), input)
  const reordered = Object.fromEntries(Object.entries(input).reverse())
  for (const taskRevision of [8, 40]) {
    const repeat = appendFeedback(freeze(first.ledger), reordered, { taskRevision, recordedAt: '2026-10-17T00:00:00.000Z' })
    assert.equal(repeat.duplicate, true)
    assert.equal(repeat.nextTaskRevision, taskRevision)
    assert.deepEqual(repeat.ledger, first.ledger)
    assert.deepEqual(repeat.projection, first.projection)
  }
})
test('理由缺省与空字符串为同一请求；省略实际值与明确 null 不是同一请求', () => {
  const first = apply(start(), command())
  assert.equal(apply(first.ledger, command('complete', { reason: '' }), 8).duplicate, true)
  rejects(first.ledger, command('complete', { actualMinutes: null }), { taskRevision: 8, recordedAt: later })
})
test('同操作异内容、过期版本、未来版本、错 taskId、缺操作 ID 都拒绝', () => {
  const first = apply(start(), command())
  for (const value of [command('complete', { reason: '不同内容' }), command('report', { operationId: 'new', actualMinutes: 10 }), command('report', { operationId: 'new', expectedTaskRevision: 9, actualMinutes: 10 }), command('report', { operationId: 'new', expectedTaskRevision: 8, taskId: 'task-other', actualMinutes: 10 }), command('report', { operationId: '', expectedTaskRevision: 8, actualMinutes: 10 })]) {
    rejects(first.ledger, value, { taskRevision: 8, recordedAt: later })
  }
})
test('连续纠正使用原事件与最近纠正的链，输入均保持不变', () => {
  const first = apply(start(), command('complete', { actualMinutes: 30 }))
  const second = corrected(freeze(first.ledger), 'op-1', { happenedAt: null, actualMinutes: 0, reason: '纠正' })
  assert.equal(second.ledger.events[1].supersedesEventId, 'op-1')
  assert.equal(second.projection.actualMinutes, 0)
  assert.equal(second.projection.statusAt, null)
  const third = corrected(second.ledger, 'op-1', { happenedAt: time, actualMinutes: 35 }, { operationId: 'fix-2' }, 9)
  assert.equal(third.ledger.events[2].supersedesEventId, 'fix-1')
  assert.equal(third.projection.actualMinutes, 35)
  assert.equal(third.projection.statusAt, time)
  assert.equal(first.ledger.events[0].actualMinutes, 30)
})
test('纠正早期实际值在原位置重放，不覆盖后续明确报告', () => {
  let result = apply(start(), command('complete', { actualMinutes: 30 }))
  result = apply(result.ledger, command('report', { operationId: 'report', expectedTaskRevision: 8, actualMinutes: 50 }), 8)
  result = corrected(result.ledger, 'op-1', { happenedAt: null, actualMinutes: 20 }, {}, 9)
  assert.equal(result.projection.actualMinutes, 50)
  assert.equal(result.projection.actualMinutesEventId, 'report')
  assert.equal(result.projection.statusAt, null)
})
test('完整纠正删除先前实际字段，不从原动作偷偷继承', () => {
  const first = apply(start(), command('complete', { actualMinutes: 30 }))
  const result = corrected(first.ledger, 'op-1', { happenedAt: time })
  assert.equal(result.projection.actualMinutes, null)
  assert.equal(result.projection.actualMinutesEventId, null)
})
test('纠正取消原因不能复活已取消任务，重开必须独立事件', () => {
  const first = apply(start(), command('cancel', { actualMinutes: 12 }))
  const result = corrected(first.ledger, 'op-1', { happenedAt: time, reason: '换方向', actualMinutes: 12 })
  assert.equal(result.projection.status, 'cancelled')
  assert.equal(result.projection.reason, '换方向')
})
test('早期改期纠正不覆盖后续改期；保留 schedule 事件归属供服务层保护人工修改', () => {
  let result = apply(start(), command('postpone', { plannedDate: '2026-10-20' }))
  result = apply(result.ledger, command('postpone', { operationId: 'later-date', expectedTaskRevision: 8, plannedDate: '2026-10-25' }), 8)
  result = corrected(result.ledger, 'op-1', { happenedAt: time, plannedDate: '2026-10-21' }, {}, 9)
  assert.deepEqual(result.projection.schedule, { eventId: 'later-date', date: '2026-10-25' })
})
test('不能纠正未来事件、纠正事件或改变原动作类型', () => {
  const first = apply(start(), command('complete', { actualMinutes: 30 }))
  rejects(first.ledger, command('correct', { expectedTaskRevision: 8, operationId: 'fix', targetEventId: 'missing', replacement: { happenedAt: time } }), { taskRevision: 8, recordedAt: later })
  const second = corrected(first.ledger, 'op-1', { happenedAt: time })
  rejects(second.ledger, command('correct', { expectedTaskRevision: 9, operationId: 'fix-2', targetEventId: 'fix-1', replacement: { happenedAt: time } }), { taskRevision: 9, recordedAt: later })
  rejects(first.ledger, command('correct', { expectedTaskRevision: 8, operationId: 'fix', targetEventId: 'op-1', replacement: { kind: 'cancel', happenedAt: time } }), { taskRevision: 8, recordedAt: later })
})
for (const value of [-1, 0.5, '30', NaN, Infinity, undefined, LIMITS.actualMinutes + 1]) test(`非法实际分钟 ${String(value)} 拒绝`, () => {
  rejects(start(), command('report', { actualMinutes: value }))
})
test('累计实际时长允许超过单日和预计上限，但保持整数边界', () => {
  for (const actualMinutes of [0, 1, 721, 1441, LIMITS.actualMinutes]) assert.equal(apply(start(), command('report', { actualMinutes })).projection.actualMinutes, actualMinutes)
})
for (const date of ['2026-02-29', '2026-13-01', '2026-04-31', '明天', '2026-10-20T00:00:00Z', '', null]) test(`无效改期日期 ${String(date)} 拒绝`, () => {
  rejects(start(), command('postpone', { plannedDate: date }))
})
test('闰日绝对日期不使用本地时区重解释；postpone 不伪造状态时间', () => {
  const result = apply(start(), command('postpone', { plannedDate: '2028-02-29', happenedAt: null }))
  assert.equal(result.projection.schedule.date, '2028-02-29')
  assert.equal(result.projection.statusAt, null)
})
for (const happenedAt of ['2026-10-18T17:00:00+08:00', '2026-10-18', 'not-a-date', '2026-02-29T00:00:00.000Z', '2026-10-18T11:00:00.000Z']) test(`不规范或未来发生时间 ${happenedAt} 拒绝`, () => {
  rejects(start(), command('complete', { happenedAt }))
})
test('墙钟倒退不改变事件顺序，仍以连续 revision 投影', () => {
  let result = apply(start(), command('report', { actualMinutes: 5 }))
  result = apply(result.ledger, command('report', { operationId: 'clock-back', expectedTaskRevision: 8, happenedAt: '2026-10-17T00:00:00.000Z', actualMinutes: 10 }), 8, '2026-10-17T00:00:01.000Z')
  assert.equal(result.projection.actualMinutes, 10)
})
test('纠正发生时间可晚于原写入，但不能晚于纠正写入时刻', () => {
  const first = apply(start(), command('complete'))
  assert.equal(corrected(first.ledger, 'op-1', { happenedAt: '2026-10-18T09:30:00.000Z' }).projection.statusAt, '2026-10-18T09:30:00.000Z')
  assert.throws(() => corrected(first.ledger, 'op-1', { happenedAt: '2026-10-18T10:30:00.000Z' }), FeedbackError)
})
test('额外字段、原型、访问器、符号键和带副属性数组不静默丢弃', () => {
  rejects(start(), command('complete', { completed: true }))
  const inherited = Object.assign(Object.create({ actualMinutes: 50 }), command())
  rejects(start(), inherited)
  const accessor = command(); Object.defineProperty(accessor, 'reason', { enumerable: true, get() { throw new Error('getter 不得执行') } })
  rejects(start(), accessor)
  const symbol = command(); symbol[Symbol('hidden')] = 1
  rejects(start(), symbol)
  const ledger = start(); ledger.events.extra = 'unexpected'
  assert.throws(() => validateFeedbackLedger(ledger), FeedbackError)
  assert.throws(() => validateFeedbackLedger(JSON.parse('{"__proto__":{},"version":1}')), FeedbackError)
})
test('输入账本摘要、链、条目、版本和任务绑定损坏一律拒绝', () => {
  const first = apply(start(), command('complete', { actualMinutes: 30 }))
  const fixed = corrected(first.ledger, 'op-1', { happenedAt: time, actualMinutes: 20 }).ledger
  const corruptions = [
    ledger => { ledger.version = 2 },
    ledger => { ledger.events[0].actualMinutes = 99 },
    ledger => { ledger.events[0].requestHash = '0'.repeat(64) },
    ledger => { ledger.events[0].revision = 2 },
    ledger => { ledger.events[0].taskId = 'wrong' },
    ledger => { ledger.events[1].expectedTaskRevision = 7 },
    ledger => { ledger.events[1].supersedesEventId = 'wrong' },
    ledger => { ledger.events[1].operationId = 'op-1' },
    ledger => { ledger.events.reverse() },
    ledger => { ledger.baseline.statusAt = time },
    ledger => { ledger.baseline.actualMinutes = 30 },
    ledger => { ledger.events[0].unexpected = true },
    ledger => { delete ledger.events[0] }
  ]
  for (const corrupt of corruptions) {
    const bad = clone(fixed); corrupt(bad)
    assert.throws(() => validateFeedbackLedger(bad), FeedbackError)
  }
})
test('集合只数各任务最新有效累计值，未知与零分开，不接收日记总时长', () => {
  const zero = apply(start(), command('complete', { actualMinutes: 0 })).ledger
  const second = start({ id: 'task-2', completed: true })
  const third = apply(start({ id: 'task-3' }), command('cancel', { taskId: 'task-3', operationId: 'cancel-3', actualMinutes: 12 })).ledger
  const summary = summarizeFeedback([zero, second, third])
  assert.deepEqual(summary, { tasks: 3, pending: 0, completed: 2, cancelled: 1, knownMinutes: 12, knownMinutesTasks: 2, zeroMinuteTasks: 1, unknownMinutesTasks: 1, unknownStatusTimeTasks: 1, effectivePostponements: 0, events: 2 })
  assert.throws(() => summarizeFeedback([zero, zero]), FeedbackError)
  const collision = apply(start({ id: 'task-other' }), command('complete', { taskId: 'task-other' })).ledger
  assert.throws(() => summarizeFeedback([zero, collision]), FeedbackError)
})
test('整体任务版本可跨过普通编辑，但不可回退或溢出', () => {
  const first = apply(start(), command('complete'))
  const result = apply(first.ledger, command('reopen', { operationId: 'after-edit', expectedTaskRevision: 20 }), 20)
  assert.equal(result.nextTaskRevision, 21)
  rejects(first.ledger, command('report', { actualMinutes: 1 }), { taskRevision: 7, recordedAt: later })
  rejects(start(), command('complete', { expectedTaskRevision: Number.MAX_SAFE_INTEGER }), { taskRevision: Number.MAX_SAFE_INTEGER, recordedAt: later })
})
test('边界容量不裁剪历史；到上限仍允许同请求重试', () => {
  const ledger = start()
  for (let i = 0; i < LIMITS.eventsPerTask; i++) {
    const value = { ...command('report', { operationId: `bulk-${i}`, expectedTaskRevision: 7 + i, actualMinutes: i % 100 }), reason: '' }
    ledger.events.push({ ...value, revision: i + 1, recordedAt: later, requestHash: digest(value) })
  }
  assert.equal(validateFeedbackLedger(ledger).feedbackRevision, LIMITS.eventsPerTask)
  const last = command('report', { operationId: `bulk-${LIMITS.eventsPerTask - 1}`, expectedTaskRevision: 6 + LIMITS.eventsPerTask, actualMinutes: (LIMITS.eventsPerTask - 1) % 100 })
  assert.equal(apply(ledger, last, 7 + LIMITS.eventsPerTask).duplicate, true)
  const oldest = command('report', { operationId: 'bulk-0', expectedTaskRevision: 7, actualMinutes: 0 })
  assert.equal(apply(ledger, oldest, 7 + LIMITS.eventsPerTask).duplicate, true, '不能只给最近200次保留幂等')
  rejects(ledger, command('report', { operationId: 'overflow', expectedTaskRevision: 7 + LIMITS.eventsPerTask, actualMinutes: 1 }), { taskRevision: 7 + LIMITS.eventsPerTask, recordedAt: later })
  assert.equal(ledger.events.length, LIMITS.eventsPerTask)
})
test('集合总事件容量在投影前检查，不先解析超限的事件正文', () => {
  // Each ledger is structurally bounded. Deliberately invalid bodies should not
  // be visited when the collection itself already exceeds its frozen budget.
  const ledgers = Array.from({ length: LIMITS.eventsTotal / LIMITS.eventsPerTask + 1 }, (_, index) => {
    const ledger = start({ id: `task-${index}` })
    ledger.events = Array.from({ length: LIMITS.eventsPerTask }, () => null)
    return ledger
  })
  assert.throws(() => summarizeFeedback(ledgers), error => error instanceof FeedbackError && error.code === 'FEEDBACK_CAPACITY')
})
test('24 个固定种子 × 80 次合法动作，JSON 往返/重试/纠正与独立状态 oracle 一致', () => {
  for (let seed = 1; seed <= 24; seed++) {
    let random = seed, ledger = start(), taskRevision = 7, status = 'pending', actualMinutes = null
    const next = () => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0)
    for (let step = 0; step < 80; step++) {
      const kinds = status === 'pending' ? ['report', 'complete', 'cancel', 'postpone'] : ['report', 'reopen']
      const kind = kinds[next() % kinds.length]
      const value = command(kind, { operationId: `seed-${seed}-${step}`, expectedTaskRevision: taskRevision, ...(kind === 'report' ? { actualMinutes: next() % 7 === 0 ? null : next() % 1000 } : {}), ...(kind === 'postpone' ? { plannedDate: `2026-11-${String(next() % 28 + 1).padStart(2, '0')}` } : {}) })
      const result = apply(ledger, value, taskRevision)
      taskRevision++
      if (kind === 'complete') status = 'completed'
      if (kind === 'cancel') status = 'cancelled'
      if (kind === 'reopen') status = 'pending'
      if (kind === 'report') actualMinutes = value.actualMinutes
      assert.equal(result.projection.status, status)
      assert.equal(result.projection.actualMinutes, actualMinutes)
      assert.equal(apply(result.ledger, value, taskRevision).duplicate, true)
      ledger = clone(result.ledger)
      if (step % 13 === 0) {
        // Correct the just-created action. Distinct oracle updates the explicit report only.
        const replacement = { happenedAt: null, reason: '合成纠正', ...(kind === 'report' ? { actualMinutes: next() % 500 } : {}), ...(kind === 'postpone' ? { plannedDate: '2026-12-01' } : {}) }
        const fixed = corrected(ledger, value.operationId, replacement, { operationId: `fix-${seed}-${step}` }, taskRevision)
        taskRevision++
        if (kind === 'report') actualMinutes = replacement.actualMinutes
        assert.equal(fixed.projection.status, status)
        assert.equal(fixed.projection.actualMinutes, actualMinutes)
        ledger = clone(fixed.ledger)
      }
      assert.deepEqual(validateFeedbackLedger(ledger), appendFeedback(ledger, value, { taskRevision, recordedAt: later }).projection)
    }
    assert.equal(summarizeFeedback([ledger]).events, ledger.events.length)
  }
})
