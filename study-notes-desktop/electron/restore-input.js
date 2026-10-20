// Read-only backup input boundary. Not a restore transaction or renderer API.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { TextDecoder } = require('node:util')
const { LocalDataError, validateState } = require('./local-store')
const { normalizeLearningState, validateConfig } = require('./learning')
const { digest, validDate, sourceRevision } = require('./learning-policy')
const fileIdentity = require('./file-identity')

const MiB = 1024 * 1024
const LIMITS = Object.freeze({ manifestBytes: 64 * 1024, notesBytes: 64 * MiB, learningBytes: 32 * MiB, entries: 100000, runs: 1000, depth: 32, nodes: 2000000 })
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const fail = message => { throw new LocalDataError('备份校验失败：' + message) }
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function keys(value, allowed, label) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) fail(label + '包含不支持的字段。')
}
function boundedGraph(value, limits) {
  let count = 0
  function walk(node, depth) {
    if (++count > limits.nodes || depth > limits.depth) fail('内容层级或条目总量超限。')
    if (typeof node === 'number' && !Number.isFinite(node)) fail('包含非有限数值。')
    if (!node || typeof node !== 'object') return
    for (const key of Object.keys(node)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) fail('包含危险对象键。')
      walk(node[key], depth + 1)
    }
  }
  walk(value, 0)
}
function parse(bytes, limits) {
  let value
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { fail('文件不是完整、有效的UTF-8 JSON。') }
  boundedGraph(value, limits)
  return value
}
function rows(value, max, label) {
  if (!Array.isArray(value) || value.length > max) fail(label + '数量或类型不正确。')
}
function optionalText(value, max, label) {
  if (value !== undefined && value !== null && (typeof value !== 'string' || value.length > max)) fail(label + '格式不正确。')
}
function timestamp(value) {
  if (value !== undefined && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)) fail('时间戳格式不正确。')
}
function source(ref, requireRevision = true) {
  if (!object(ref) || !['diary', 'todo'].includes(ref.kind) || !Number.isSafeInteger(ref.id) || ref.id < 1 || (requireRevision && typeof ref.revision !== 'string') || (ref.revision !== undefined && (typeof ref.revision !== 'string' || !ref.revision || ref.revision.length > 200))) fail('来源引用格式不正确。')
  optionalText(ref.quote, 12000, '引用原文')
  optionalText(ref.title, 500, '来源标题')
  if (ref.date != null && !validDate(ref.date)) fail('来源日期格式不正确。')
}
function validateNotesInput(notes, limits = LIMITS) {
  boundedGraph(notes, limits)
  keys(notes, ['version', 'settings', 'nextIds', 'diaries', 'todos', 'checkins', 'todoOperations'], '记录文件')
  keys(notes.settings, ['nickname'], '个人设置'); keys(notes.nextIds, ['diary', 'todo'], '记录计数器')
  rows(notes.diaries, limits.entries, '日记'); rows(notes.todos, limits.entries, '待办'); rows(notes.checkins, limits.entries, '打卡')
  try { validateState(notes) } catch { fail('日记、待办或打卡数据格式不正确。') }
  for (const diary of notes.diaries) {
    keys(diary, ['id', 'diaryDate', 'title', 'content', 'summary', 'createTime', 'updateTime'], '日记')
    timestamp(diary.createTime); timestamp(diary.updateTime)
  }
  for (const todo of notes.todos) {
    keys(todo, ['id', 'content', 'status', 'priority', 'dueDate', 'plannedDate', 'deadlineOrigin', 'deadlineEvidence', 'learningTaskId', 'createTime', 'updateTime', 'todoRevision'], '待办')
    timestamp(todo.createTime); timestamp(todo.updateTime)
    optionalText(todo.learningTaskId, 200, '关联任务')
    if (todo.plannedDate != null && !validDate(todo.plannedDate)) fail('待办计划日期格式不正确。')
    if (todo.deadlineOrigin != null && !['user', 'record', 'legacy_import', 'unknown'].includes(todo.deadlineOrigin)) fail('待办截止来源不正确。')
    if (todo.deadlineEvidence != null) source(todo.deadlineEvidence)
  }
  return notes
}
function validateBackupStates(notes, learning, limits = LIMITS) {
  validateNotesInput(notes, limits); boundedGraph(learning, limits)
  keys(learning, ['version', 'revision', 'preferences', 'config', 'tasks', 'receipts', 'dismissed', 'dismissedRecords', 'analysis', 'pending', 'runs'], '学习文件')
  keys(learning.config, ['baseUrl', 'model', 'maxTokens', 'temperature', 'timeoutMs', 'encryptedKey', 'credentialOrigin', 'adapter'], '服务配置')
  const config = learning.config
  if (typeof config.model !== 'string' || typeof config.encryptedKey !== 'string' || config.encryptedKey.length > 16000) fail('服务配置格式不正确。')
  try { validateConfig({ ...config, model: config.model || 'restore-validation-only' }) } catch { fail('服务配置格式不正确。') }
  if (config.credentialOrigin != null && config.credentialOrigin !== new URL(config.baseUrl).origin) fail('凭据来源与服务不一致。')
  if (config.adapter !== undefined && config.adapter !== 'openai-json-v1') fail('不支持的服务适配器。')
  rows(learning.tasks, limits.entries, '学习任务'); rows(learning.runs, limits.runs, '运行记录')
  for (const name of ['dismissed', 'dismissedRecords']) if (learning[name] !== undefined) rows(learning[name], limits.entries, name)
  if (!object(learning.preferences) || (learning.preferences.useRecordedMinutes !== undefined && typeof learning.preferences.useRecordedMinutes !== 'boolean')) fail('规划偏好格式不正确。')
  let normalized
  try { normalized = normalizeLearningState(learning) } catch { fail('学习数据格式不正确。') }
  for (const task of normalized.tasks) {
    if (!task.id || task.id.length > 200 || !task.title.trim() || !object(task.fields)) fail('学习任务标识、名称或字段来源不正确。')
    for (const key of ['manualTask', 'legacyProtected', 'explicitRestart']) if (task[key] !== undefined && typeof task[key] !== 'boolean') fail('任务控制标志必须是布尔值。')
    if (task.sourceTodoId != null && (!Number.isSafeInteger(task.sourceTodoId) || task.sourceTodoId < 1)) fail('关联待办标识不正确。')
    for (const key of ['subject', 'candidateReason', 'originKey', 'aiIdentity', 'projectScope']) optionalText(task[key], 2000, '任务元数据')
    for (const [key, allowed] of [['actionKind', ['learn', 'review', 'work']], ['origin', ['manual', 'ai']], ['owner', ['self', 'shared', 'other_or_unknown', 'unknown']], ['intentType', ['action', 'wish', 'unknown']], ['closedReason', ['completed', 'cancelled']]]) if (task[key] !== undefined && !allowed.includes(task[key])) fail('任务语义枚举不正确。')
    timestamp(task.createdAt)
    for (const key of ['date', 'deadline', 'suggestedDate', 'legacyDeadline', 'openedOn']) if (task[key] != null && !validDate(task[key])) fail('任务日期格式不正确。')
    for (const key of ['startTime', 'endTime']) if (task[key] != null && (typeof task[key] !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(task[key]))) fail('任务时刻格式不正确。')
    rows(task.sources, 100, '任务引用'); task.sources.forEach(ref => source(ref))
    keys(task.fields, ['title', 'minutes', 'date', 'startTime', 'deadline', 'priority', 'completed'], '任务字段来源')
    for (const field of Object.values(task.fields)) {
      keys(field, ['origin', 'status', 'evidence'], '字段元数据')
      if (!object(field) || !['user', 'todo', 'record', 'estimate', 'suggestion', 'scheduler', 'unknown', 'legacy'].includes(field.origin) || !['verified', 'unverified', 'unknown', 'suggested'].includes(field.status)) fail('任务字段来源不正确。')
      if (field.evidence != null) source(field.evidence)
    }
  }
  const receiptIds = new Set()
  for (const receipt of normalized.receipts) {
    if (!receipt.id || receipt.id.length > 100 || receiptIds.has(receipt.id) || !/^[0-9a-f]{64}$/.test(receipt.payload)) fail('操作回执格式或标识不正确。')
    receiptIds.add(receipt.id)
  }
  for (const record of normalized.dismissedRecords) {
    rows(record.sources, 100, '已删除任务引用'); record.sources.forEach(ref => source(ref, false))
  }
  if (normalized.analysis) {
    const analysis = normalized.analysis
    rows(analysis.facts, limits.entries, '事实'); rows(analysis.observations, limits.entries, '观察'); rows(analysis.inputSources, limits.entries, '分析来源')
    analysis.inputSources.forEach(ref => source(ref))
    for (const item of [...analysis.facts, ...analysis.observations]) {
      if (!object(item) || typeof item.text !== 'string' || item.text.length > 12000) fail('事实或观察格式不正确。')
      rows(item.sources, 100, '事实或观察引用'); item.sources.forEach(ref => source(ref))
      if (item.minutes != null && (!Number.isInteger(item.minutes) || item.minutes < 0 || item.minutes > 1440)) fail('事实时长格式不正确。')
    }
    for (const key of ['review', 'suggestion', 'supplement']) optionalText(analysis[key], 12000, '分析文本')
  }
  if (normalized.pending) {
    const question = normalized.pending.question
    if (!object(question)) fail('方向问题格式不正确。')
    rows(question.options, 3, '方向选项')
    if (question.options.length < 2 || question.options.some(item => typeof item !== 'string' || !item.trim() || item.length > 200)) fail('方向选项格式不正确。')
    optionalText(question.text, 2000, '方向问题'); optionalText(question.reason, 2000, '方向依据')
    if (question.sources) { rows(question.sources, 100, '方向引用'); question.sources.forEach(ref => source(ref)) }
  }
  const runIds = new Set()
  for (const run of normalized.runs) {
    if (!object(run) || typeof run.id !== 'string' || !run.id || run.id.length > 200 || runIds.has(run.id) || !['running', 'success', 'error', 'cancelled', 'interrupted', 'awaiting_direction', 'insufficient_evidence'].includes(run.status) || !['testing', 'extracting', 'planning'].includes(run.stage)) fail('运行记录标识或状态不正确。')
    runIds.add(run.id)
    timestamp(run.time)
    for (const key of ['durationMs', 'tokens', 'calls', 'sourceCount']) if (run[key] != null && (!Number.isSafeInteger(run[key]) || run[key] < 0)) fail('运行计数不正确。')
    optionalText(run.error, 12000, '运行错误'); optionalText(run.model, 200, '运行模型')
  }
  // Historical missing/changed sources are not fabricated or silently deleted.
  const sourceMaps = { diary: new Map(notes.diaries.map(row => [row.id, row])), todo: new Map(notes.todos.map(row => [row.id, row])) }
  const revisions = new Map()
  const staleReferences = normalized.tasks.reduce((count, task) => count + task.sources.filter(ref => {
    const key = ref.kind + ':' + ref.id
    if (!revisions.has(key)) {
      const row = sourceMaps[ref.kind].get(ref.id)
      revisions.set(key, row ? sourceRevision(row, ref.kind) : null)
    }
    return revisions.get(key) !== ref.revision
  }).length, 0)
  return { notes, learning: normalized, summary: { diaries: notes.diaries.length, todos: notes.todos.length, checkins: notes.checkins.length, tasks: normalized.tasks.length, feedbackEvents: normalized.tasks.reduce((sum, task) => sum + (task.execution?.events.length || 0), 0), cancelledTasks: normalized.tasks.filter(task => require('./task-execution').statusOf(task) === 'cancelled').length, staleReferences, notesVersion: notes.version, learningVersion: learning.version, containsSavedCredential: Boolean(config.encryptedKey) } }
}
async function readBounded(io, directory, name, limit, observe) {
  const file = path.join(directory, name)
  let handle
  try {
    const before = await fileIdentity.lstat(io, file)
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || fileIdentity.exceeds(before, limit)) fail('文件类型、链接或大小不符合要求。')
    if (path.relative(directory, await io.realpath(file)) !== name) fail('文件不在所选备份目录内。')
    handle = await io.open(file, 'r')
    if (!fileIdentity.same(before, await fileIdentity.fstat(handle))) fail('读取时文件被替换。')
    const parts = []; let total = 0
    while (true) {
      const buffer = Buffer.alloc(Math.min(64 * 1024, limit + 1 - total))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      total += bytesRead
      if (total > limit) fail('文件超过读取上限。')
      parts.push(buffer.subarray(0, bytesRead))
    }
    if (!fileIdentity.same(before, await fileIdentity.fstat(handle)) || !fileIdentity.same(before, await fileIdentity.lstat(io, file)) || path.relative(directory, await io.realpath(file)) !== name) fail('读取时文件发生变化。')
    if (observe) observe({ name, ...fileIdentity.snapshot(before) })
    return Buffer.concat(parts, total)
  } catch (error) {
    if (error instanceof LocalDataError) throw error
    if (error.code === 'EXACT_IDENTITY_UNAVAILABLE') fail('无法精确核对文件身份，已停止读取。')
    fail('文件缺失、不可读或读取失败。')
  } finally { if (handle) await handle.close() }
}
async function loadBackupInput(manifestPath, options = {}) {
  const io = options.io || fs
  // Only lower private test limits; callers cannot raise the production budget.
  const limits = { ...LIMITS }
  for (const [key, value] of Object.entries(options.limits || {})) {
    if (!Object.hasOwn(limits, key) || !Number.isSafeInteger(value) || value < 1 || value > limits[key]) fail('校验预算无效。')
    limits[key] = value
  }
  if (typeof manifestPath !== 'string' || !path.isAbsolute(manifestPath)) fail('请选择完整备份清单。')
  const name = path.basename(manifestPath)
  if (!/^backup-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f]{8}\.json$/.test(name)) fail('不是受支持的完整备份清单。')
  let directory
  try { directory = await io.realpath(path.dirname(manifestPath)) } catch { fail('备份目录不可读。') }
  const directoryIdentity = await fileIdentity.stat(io, directory), identities = []
  const observe = value => identities.push(value)
  const manifestBytes = await readBounded(io, directory, name, limits.manifestBytes, observe)
  const manifest = parse(manifestBytes, limits)
  keys(manifest, ['version', 'complete', 'id', 'files'], '备份清单')
  if (manifest.version !== 1 || manifest.complete !== true || typeof manifest.id !== 'string' || name !== 'backup-' + manifest.id + '.json' || !Array.isArray(manifest.files) || manifest.files.length !== 2) fail('清单版本、批次或完成标志不正确。')
  const expected = ['notes-' + manifest.id + '.json', 'learning-' + manifest.id + '.json']
  const entries = new Map()
  for (const item of manifest.files) {
    keys(item, ['name', 'sha256'], '文件清单')
    if (!expected.includes(item.name) || entries.has(item.name) || typeof item.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(item.sha256)) fail('存在重复、混批或不支持的文件路径。')
    entries.set(item.name, item)
  }
  const notesBytes = await readBounded(io, directory, expected[0], limits.notesBytes, observe)
  const learningBytes = await readBounded(io, directory, expected[1], limits.learningBytes, observe)
  const notes = parse(notesBytes, limits), learning = parse(learningBytes, limits)
  if (digest(notes) !== entries.get(expected[0]).sha256 || digest(learning) !== entries.get(expected[1]).sha256) fail('数据与清单摘要不一致。')
  const validated = validateBackupStates(notes, learning, limits)
  const after = await fileIdentity.stat(io, directory)
  if (!fileIdentity.sameIdentity(after, directoryIdentity)) fail('备份目录在读取中被替换。')
  return { ...validated, batchId: manifest.id, fingerprint: digest([sha256(manifestBytes), sha256(notesBytes), sha256(learningBytes)]), identityFingerprint: digest([fileIdentity.IDENTITY_VERSION, directory, fileIdentity.identity(directoryIdentity), identities]), manifestPath: path.join(directory, name) }
}
module.exports = { LIMITS, loadBackupInput, validateBackupStates, validateNotesInput, readBounded }
