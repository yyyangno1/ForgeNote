// Frozen synthetic corpus. Never reads a user's profile, key or historical logs.
const { createHash } = require('node:crypto')
const SPEC_VERSION = 'm1-performance-corpus/1'
const anchor = '2026-10-17'
function day(value, offset) {
  const date = new Date(value + 'T12:00:00Z'); date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}
function random(seed) {
  let state = seed >>> 0
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296 }
}
function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
function content(bytes, seed, id) {
  const prefix = '合成学习记录 ' + seed + ':' + id + '\n今天学习 Vue 与计算机网络。\n'
  const line = '- 学习记录、代码练习与复盘。sample-data-only\n'
  const size = Buffer.byteLength(line), remaining = bytes - Buffer.byteLength(prefix)
  const count = Math.floor(remaining / size)
  return prefix + line.repeat(count) + 'x'.repeat(remaining - count * size)
}
function makeCorpus({ seed = 101, scale = 'target' } = {}) {
  if (!Number.isSafeInteger(seed) || seed < 1 || !['empty', 'small', 'target', 'long'].includes(scale)) throw Error('Invalid fixture specification')
  const counts = scale === 'empty' ? [0, 0, 0] : scale === 'small' ? [31, 0, 20] : scale === 'long' ? [1, 0, 10] : [10000, 100, 1000]
  const [ordinary, long, items] = counts, total = ordinary + long, rand = random(seed)
  const order = Array.from({ length: total }, (_, i) => i)
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]] }
  const longIndices = new Set(order.slice(0, long))
  const diaries = Array.from({ length: total }, (_, i) => {
    const date = day(anchor, i + 1 - total)
    const bytes = scale === 'long' ? 900000 : longIndices.has(i) ? 100 * 1024 : 2 * 1024
    return { id: i + 1, diaryDate: date, title: '合成日记 ' + (i + 1), content: content(bytes, seed, i), summary: '仅用于隔离基准，不是真实学习记录。', createTime: date + 'T04:00:00.000Z', updateTime: date + 'T04:00:00.000Z' }
  })
  const todos = Array.from({ length: items }, (_, i) => ({ id: i + 1, content: '合成待办 ' + i, status: i % 4 === 0 ? 1 : 0, dueDate: i % 3 === 0 ? day(anchor, i % 15 - 7) : null, priority: 1 + i % 3, plannedDate: i % 5 === 0 ? anchor : null, deadlineOrigin: 'user', createTime: anchor + 'T04:00:00.000Z', updateTime: anchor + 'T04:00:00.000Z' }))
  const notes = { version: 1, settings: { nickname: '合成基准' }, nextIds: { diary: total + 1, todo: items + 1 }, diaries, todos, checkins: Array.from({ length: Math.min(items, 1000) }, (_, i) => day(anchor, -i)) }
  const fields = names => Object.fromEntries(names.map(name => [name, { origin: 'user', status: 'verified', evidence: null }]))
  const tasks = Array.from({ length: items }, (_, i) => ({ id: 'fixture-' + seed + '-' + i, title: '合成学习任务 ' + i, minutes: 30, date: null, startTime: null, endTime: null, deadline: null, priority: 1 + i % 3, completed: i % 4 === 0, edited: true, manualTask: true, actionVerified: true, fields: fields(['title', 'minutes', 'priority']), userFields: ['title', 'minutes', 'priority'], sources: [], sourceTodoId: null, taskRevision: 1, origin: 'manual', createdAt: anchor + 'T04:00:00.000Z' }))
  const learning = { version: 2, revision: 1, preferences: { direction: '继续探索，暂不固定方向', lookbackDays: 7, planDays: 3, dailyMinutes: 60, useRecordedMinutes: false, windowStart: '19:00', windowEnd: '22:00' }, config: { baseUrl: 'http://127.0.0.1:1/v1', model: '', maxTokens: 6000, temperature: 0.2, timeoutMs: 90000, encryptedKey: '' }, tasks, receipts: [], dismissed: [], dismissedRecords: [], analysis: null, pending: null, runs: [] }
  const spec = { version: SPEC_VERSION, seed, scale, anchor, ordinaryDiaries: ordinary, longDiaries: long, todos: items, tasks: items, feedbackEvents: 0, totalContentBytes: diaries.reduce((sum, row) => sum + Buffer.byteLength(row.content), 0) }
  return { notes, learning, spec, fingerprint: digest([spec, notes, learning]) }
}
function editPayload(data, index, label = '合成保存') {
  const original = data.notes.diaries.find(row => row.diaryDate === anchor)?.content || '新建合成日记。'
  return { diaryDate: anchor, title: label + ' ' + index, content: original + '\n合成保存标识 ' + index, summary: '' }
}
module.exports = { SPEC_VERSION, anchor, day, content, digest, makeCorpus, editPayload }
